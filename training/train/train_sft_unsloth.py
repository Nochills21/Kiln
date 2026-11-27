#!/usr/bin/env python3
"""Unsloth 4-bit QLoRA SFT for the Kiln coding agent.

Assistant-only loss masking is the important part: the tokenizer's chat
template is rendered once, assistant content spans are located in that exact
text, and every non-assistant token gets label -100. The model is never trained
to reproduce the system prompt or the packed user context.

Example:
  python train/train_sft_unsloth.py \
    --train-file data/processed/train.jsonl \
    --eval-file data/processed/val.jsonl \
    --output-dir outputs/kiln-sft-7b \
    --gguf
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Sequence

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from schemas.trajectory import ChatMessage, SFTRecord  # noqa: E402


def message_dicts(messages: Sequence[Any]) -> list[dict[str, str]]:
    result = []
    for message in messages:
        if isinstance(message, ChatMessage):
            result.append({"role": message.role, "content": message.content})
        elif isinstance(message, dict):
            result.append({"role": str(message["role"]), "content": str(message["content"])})
        else:
            raise ValueError(f"unsupported message: {message!r}")
    return result


def render_chat(tokenizer, messages: Sequence[Any], *, add_generation_prompt: bool = False) -> str:
    items = message_dicts(messages)
    apply = getattr(tokenizer, "apply_chat_template", None)
    if callable(apply):
        return apply(items, tokenize=False, add_generation_prompt=add_generation_prompt)
    # Deterministic fallback for a bare tokenizer. Kiln uses Qwen-style ChatML
    # for the default model family.
    rendered = []
    for item in items:
        rendered.append(f"<|im_start|>{item['role']}\n{item['content']}<|im_end|>\n")
    if add_generation_prompt:
        rendered.append("<|im_start|>assistant\n")
    return "".join(rendered)


def _find(text: str, content: str, cursor: int) -> int:
    for candidate in (content, content.strip(), content.rstrip()):
        if not candidate:
            continue
        index = text.find(candidate, cursor)
        if index != -1:
            return index
    return -1


def assistant_spans(text: str, messages: Sequence[Any]) -> list[tuple[int, int]]:
    """Character spans for assistant turns, including the closing template text."""
    items = message_dicts(messages)
    spans: list[tuple[int, int]] = []
    cursor = 0
    for index, item in enumerate(items):
        content = item["content"]
        if not content.strip():
            continue
        start = _find(text, content, cursor)
        if start == -1:
            raise ValueError(f"chat template did not preserve message {index} ({item['role']}) verbatim")
        end = start + len(content.strip() if text[start : start + len(content.strip())] == content.strip() else content)
        if item["role"] == "assistant":
            turn_end = len(text)
            for following in items[index + 1 :]:
                if not following["content"].strip():
                    continue
                next_start = _find(text, following["content"], end)
                if next_start != -1:
                    turn_end = next_start
                    break
            spans.append((start, turn_end))
        cursor = end
    return spans


def build_assistant_labels(
    tokenizer,
    messages: Sequence[Any],
    *,
    max_seq_len: int = 8192,
) -> dict[str, list[int]]:
    """Tokenize one conversation and mask everything except assistant turns."""
    text = render_chat(tokenizer, messages)
    spans = assistant_spans(text, messages)
    if not spans:
        raise ValueError("conversation has no assistant content to train on")

    try:
        encoded = tokenizer(
            text,
            truncation=True,
            max_length=max_seq_len,
            add_special_tokens=False,
            return_offsets_mapping=True,
        )
        input_ids = list(encoded["input_ids"])
        offsets = list(encoded["offset_mapping"])
    except (TypeError, KeyError, ValueError, NotImplementedError, RuntimeError):
        # Slow tokenizers may not expose offsets. Use prefix token counts.
        input_ids = list(tokenizer(text, truncation=True, max_length=max_seq_len, add_special_tokens=False)["input_ids"])
        offsets = []
        cursor = 0
        for start, end in spans:
            prefix = text[:start]
            prefix_ids = tokenizer(prefix, add_special_tokens=False)["input_ids"]
            segment_ids = tokenizer(text[start:end], add_special_tokens=False)["input_ids"]
            begin = len(prefix_ids)
            for position in range(begin, min(len(input_ids), begin + len(segment_ids))):
                offsets.append((position, position + 1))
            cursor = end

    labels = [-100] * len(input_ids)
    if offsets and len(offsets) == len(input_ids):
        for position, (start, end) in enumerate(offsets):
            if start == end:
                continue
            if any(start < span_end and end > span_start for span_start, span_end in spans):
                labels[position] = input_ids[position]
    else:
        # Fallback path: mark the token windows computed above by character
        # offsets mapped back through the assistant spans.
        for position, (start, end) in enumerate(offsets):
            if any(start < span_end and end > span_start for span_start, span_end in spans):
                labels[position] = input_ids[position]

    if all(label == -100 for label in labels):
        raise ValueError("assistant content was truncated out of max_seq_len")
    return {
        "input_ids": input_ids,
        "attention_mask": [1] * len(input_ids),
        "labels": labels,
    }


class TokenizedDataset:
    def __init__(self, records: Sequence[SFTRecord], tokenizer, max_seq_len: int):
        self.records = list(records)
        self.tokenizer = tokenizer
        self.max_seq_len = max_seq_len

    def __len__(self) -> int:
        return len(self.records)

    def __getitem__(self, index: int) -> dict[str, list[int]]:
        return build_assistant_labels(
            self.tokenizer,
            self.records[index].messages,
            max_seq_len=self.max_seq_len,
        )


class PadCollator:
    def __init__(self, tokenizer):
        self.pad_id = getattr(tokenizer, "pad_token_id", None) or 0

    def __call__(self, features: Sequence[dict[str, list[int]]]) -> dict[str, Any]:
        import torch

        width = max(len(feature["input_ids"]) for feature in features)
        input_ids, attention, labels = [], [], []
        for feature in features:
            padding = width - len(feature["input_ids"])
            input_ids.append(feature["input_ids"] + [self.pad_id] * padding)
            attention.append(feature["attention_mask"] + [0] * padding)
            labels.append(feature["labels"] + [-100] * padding)
        return {
            "input_ids": torch.tensor(input_ids, dtype=torch.long),
            "attention_mask": torch.tensor(attention, dtype=torch.long),
            "labels": torch.tensor(labels, dtype=torch.long),
        }


def load_records(path: Path, limit: int | None = None) -> list[SFTRecord]:
    records: list[SFTRecord] = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                records.append(SFTRecord.model_validate(json.loads(line)))
            except Exception as error:
                raise SystemExit(f"invalid SFT record in {path}: {error}") from error
            if limit and len(records) >= limit:
                break
    if not records:
        raise SystemExit(f"no SFT records in {path}")
    return records


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-model", default="Qwen/Qwen2.5-Coder-7B-Instruct")
    parser.add_argument("--train-file", type=Path, default=ROOT / "data/processed/train.jsonl")
    parser.add_argument("--eval-file", type=Path, default=ROOT / "data/processed/val.jsonl")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "outputs/kiln-sft-7b")
    parser.add_argument("--max-seq-len", type=int, default=8192)
    parser.add_argument("--epochs", type=float, default=3.0)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--grad-accum", type=int, default=16)
    parser.add_argument("--learning-rate", type=float, default=1e-4)
    parser.add_argument("--lora-r", type=int, default=64)
    parser.add_argument("--lora-alpha", type=int, default=128)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--max-samples", type=int, default=None)
    parser.add_argument("--no-4bit", action="store_true")
    parser.add_argument("--gguf", action="store_true")
    parser.add_argument("--gguf-dir", type=Path, default=ROOT / "outputs/kiln-sft-gguf")
    parser.add_argument("--gguf-quantization", default="q4_k_m")
    parser.add_argument("--report", type=Path, default=None)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        import torch
        from transformers import Trainer, TrainingArguments
        from unsloth import FastLanguageModel
    except ImportError as error:
        raise SystemExit(
            f"GPU training dependencies are missing ({error}). "
            "Install requirements-gpu.txt on a CUDA machine."
        ) from error

    train_records = load_records(args.train_file, args.max_samples)
    eval_records = load_records(args.eval_file, args.max_samples) if args.eval_file.is_file() else []

    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=args.base_model,
        max_seq_length=args.max_seq_len,
        dtype=None,
        load_in_4bit=not args.no_4bit,
        trust_remote_code=True,
    )
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token
    model = FastLanguageModel.get_peft_model(
        model,
        r=args.lora_r,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        lora_alpha=args.lora_alpha,
        lora_dropout=0.0,
        bias="none",
        use_gradient_checkpointing="unsloth",
        random_state=args.seed,
    )

    train_dataset = TokenizedDataset(train_records, tokenizer, args.max_seq_len)
    eval_dataset = TokenizedDataset(eval_records, tokenizer, args.max_seq_len) if eval_records else None
    collator = PadCollator(tokenizer)
    bf16 = bool(torch.cuda.is_available() and torch.cuda.is_bf16_supported())
    training_args = TrainingArguments(
        output_dir=str(args.output_dir),
        per_device_train_batch_size=args.batch_size,
        per_device_eval_batch_size=1,
        gradient_accumulation_steps=args.grad_accum,
        learning_rate=args.learning_rate,
        num_train_epochs=args.epochs,
        lr_scheduler_type="cosine",
        warmup_ratio=0.03,
        logging_steps=10,
        save_steps=500,
        save_total_limit=2,
        eval_strategy="steps" if eval_dataset else "no",
        eval_steps=100,
        bf16=bf16,
        fp16=not bf16,
        optim="adamw_8bit",
        gradient_checkpointing=True,
        report_to=[],
        remove_unused_columns=False,
        seed=args.seed,
        data_seed=args.seed,
    )
    trainer = Trainer(
        model=model,
        tokenizer=tokenizer,
        train_dataset=train_dataset,
        eval_dataset=eval_dataset,
        data_collator=collator,
        args=training_args,
    )
    train_result = trainer.train()
    trainer.save_model(str(args.output_dir))
    tokenizer.save_pretrained(str(args.output_dir))
    metrics = dict(train_result.metrics)
    if eval_dataset:
        metrics.update({f"eval_{key}": value for key, value in trainer.evaluate().items()})

    report: dict[str, Any] = {
        "base_model": args.base_model,
        "train_records": len(train_records),
        "eval_records": len(eval_records),
        "max_seq_len": args.max_seq_len,
        "output_dir": str(args.output_dir),
        "metrics": metrics,
        "gguf": None,
        "gguf_error": None,
    }
    if args.gguf:
        try:
            args.gguf_dir.mkdir(parents=True, exist_ok=True)
            model.save_pretrained_gguf(
                str(args.gguf_dir),
                tokenizer,
                quantization_method=args.gguf_quantization,
            )
            report["gguf"] = str(args.gguf_dir)
        except Exception as error:
            report["gguf_error"] = f"{type(error).__name__}: {error}"

    report_path = args.report or (args.output_dir / "training_report.json")
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps({"train_records": len(train_records), "output": str(args.output_dir)}, indent=2))
    if report["gguf_error"]:
        print(f"GGUF export failed: {report['gguf_error']}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
