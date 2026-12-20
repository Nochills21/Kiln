import json
from pathlib import Path

import pytest
import torch

from training.benchmarks.evaluate_kacf import evaluate_checkpoint, load_evaluation_records
from training.kacf import KACFConfig, KACFModel


def make_checkpoint(path: Path) -> None:
    torch.manual_seed(19)
    model = KACFModel(KACFConfig(
        vocab_size=32, max_seq_len=8, width=8, layers=2,
        heads=2, experts=2, expert_top_k=1,
    ))
    torch.save({
        "format": "kiln-kacf-state-dict-v1",
        "model": model.state_dict(),
        "config": model.architecture_manifest(),
    }, path)


def test_evaluator_reports_weighted_metrics_and_corpus_router_utilization(tmp_path):
    checkpoint = tmp_path / "model.pt"
    make_checkpoint(checkpoint)
    dataset = tmp_path / "heldout.jsonl"
    dataset.write_text("\n".join([
        json.dumps({"sample_id": "short", "input_ids": [1, 2, 3], "target_ids": [2, 3, -100]}),
        json.dumps({"sample_id": "long", "input_ids": [4, 5, 6, 7], "target_ids": [5, 6, 7, 8]}),
    ]) + "\n", encoding="utf-8")

    report = evaluate_checkpoint(checkpoint, dataset, device=torch.device("cpu"))

    assert report["format"] == "kiln-kacf-evaluation-v1"
    assert report["samples"] == 2
    assert report["scored_tokens"] == 5
    assert report["correct_tokens"] <= 5
    assert 0.0 <= report["token_accuracy"] <= 1.0
    assert report["mean_nll"] > 0
    assert report["perplexity"] == pytest.approx(torch.exp(torch.tensor(report["mean_nll"])).item())
    assert len(report["router_utilization"]) == 2
    assert all(layer["assignments"] > 0 for layer in report["router_utilization"])
    assert len(report["checkpoint_sha256"]) == 64
    assert len(report["dataset_sha256"]) == 64
    assert "not coding-agent" in report["interpretation"]


def test_evaluation_loader_rejects_duplicate_ids_and_unscored_rows(tmp_path):
    dataset = tmp_path / "bad.jsonl"
    dataset.write_text("\n".join([
        json.dumps({"sample_id": "dup", "input_ids": [1, 2], "target_ids": [2, -100]}),
        json.dumps({"sample_id": "dup", "input_ids": [2, 3], "target_ids": [3, -100]}),
    ]), encoding="utf-8")
    with pytest.raises(ValueError, match="duplicate sample_id"):
        load_evaluation_records(dataset, vocab_size=32, max_seq_len=8)

    dataset.write_text(json.dumps({
        "sample_id": "empty", "input_ids": [1, 2], "target_ids": [-100, -100],
    }), encoding="utf-8")
    with pytest.raises(ValueError, match="no scored target tokens"):
        load_evaluation_records(dataset, vocab_size=32, max_seq_len=8)


def test_evaluation_loader_rejects_out_of_range_and_mismatched_tokens(tmp_path):
    dataset = tmp_path / "bad.jsonl"
    dataset.write_text(json.dumps({
        "sample_id": "bad", "input_ids": [1, 2], "target_ids": [2],
    }), encoding="utf-8")
    with pytest.raises(ValueError, match="equal, non-empty"):
        load_evaluation_records(dataset, vocab_size=32, max_seq_len=8)

    dataset.write_text(json.dumps({
        "sample_id": "bad", "input_ids": [1, 99], "target_ids": [2, 3],
    }), encoding="utf-8")
    with pytest.raises(ValueError, match="invalid input token IDs"):
        load_evaluation_records(dataset, vocab_size=32, max_seq_len=8)


def test_evaluator_rejects_unknown_checkpoint_format(tmp_path):
    checkpoint = tmp_path / "unknown.pt"
    torch.save({"format": "not-kacf"}, checkpoint)
    dataset = tmp_path / "eval.jsonl"
    dataset.write_text(json.dumps({
        "sample_id": "one", "input_ids": [1, 2], "target_ids": [2, -100],
    }), encoding="utf-8")
    with pytest.raises(ValueError, match="unsupported KACF checkpoint"):
        evaluate_checkpoint(checkpoint, dataset, device=torch.device("cpu"))
