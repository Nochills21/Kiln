#!/usr/bin/env python3
"""Check that PyTorch can really train on this machine's GPU.

`torch.cuda.is_available()` can be true while every kernel fails (for example
a generic ROCm wheel without gfx1152 kernels gives "invalid device function").
So this runs real work: a bf16 matmul and a forward + backward pass of a tiny
Llama model, and compares both with the CPU.

    python training/kiln_cpt/check_gpu.py
"""

from __future__ import annotations

import json
import sys


def main() -> int:
    try:
        import torch
    except ImportError:
        print("FAIL: PyTorch is not installed. Run training/windows/setup.ps1 first.")
        return 1

    info = {"torch": torch.__version__, "hip": getattr(torch.version, "hip", None), "cuda_available": torch.cuda.is_available()}
    print(json.dumps(info))
    if not torch.cuda.is_available():
        print("FAIL: no GPU visible to PyTorch. Check the AMD driver and that the ROCm wheel (not a CPU or CUDA wheel) is installed.")
        return 1
    device = torch.device("cuda")
    print(f"GPU: {torch.cuda.get_device_name(device)}; bf16 supported: {torch.cuda.is_bf16_supported()}")

    try:
        torch.manual_seed(0)
        a, b = torch.randn(512, 512), torch.randn(512, 512)
        expected = a @ b
        got = (a.to(device, torch.bfloat16) @ b.to(device, torch.bfloat16)).float().cpu()
        error = float((got - expected).abs().max() / expected.abs().max())
        if error > 0.05:
            print(f"FAIL: bf16 matmul differs from CPU by {error:.3f}")
            return 1
        print(f"ok: bf16 matmul (relative error {error:.4f})")

        from transformers import LlamaConfig, LlamaForCausalLM

        config = LlamaConfig(vocab_size=256, hidden_size=64, intermediate_size=128, num_hidden_layers=2,
                             num_attention_heads=4, num_key_value_heads=2, max_position_embeddings=128)
        cpu_model = LlamaForCausalLM(config)
        gpu_model = LlamaForCausalLM(config)
        gpu_model.load_state_dict(cpu_model.state_dict())
        gpu_model.to(device)
        batch = torch.randint(0, 256, (2, 64))
        cpu_loss = cpu_model(input_ids=batch, labels=batch).loss
        cpu_loss.backward()
        with torch.autocast(device_type="cuda", dtype=torch.bfloat16):
            gpu_loss = gpu_model(input_ids=batch.to(device), labels=batch.to(device)).loss
        gpu_loss.backward()
        torch.cuda.synchronize()
        name, cpu_param = next((n, p) for n, p in cpu_model.named_parameters() if p.grad is not None)
        gpu_grad = dict(gpu_model.named_parameters())[name].grad.float().cpu()
        cos = float(torch.nn.functional.cosine_similarity(cpu_param.grad.flatten(), gpu_grad.flatten(), dim=0))
        if abs(float(gpu_loss) - float(cpu_loss)) > 0.1 or cos < 0.95:
            print(f"FAIL: GPU training step disagrees with CPU (loss {float(gpu_loss):.4f} vs {float(cpu_loss):.4f}, grad cosine {cos:.3f})")
            return 1
        print(f"ok: forward + backward on GPU matches CPU (loss {float(gpu_loss):.4f}, grad cosine {cos:.3f})")
    except RuntimeError as error:
        message = str(error)
        print(f"FAIL: {message.splitlines()[0]}")
        if "invalid device function" in message:
            print("hint: this PyTorch wheel has no kernels for your GPU. Install AMD's gfx1152 wheel (setup.ps1 does).")
        return 1
    print("PASS: this machine can train Kiln on its GPU.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
