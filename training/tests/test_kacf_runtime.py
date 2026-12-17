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

        def __call__(self, input_ids):
            if self.first_input is None:
                self.first_input = input_ids[0].detach().cpu().tolist()
            return self.inner(input_ids)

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
    assert prompt_text.startswith("SYS\\nUSER_TASK_MUST")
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
