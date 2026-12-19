import json
import subprocess
import sys
from pathlib import Path

import pytest
import torch

from training.kacf import KACFCache, KACFConfig, KACFModel, BytePairTokenizer
from training.kacf.runtime import generate, load_runtime
from training.kacf.quantization import Int4Linear
from training.benchmarks.benchmark_kacf_quantization import (
    compare_modes, evaluate_lm, read_dataset,
)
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
    assert result["usage"]["kv_cache_capacity"] <= 32
    assert result["usage"]["kv_cache_tokens"] <= result["usage"]["kv_cache_capacity"]
    assert result["usage"]["kv_cache_bytes"] > 0
    assert result["usage"]["completion_tokens"] <= 12


def test_runtime_memory_budget_bounds_cache_and_generation(tmp_path):
    checkpoint = tmp_path / "kacf-budget.pt"
    write_checkpoint(checkpoint)
    model, tokenizer, device, identity = load_runtime(
        checkpoint, device_name="cpu", threads=1
    )
    # The tiny fixture model is well below this explicit 1 MiB model+KV cap.
    result = generate(
        model, tokenizer, device,
        prompt="Kiln memory budget " * 10,
        max_new_tokens=12, temperature=0,
        memory_budget_mb=1,
    )
    usage = result["usage"]
    assert usage["memory_budget_mb"] == 1
    assert usage["memory_plan"]["model_bytes"] == identity["model_weight_bytes"]
    assert usage["memory_plan"]["estimated_cache_bytes"] <= 1024 * 1024
    assert usage["kv_cache_capacity"] <= model.config.max_seq_len
    assert usage["completion_tokens"] <= usage["generation_limit"]
    assert usage["memory_plan"]["headroom_bytes"] >= 0


def test_runtime_rejects_invalid_memory_budget(tmp_path):
    checkpoint = tmp_path / "kacf-bad-budget.pt"
    write_checkpoint(checkpoint)
    model, tokenizer, device, _ = load_runtime(
        checkpoint, device_name="cpu", threads=1
    )
    with pytest.raises(ValueError, match="memory_budget_mb"):
        generate(
            model, tokenizer, device, prompt="hello",
            max_new_tokens=2, memory_budget_mb=0,
        )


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

        def forward_with_cache(
            self, input_ids, *, cache_capacity=None, cache_dtype=None, last_logits_only=False
        ):
            if self.first_input is None:
                self.first_input = input_ids[0].detach().cpu().tolist()
            return self.inner.forward_with_cache(
                input_ids,
                cache_capacity=cache_capacity,
                cache_dtype=cache_dtype,
                last_logits_only=last_logits_only,
            )

        def forward_step(self, input_ids, cache):
            return self.inner.forward_step(input_ids, cache)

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
    cached = model.forward_with_cache(prompt, cache_capacity=8)
    reference = model(prompt)
    torch.testing.assert_close(
        cached["logits"], reference["logits"], rtol=1e-4, atol=1e-5
    )
    cache = cached["cache"]
    assert cached["past_key_values"] is cache
    assert cache.length == prompt.shape[1]
    assert cache.capacity == 8
    assert len(cache.key_values) == model.config.layers
    assert all(pair[0].shape[2] == cache.capacity for pair in cache.key_values)
    key_storage = [pair[0].data_ptr() for pair in cache.key_values]
    value_storage = [pair[1].data_ptr() for pair in cache.key_values]

    for position in range(prompt.shape[1], input_ids.shape[1]):
        cached_step = model.forward_step(input_ids[:, position:position + 1], cache)
        dense = model(input_ids[:, :position + 1])
        torch.testing.assert_close(
            cached_step["logits"][:, -1, :],
            dense["logits"][:, -1, :],
            rtol=1e-4,
            atol=1e-5,
        )
        assert cached_step["cache"] is cache
        assert cache.length == position + 1
        assert cache.capacity == 8
        assert [pair[0].data_ptr() for pair in cache.key_values] == key_storage
        assert [pair[1].data_ptr() for pair in cache.key_values] == value_storage


def test_cached_decode_rejects_malformed_or_full_preallocated_cache():
    model = KACFModel(KACFConfig(
        vocab_size=32,
        max_seq_len=4,
        width=16,
        layers=2,
        heads=2,
        experts=2,
        expert_top_k=1,
    )).eval()
    prompt = torch.tensor([[1, 2, 3]], dtype=torch.long)
    full = model.forward_with_cache(prompt, cache_capacity=3)
    cache = full["cache"]
    with pytest.raises(ValueError, match="preallocated KV cache is full"):
        model.forward_step(torch.tensor([[5]]), cache)
    malformed = KACFCache(
        key_values=cache.key_values[:1],
        length=cache.length - 1,
        capacity=cache.capacity,
        batch_size=cache.batch_size,
        device=cache.device,
        dtype=cache.dtype,
        model_identity=cache.model_identity,
    )
    with pytest.raises(ValueError, match="one key/value pair"):
        model.forward_step(torch.tensor([[5]]), malformed)
    with pytest.raises(ValueError, match="exactly one new token|shaped"):
        model.forward_step(torch.tensor([[5, 6]]), cache)


def test_cached_prefill_rejects_capacity_smaller_than_prompt():
    model = KACFModel(KACFConfig(
        vocab_size=32,
        max_seq_len=8,
        width=16,
        layers=2,
        heads=2,
        experts=2,
        expert_top_k=1,
    )).eval()
    with pytest.raises(ValueError, match="fit the prompt"):
        model.forward_with_cache(torch.tensor([[1, 2, 3]]), cache_capacity=2)



def test_preallocated_cache_is_bound_to_the_model_instance():
    config = KACFConfig(
        vocab_size=32,
        max_seq_len=8,
        width=16,
        layers=2,
        heads=2,
        experts=2,
        expert_top_k=1,
    )
    first = KACFModel(config).eval()
    second = KACFModel(config).eval()
    cache = first.forward_with_cache(
        torch.tensor([[1, 2, 3]]), cache_capacity=5
    )["cache"]
    with pytest.raises(ValueError, match="different model instance"):
        second.forward_step(torch.tensor([[4]]), cache)


def test_fixed_cache_capacity_is_request_sized_and_does_not_grow():
    model = KACFModel(KACFConfig(
        vocab_size=32,
        max_seq_len=64,
        width=16,
        layers=2,
        heads=2,
        experts=2,
        expert_top_k=1,
    )).eval()
    result = model.forward_with_cache(
        torch.tensor([[1, 2, 3, 4]]), cache_capacity=7
    )
    cache = result["cache"]
    assert cache.capacity == 7
    assert cache.length == 4
    before = [
        (keys.data_ptr(), values.data_ptr(), tuple(keys.shape))
        for keys, values in cache.key_values
    ]
    for token_id in (5, 6, 7):
        model.forward_step(torch.tensor([[token_id]]), cache)
    after = [
        (keys.data_ptr(), values.data_ptr(), tuple(keys.shape))
        for keys, values in cache.key_values
    ]
    assert cache.length == 7
    assert before == after
    with pytest.raises(ValueError, match="cache is full"):
        model.forward_step(torch.tensor([[8]]), cache)


def test_runtime_dynamic_int8_quantizes_linear_layers_without_breaking_tied_embeddings(tmp_path):
    checkpoint = tmp_path / "kacf-int8.pt"
    write_checkpoint(checkpoint)
    model, tokenizer, device, identity = load_runtime(
        checkpoint, device_name="cpu", threads=1, quantization="int8-dynamic"
    )
    assert device.type == "cpu"
    assert identity["quantization"] == "int8-dynamic"
    assert identity["quantized_linear_count"] > 0
    assert 0 < identity["model_weight_bytes"] < identity["fp32_parameter_bytes_estimate"]
    assert model.lm_head.weight.data_ptr() == model.token_embedding.weight.data_ptr()
    assert any(
        isinstance(module, torch.ao.nn.quantized.dynamic.Linear)
        for module in model.modules()
    )
    result = generate(
        model, tokenizer, device, prompt="Kiln local inference",
        max_new_tokens=4, temperature=0,
    )
    assert isinstance(result["text"], str)
    assert result["usage"]["completion_tokens"] <= 4


def test_runtime_rejects_int8_dynamic_quantization_on_cuda(tmp_path):
    checkpoint = tmp_path / "kacf-int8-device.pt"
    write_checkpoint(checkpoint)
    with pytest.raises(ValueError, match="CPU only"):
        load_runtime(
            checkpoint, device_name="cuda", threads=1, quantization="int8-dynamic"
        )


def test_runtime_rejects_unknown_quantization_mode(tmp_path):
    checkpoint = tmp_path / "kacf-int8-mode.pt"
    write_checkpoint(checkpoint)
    with pytest.raises(ValueError, match="quantization must be"):
        load_runtime(
            checkpoint, device_name="cpu", threads=1, quantization="int4"
        )


def test_runtime_int8_auto_device_selects_cpu_even_when_cuda_is_available(tmp_path, monkeypatch):
    checkpoint = tmp_path / "kacf-int8-auto.pt"
    write_checkpoint(checkpoint)
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    _, _, device, identity = load_runtime(
        checkpoint, device_name="auto", threads=1, quantization="int8-dynamic"
    )
    assert device.type == "cpu"
    assert identity["device"] == "cpu"



def test_quantization_benchmark_compares_same_checkpoint_and_reports_quality_and_storage(tmp_path):
    checkpoint = tmp_path / "kacf-compare.pt"
    write_checkpoint(checkpoint)
    texts = ["Kiln builds local models.", "Reliable software needs tests."]
    report = compare_modes(
        checkpoint, texts, threads=1, max_new_tokens=2, warmup=0, iterations=1
    )
    assert report["checkpoint_sha256"]
    assert [item["mode"] for item in report["modes"]] == ["none", "int8-dynamic", "int4-groupwise"]
    assert all(item["quality"]["prediction_tokens"] > 0 for item in report["modes"])
    assert all(item["generation"]["iterations"] == 1 for item in report["modes"])
    assert all(item["generation"]["median_kv_cache_bytes"] >= 0 for item in report["modes"])
    assert "model_tensor_bytes_saved" in report["comparison"]
    assert "mean_token_nll_delta_int8_minus_fp32" in report["comparison"]
    assert "mean_token_nll_delta_int4_minus_fp32" in report["comparison"]


def test_quantization_benchmark_dataset_reader_validates_jsonl(tmp_path):
    dataset = tmp_path / "heldout.jsonl"
    dataset.write_text(
        json.dumps({"text": "Kiln task one"}) + "\n"
        + json.dumps({"text": "Kiln task two"}) + "\n",
        encoding="utf-8",
    )
    assert read_dataset(dataset, 1) == ["Kiln task one"]
    dataset.write_text('{"wrong": "field"}\n', encoding="utf-8")
    with pytest.raises(ValueError, match="non-empty text"):
        read_dataset(dataset, 10)


def test_quantization_benchmark_lm_evaluation_counts_next_token_targets(tmp_path):
    checkpoint = tmp_path / "kacf-eval.pt"
    write_checkpoint(checkpoint)
    model, tokenizer, device, identity = load_runtime(
        checkpoint, device_name="cpu", threads=1
    )
    metrics = evaluate_lm(
        model, tokenizer, device, ["Kiln benchmark"], identity["max_seq_len"]
    )
    assert metrics["samples"] == 1
    assert metrics["prediction_tokens"] > 0
    assert metrics["mean_token_nll"] >= 0
    assert 0 <= metrics["next_token_accuracy"] <= 1


def test_int4_linear_round_trip_packs_two_signed_values_per_byte():
    torch.manual_seed(91)
    source = torch.nn.Linear(32, 12, bias=True)
    quantized = Int4Linear(source, group_size=16)
    restored = quantized.dequantize_weight()
    assert quantized.packed_weight.dtype == torch.uint8
    assert quantized.packed_weight.numel() * 2 == source.weight.numel()
    assert restored.shape == source.weight.shape
    assert torch.isfinite(restored).all()
    assert (restored - source.weight).abs().max().item() < 0.25
    inputs = torch.randn(2, 5, 32)
    output = quantized(inputs)
    assert output.shape == (2, 5, 12)
    assert torch.isfinite(output).all()


def test_runtime_groupwise_int4_reduces_resident_weight_storage_and_generates(tmp_path):
    checkpoint = tmp_path / "kacf-int4.pt"
    write_checkpoint(checkpoint)
    model, tokenizer, device, identity = load_runtime(
        checkpoint, device_name="cpu", threads=1, quantization="int4-groupwise"
    )
    assert device.type == "cpu"
    assert identity["quantization"] == "int4-groupwise"
    assert identity["quantized_linear_count"] > 0
    assert 0 < identity["model_weight_bytes"] < identity["fp32_parameter_bytes_estimate"]
    assert any(isinstance(module, Int4Linear) for module in model.modules())
    assert model.lm_head.weight.data_ptr() == model.token_embedding.weight.data_ptr()
    result = generate(
        model, tokenizer, device, prompt="Kiln local inference",
        max_new_tokens=4, temperature=0,
    )
    assert isinstance(result["text"], str)
    assert result["usage"]["completion_tokens"] <= 4


def test_runtime_rejects_int4_groupwise_quantization_on_cuda(tmp_path):
    checkpoint = tmp_path / "kacf-int4-device.pt"
    write_checkpoint(checkpoint)
    with pytest.raises(ValueError, match="CPU only"):
        load_runtime(
            checkpoint, device_name="cuda", threads=1, quantization="int4-groupwise"
        )


def test_int4_forward_matches_reference_without_full_matrix_dequantization(monkeypatch):
    torch.manual_seed(123)
    source = torch.nn.Linear(70, 19, bias=True)
    quantized = Int4Linear(source, group_size=16)
    inputs = torch.randn(2, 3, 70)
    reference_weight = quantized.dequantize_weight()
    reference = torch.nn.functional.linear(inputs, reference_weight, quantized.bias)
    actual = quantized(inputs)
    torch.testing.assert_close(actual, reference, rtol=1e-5, atol=1e-5)

    def forbidden_full_dequantization(*args, **kwargs):
        raise AssertionError("forward must not reconstruct the full FP32 matrix")

    monkeypatch.setattr(quantized, "dequantize_weight", forbidden_full_dequantization)
    tiled = quantized(inputs)
    torch.testing.assert_close(tiled, reference, rtol=1e-5, atol=1e-5)


def test_int4_forward_validates_input_feature_width():
    quantized = Int4Linear(torch.nn.Linear(16, 8), group_size=8)
    with pytest.raises(ValueError, match="expected input feature width"):
        quantized(torch.randn(2, 15))


def test_runtime_rejects_expert_residency_on_cpu(tmp_path):
    checkpoint = tmp_path / "kacf-cpu-expert-residency.pt"
    write_checkpoint(checkpoint)
    with pytest.raises(ValueError, match="requires device_name"):
        load_runtime(
            checkpoint, device_name="cpu", threads=1, expert_residency_mb=1,
        )


def test_runtime_requires_expert_residency_when_prefetch_is_requested(tmp_path):
    checkpoint = tmp_path / "kacf-prefetch-without-residency.pt"
    write_checkpoint(checkpoint)
    with pytest.raises(ValueError, match="requires expert_residency_mb"):
        load_runtime(
            checkpoint, device_name="cpu", threads=1, expert_prefetch_mb=1,
        )


def test_runtime_requires_expert_residency_when_pinned_host_cache_is_requested(tmp_path):
    checkpoint = tmp_path / "kacf-pinned-host-without-residency.pt"
    write_checkpoint(checkpoint)
    with pytest.raises(ValueError, match="requires expert_residency_mb"):
        load_runtime(
            checkpoint, device_name="cpu", threads=1, expert_pinned_host_mb=1,
        )


def test_runtime_rejects_invalid_pinned_host_cache_budget(tmp_path):
    checkpoint = tmp_path / "kacf-invalid-pinned-host.pt"
    write_checkpoint(checkpoint)
    with pytest.raises(ValueError, match="expert_pinned_host_mb"):
        load_runtime(
            checkpoint, device_name="cpu", threads=1,
            expert_residency_mb=1, expert_pinned_host_mb=0,
        )
