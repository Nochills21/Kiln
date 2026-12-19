"""LoRA for training larger Kiln models on a free 16 GB GPU.

Full fine-tuning SmolLM2-1.7B needs ~27 GB for weights and optimizer state.
With LoRA the base weights stay frozen in 16-bit (~3.4 GB), and only small
adapter matrices on every linear layer are trained in fp32. At save time the
adapters are merged back, so every later step (stage 2, stage 3, GGUF export,
the desktop runtime) sees an ordinary model folder.
"""

from __future__ import annotations

from typing import Any

# Every linear layer of a Llama-style block (SmolLM2, OLMo-2 and Qwen3 share these names).
TARGETS = ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]


def base_dtype(precision: str, lora: bool):
    """Frozen LoRA bases load in the compute dtype; full training keeps fp32 masters."""
    import torch

    if lora and precision in ("bf16", "fp16"):
        return torch.bfloat16 if precision == "bf16" else torch.float16
    return torch.float32


def apply(model, rank: int, dropout: float = 0.05):
    from peft import LoraConfig, get_peft_model

    model.enable_input_require_grads()  # needed with gradient checkpointing on a frozen base
    config = LoraConfig(r=rank, lora_alpha=2 * rank, lora_dropout=dropout, target_modules=TARGETS,
                        task_type="CAUSAL_LM", bias="none")
    model = get_peft_model(model, config)
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    total = sum(p.numel() for p in model.parameters())
    print(f"LoRA rank {rank}: training {trainable / 1e6:.1f}M of {total / 1e6:.0f}M parameters")
    return model


def is_lora(model) -> bool:
    return hasattr(model, "merge_and_unload")


def checkpoint_state(model) -> dict[str, Any]:
    """Only what training changes: the adapters for LoRA, everything otherwise."""
    state = model.state_dict()
    return {k: v for k, v in state.items() if "lora_" in k} if is_lora(model) else state


def load_checkpoint_state(model, state: dict[str, Any]) -> None:
    if is_lora(model):
        missing = [k for k in state if k not in model.state_dict()]
        if missing:
            raise SystemExit(f"checkpoint does not match this LoRA setup ({len(missing)} unknown keys)")
        model.load_state_dict(state, strict=False)
    else:
        model.load_state_dict(state)


def merged(model):
    """A plain model with the adapters folded in, ready for save_pretrained."""
    return model.merge_and_unload() if is_lora(model) else model
