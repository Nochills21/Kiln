#!/usr/bin/env python3
"""Stage 3: Kiln solves coding tasks, Node checks the answers.

    # How good is the model? (held-out MBPP test split, one greedy answer per task)
    python training/kiln_code/solve.py eval --model runs/sft-360m-001/final --out runs/code-eval-before.json

    # Learn from what works: k sampled answers per learning task; only answers
    # that pass every test are kept, as training data for train_sft.py
    python training/kiln_code/solve.py collect --model runs/sft-360m-001/final --out data/code-sft

Nothing here is written by another model: the task text is MBPP (human,
Apache-2.0), the answers are Kiln's own, and Node's test run decides what is
kept. The evaluation split (MBPP 11-510) is never used by `collect`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import sys
import time
from pathlib import Path
from typing import Any, Callable

HERE = Path(__file__).resolve().parent
TRAINING = HERE.parent
for extra in (HERE, TRAINING / "kiln_cpt", TRAINING / "kiln_sft"):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))

from grade import extract_code, grade  # noqa: E402

DEFAULT_TASKS = TRAINING / "data" / "code"
# prompts, k, temperature[, system, max_new_tokens] -> k answers per prompt
Generate = Callable[..., list[list[str]]]


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def model_generator(model_path: str, batch_size: int, max_new_tokens: int, device_name: str = "auto") -> Generate:
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer
    from train_cpt import pick_device
    from train_sft import SYSTEM, ensure_chat_format

    device = pick_device(device_name)
    tokenizer = AutoTokenizer.from_pretrained(model_path)
    dtype = torch.float16 if device.type == "cuda" else torch.float32
    model = AutoModelForCausalLM.from_pretrained(model_path, torch_dtype=dtype).to(device).eval()
    ensure_chat_format(model, tokenizer)
    tokenizer.padding_side = "left"
    end = tokenizer.convert_tokens_to_ids("<|im_end|>")

    def generate(prompts: list[str], k: int, temperature: float, system: str | None = None, max_tokens: int | None = None) -> list[list[str]]:
        sys_text = f"{SYSTEM}\n\n{system}" if system else SYSTEM
        outputs: list[list[str]] = []
        for start in range(0, len(prompts), batch_size):
            chunk = prompts[start : start + batch_size]
            texts = [tokenizer.apply_chat_template([{"role": "system", "content": sys_text}, {"role": "user", "content": p}],
                                                   tokenize=False, add_generation_prompt=True) for p in chunk]
            enc = tokenizer(texts, return_tensors="pt", padding=True, add_special_tokens=False)
            enc = {key: enc[key].to(device) for key in ("input_ids", "attention_mask")}
            with torch.no_grad():
                out = model.generate(**enc, max_new_tokens=max_tokens or max_new_tokens, do_sample=temperature > 0,
                                     temperature=temperature if temperature > 0 else None, top_p=0.95 if temperature > 0 else None,
                                     num_return_sequences=k, pad_token_id=tokenizer.pad_token_id, eos_token_id=end)
            decoded = tokenizer.batch_decode(out[:, enc["input_ids"].shape[1]:], skip_special_tokens=True)
            outputs.extend(decoded[i * k : (i + 1) * k] for i in range(len(chunk)))
            print(f"  generated {min(start + batch_size, len(prompts))}/{len(prompts)}", flush=True)
        return outputs

    return generate


def evaluate(tasks: list[dict[str, Any]], generate: Generate) -> dict[str, Any]:
    started = time.time()
    answers = generate([t["prompt"] for t in tasks], 1, 0.0)
    results = []
    for task, (answer,) in zip(tasks, answers):
        verdict = grade(answer, task["name"], task["tests"])
        results.append({"task_id": task["task_id"], "passed": verdict.passed, "reason": verdict.reason})
    passed = sum(r["passed"] for r in results)
    return {"pass_at_1": round(passed / max(1, len(tasks)), 4), "passed": passed, "total": len(tasks),
            "seconds": round(time.time() - started, 1), "results": results}


def normalized(code: str) -> str:
    return hashlib.sha256(" ".join(code.split()).encode("utf-8")).hexdigest()


def collect(tasks: list[dict[str, Any]], generate: Generate, k: int, temperature: float, per_task: int = 2) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Sample k answers per task and keep up to `per_task` distinct passing ones."""
    if any(t.get("split") == "test" for t in tasks):
        raise ValueError("the MBPP test split is for evaluation only")
    samples = generate([t["prompt"] for t in tasks], k, temperature)
    rows, solved = [], 0
    for task, answers in zip(tasks, samples):
        seen: set[str] = set()
        for answer in answers:
            verdict = grade(answer, task["name"], task["tests"])
            if not verdict.passed:
                continue
            code = extract_code(answer, task["name"]) or ""
            key = normalized(code)
            if key in seen:
                continue
            seen.add(key)
            rows.append({
                "messages": [{"role": "user", "content": task["prompt"]},
                             {"role": "assistant", "content": f"```js\n{code}\n```"}],
                "source": "self-verified:mbpp-js", "licence": "own-work (task text: MBPP, Apache-2.0)",
                "origin": "kiln-self-verified", "ref": f"mbpp:{task['task_id']}", "task_id": task["task_id"],
            })
            if len(seen) >= per_task:
                break
        solved += bool(seen)
    return rows, {"tasks": len(tasks), "solved": solved, "kept": len(rows), "k": k, "temperature": temperature}


def collect_pages(requests: list[dict[str, str]], generate: Generate, k: int, temperature: float,
                  build_system: str, check: Callable[[list[str]], list[list[str]]], max_tokens: int = 2200) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Kiln writes k pages per request; keep the best one that passes every check."""
    import re

    asks = [f"Build this: {r['request']}" for r in requests]
    samples = generate(asks, k, temperature, system=build_system, max_tokens=max_tokens)
    rows, solved = [], 0
    for request, ask, answers in zip(requests, asks, samples):
        pages = []
        for answer in answers:
            match = re.search(r"```(?:html)?[ \t]*\n([\s\S]*?)```", answer, re.I)
            html = (match.group(1) if match else "").strip()
            if html:
                pages.append(html)
        issues = check(pages)
        passing = [p for p, problems in zip(pages, issues) if not problems]
        if not passing:
            continue
        solved += 1
        html = max(passing, key=len)  # the most complete passing page
        rows.append({
            "messages": [{"role": "system", "content": build_system}, {"role": "user", "content": ask},
                         {"role": "assistant", "content": f"```html\n{html}\n```\nHere is {request['request']}."}],
            "source": "self-verified:pages", "licence": "own-work", "origin": "kiln-self-verified",
            "ref": request["id"], "task_id": request["id"],
        })
    return rows, {"page_requests": len(requests), "pages_kept": solved}


def write_sft(rows: list[dict[str, Any]], replay: list[dict[str, Any]], out: Path, stats: dict[str, Any], seed: int = 0) -> None:
    """Write train_sft.py input: verified answers plus stage 2 replay to keep chat ability."""
    out.mkdir(parents=True, exist_ok=True)
    rng = random.Random(seed)
    held = {r["task_id"] for r in rows if int(hashlib.sha256(str(r["task_id"]).encode()).hexdigest()[:8], 16) % 10 == 0}
    train = [r for r in rows if r["task_id"] not in held]
    evals = [r for r in rows if r["task_id"] in held]
    mixed = train + rng.sample(replay, min(len(replay), len(train)))
    rng.shuffle(mixed)
    for name, data in (("sft_train.jsonl", mixed), ("sft_eval.jsonl", evals or train[:1])):
        (out / name).write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in data), encoding="utf-8")
    (out / "manifest.json").write_text(json.dumps({**stats, "train_rows": len(mixed), "eval_rows": len(evals),
                                                   "replay_rows": len(mixed) - len(train)}, indent=2) + "\n", encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("mode", choices=["eval", "collect"])
    p.add_argument("--model", required=True)
    p.add_argument("--tasks-dir", type=Path, default=DEFAULT_TASKS)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--k", type=int, default=8)
    p.add_argument("--pages", type=int, default=0, help="also learn page building from N generated requests")
    p.add_argument("--page-k", type=int, default=4)
    p.add_argument("--temperature", type=float, default=0.8)
    p.add_argument("--batch-size", type=int, default=16)
    p.add_argument("--max-new-tokens", type=int, default=320)
    p.add_argument("--limit", type=int, default=None)
    p.add_argument("--replay-sft", type=Path, default=TRAINING / "data" / "sft" / "sft_train.jsonl")
    p.add_argument("--device", default="auto")
    args = p.parse_args(argv)

    name = "mbpp_js_eval.jsonl" if args.mode == "eval" else "mbpp_js_learn.jsonl"
    tasks = read_jsonl(args.tasks_dir / name)[: args.limit]
    generate = model_generator(args.model, args.batch_size if args.mode == "eval" else max(1, args.batch_size // args.k), args.max_new_tokens, args.device)
    if args.mode == "eval":
        report = {"model": args.model, **evaluate(tasks, generate)}
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(f"pass@1 {report['pass_at_1']:.1%} ({report['passed']}/{report['total']})")
    else:
        rows, stats = collect(tasks, generate, args.k, args.temperature)
        if args.pages:
            import pages

            system = pages.prompts()["build"]
            page_rows, page_stats = collect_pages(pages.briefs(args.pages), generate, args.page_k, args.temperature, system, pages.check)
            rows += page_rows
            stats.update(page_stats)
            stats["kept"] = len(rows)
            print(f"pages: {page_stats['pages_kept']}/{page_stats['page_requests']} requests produced a page that passed every check")
        replay = read_jsonl(args.replay_sft) if args.replay_sft.exists() else []
        write_sft(rows, replay, args.out, {"model": args.model, **stats})
        print(f"solved {stats['solved']}/{stats['tasks']} learning tasks; kept {stats['kept']} verified answers")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
