import json
import subprocess
import sys
from pathlib import Path

import pytest
import torch

from training.kacf import KACFConfig, KACFModel, BytePairTokenizer
from training.kacf.runtime import generate, load_runtime
from training.kacf.tokenizer import ByteTokenizer


ROOT = Path(__file__).resolve().parents[2]


def write_checkpoint(path: Path, *, use_bpe: bool = False) -> None:
    torch.manual_seed(7)
    tokenizer = (
        BytePairTokenizer.train(
            ["Kiln builds reliable software. Kiln builds local models."],
            vocab_size=260,
            min_frequency=2,
        )
        if use_bpe
        else ByteTokenizer()
    )
    model = KACFModel(KACFConfig(
        vocab_size=tokenizer.vocab_size,
        max_seq_len=32,
        width=16,
        layers=2,
        heads=2,
        experts=2,
        expert_top_k=1,
    ))
    payload = {
        "format": "kiln-kacf-state-dict-v1",
        "model": model.state_dict(),
        "config": model.architecture_manifest(),
        "tokenizer": tokenizer.manifest(),
        "tokenizer_artifact": tokenizer.to_dict() if use_bpe else None,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    torch.save(payload, path)


def test_runtime_loads_local_byte_checkpoint_and_generates_with_bounded_context(tmp_path):
    checkpoint = tmp_path / "kacf-byte.pt"
    write_checkpoint(checkpoint)
    model, tokenizer, device, identity = load_runtime(
        checkpoint, device_name="cpu", threads=1
    )

    result = generate(
        model,
        tokenizer,
        device,
        prompt="system " + ("long context " * 80),
        max_new_tokens=12,
        temperature=0,
    )
    assert identity["id"] == "kacf:kacf-byte"
    assert identity["checkpoint_sha256"]
    assert identity["device"] == "cpu"
    assert result["usage"]["context_truncated"] is True
    assert result["usage"]["prompt_tokens"] <= 20
    assert result["usage"]["generation_limit"] == 12
    assert result["usage"]["completion_tokens"] <= 12


def test_runtime_keeps_system_and_user_roles_within_a_short_context(tmp_path):
    checkpoint = tmp_path / "kacf-split.pt"
    write_checkpoint(checkpoint)
    model, tokenizer, device, _ = load_runtime(
        checkpoint, device_name="cpu", threads=1
    )
    class CaptureModel:
        def __init__(self, inner):
            self.inner = inner
            self.config = inner.config
            self.first_input = None

        def forward_with_cache(self, input_ids):
            if self.first_input is None:
                self.first_input = input_ids[0].detach().cpu().tolist()
            return self.inner.forward_with_cache(input_ids)

        def forward_step(self, input_ids, past_key_values):
            return self.inner.forward_step(input_ids, past_key_values)

    captured = CaptureModel(model)
    system = "SYS"
    user = "USER_TASK_MUST_REACH_THE_MODEL " * 10
    result = generate(
        captured,
        tokenizer,
        device,
        system=system,
        user=user,
        max_new_tokens=12,
        temperature=0,
    )
    prompt_text = tokenizer.decode(captured.first_input)
    assert prompt_text.startswith("SYS\nUSER_TASK_MUST")
    assert result["usage"]["context_truncated"] is True
    assert result["usage"]["prompt_tokens"] == 20
    assert result["usage"]["generation_limit"] == 12


def test_runtime_loads_embedded_first_party_bpe_tokenizer(tmp_path):
    checkpoint = tmp_path / "kacf-bpe.pt"
    write_checkpoint(checkpoint, use_bpe=True)
    model, tokenizer, device, identity = load_runtime(
        checkpoint, device_name="cpu", threads=1
    )
    encoded = tokenizer.encode("Kiln builds local models.")
    assert tokenizer.decode(encoded) == "Kiln builds local models."
    assert identity["tokenizer"]["kind"] == "utf8-byte-bpe"
    assert tokenizer.vocab_size == model.config.vocab_size


def test_runtime_stdio_process_keeps_model_resident_and_isolates_bad_requests(tmp_path):
    checkpoint = tmp_path / "kacf-stdio.pt"
    write_checkpoint(checkpoint)
    process = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "training.kacf.runtime",
            "--checkpoint",
            str(checkpoint),
            "--device",
            "cpu",
            "--threads",
            "1",
        ],
        cwd=ROOT,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    try:
        assert process.stdout is not None and process.stdin is not None
        ready = json.loads(process.stdout.readline())
        assert ready["type"] == "ready"
        assert ready["model"]["id"] == "kacf:kacf-stdio"

        process.stdin.write(json.dumps({
            "id": "bad",
            "prompt": "hello",
            "max_new_tokens": 0,
        }) + "\n")
        process.stdin.flush()
        rejected = json.loads(process.stdout.readline())
        assert rejected["type"] == "error"
        assert rejected["id"] == "bad"

        process.stdin.write(json.dumps({
            "id": "good",
            "prompt": "<|system|>\nYou are a local test model.\n<|assistant|>",
            "max_new_tokens": 4,
            "temperature": 0,
        }) + "\n")
        process.stdin.flush()
        response = json.loads(process.stdout.readline())
        assert response["type"] == "result"
        assert response["id"] == "good"
        assert response["usage"]["completion_tokens"] <= 4
    finally:
        if process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


def test_runtime_rejects_missing_and_mismatched_checkpoints(tmp_path):
    with pytest.raises(FileNotFoundError, match="does not exist"):
        load_runtime(tmp_path / "missing.pt", device_name="cpu", threads=1)

    checkpoint = tmp_path / "wrong-format.pt"
    torch.save({"format": "not-kiln"}, checkpoint)
    with pytest.raises(ValueError, match="unsupported KACF"):
        load_runtime(checkpoint, device_name="cpu", threads=1)



def test_cached_prefill_and_incremental_logits_match_full_causal_forward():
    torch.manual_seed(31)
    model = KACFModel(KACFConfig(
        vocab_size=64,
        max_seq_len=16,
        width=32,
        layers=3,
        heads=4,
        experts=2,
        expert_top_k=1,
        dropout=0.0,
    )).eval()
    input_ids = torch.tensor([
        [2, 7, 11, 19, 23, 29],
        [3, 5, 13, 17, 31, 37],
    ], dtype=torch.long)

    prompt = input_ids[:, :3]
    cached = model.forward_with_cache(prompt)
    reference = model(prompt)
    torch.testing.assert_close(
        cached["logits"], reference["logits"], rtol=1e-4, atol=1e-5
    )
    assert cached["cache_length"] == prompt.shape[1]
    assert len(cached["past_key_values"]) == model.config.layers
    assert all(pair[0].shape[2] == prompt.shape[1] for pair in cached["past_key_values"])

    cache = cached["past_key_values"]
    for position in range(prompt.shape[1], input_ids.shape[1]):
        cached_step = model.forward_step(input_ids[:, position:position + 1], cache)
        dense = model(input_ids[:, :position + 1])
        torch.testing.assert_close(
            cached_step["logits"][:, -1, :],
            dense["logits"][:, -1, :],
            rtol=1e-4,
            atol=1e-5,
        )
        cache = cached_step["past_key_values"]
        assert cached_step["cache_length"] == position + 1
        assert all(pair[0].shape[2] == position + 1 for pair in cache)


def test_cached_decode_rejects_malformed_or_overflowing_cache():
    model = KACFModel(KACFConfig(
        vocab_size=32,
        max_seq_len=4,
        width=16,
        layers=2,
        heads=2,
        experts=2,
        expert_top_k=1,
    )).eval()
    prompt = torch.tensor([[1, 2, 3, 4]], dtype=torch.long)
    full = model.forward_with_cache(prompt)
    with pytest.raises(ValueError, match="exceed"):
        model.forward_step(torch.tensor([[5]]), full["past_key_values"])
    with pytest.raises(ValueError, match="one key/value pair"):
        model.forward_step(torch.tensor([[5]]), full["past_key_values"][:1])
    with pytest.raises(ValueError, match="exactly one new token|shaped"):
        model.forward_step(torch.tensor([[5, 6]]), full["past_key_values"])
