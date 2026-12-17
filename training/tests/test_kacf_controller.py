import json

import pytest
import torch

from training.kacf.controller import (
    apply_controller_calibration,
    continuation_targets,
    fit_controller_calibration,
    load_controller_records,
    sha256_file,
)


def _record(sample_id, ids, depths):
    return {
        "format": "kiln-kacf-controller-data-v1",
        "sample_id": sample_id,
        "input_ids": ids,
        "depth_targets": depths,
        "label_source": "same_weight_quality_sweep_v1",
        "label_evidence": "earliest depth passed the frozen same-weight quality gate",
    }


def test_load_controller_records_requires_provenance_and_aligned_labels(tmp_path):
    path = tmp_path / "controller.jsonl"
    path.write_text(json.dumps(_record("case-1", [1, 2, 3], [1, 2, 3])) + "\n")
    records = load_controller_records(
        path, vocab_size=16, max_seq_len=8, max_depth=3
    )
    assert len(records) == 1
    assert records[0]["sample_id"] == "case-1"

    bad = _record("case-2", [1, 2], [1, 2])
    bad.pop("label_evidence")
    path.write_text(json.dumps(bad) + "\n")
    with pytest.raises(ValueError, match="label_evidence"):
        load_controller_records(path, vocab_size=16, max_seq_len=8, max_depth=3)


def test_load_controller_records_rejects_bad_depth_and_duplicate_ids(tmp_path):
    path = tmp_path / "controller.jsonl"
    first = _record("duplicate", [1, 2], [1, 3])
    second = _record("duplicate", [3, 4], [2, 2])
    path.write_text(json.dumps(first) + "\n" + json.dumps(second) + "\n")
    with pytest.raises(ValueError, match="invalid depth"):
        load_controller_records(path, vocab_size=16, max_seq_len=8, max_depth=2)

    first["depth_targets"] = [1, 2]
    path.write_text(json.dumps(first) + "\n" + json.dumps(second) + "\n")
    with pytest.raises(ValueError, match="duplicate sample_id"):
        load_controller_records(path, vocab_size=16, max_seq_len=8, max_depth=3)


def test_continuation_targets_encode_depth_as_continue_after_layer():
    depths = torch.tensor([[1, 2, 3, 3]])
    actual = continuation_targets(depths, max_depth=3)
    assert actual.tolist() == [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [1.0, 1.0]]]


def test_temperature_calibration_and_false_stop_constrained_threshold():
    logits = torch.tensor([
        [-2.0, -1.5], [-1.5, -0.5], [-0.8, 0.2], [-0.2, 0.8],
        [0.2, -0.8], [0.8, 0.2], [1.5, 1.2], [2.0, 1.8],
    ])
    targets = torch.tensor([
        [0.0, 0.0], [0.0, 0.0], [0.0, 1.0], [0.0, 1.0],
        [1.0, 0.0], [1.0, 1.0], [1.0, 1.0], [1.0, 1.0],
    ])
    artifact = fit_controller_calibration(
        logits, targets, max_false_stop_rate=0.0, min_samples=4
    )
    assert artifact["ready_for_inference"] is True
    assert len(artifact["temperatures"]) == 2
    assert 0.0 <= artifact["continue_threshold"] <= 1.0
    assert artifact["observed_false_stop_rate"] == 0.0
    probabilities = apply_controller_calibration(logits, artifact)
    assert probabilities.shape == logits.shape
    assert torch.all((probabilities >= 0) & (probabilities <= 1))


def test_calibration_refuses_to_claim_ready_with_too_few_examples():
    logits = torch.zeros((4, 2))
    targets = torch.tensor([[0.0, 0.0], [0.0, 1.0], [1.0, 0.0], [1.0, 1.0]])
    artifact = fit_controller_calibration(logits, targets, min_samples=100)
    assert artifact["ready_for_inference"] is False


def test_sha256_file_is_stable(tmp_path):
    path = tmp_path / "dataset.jsonl"
    path.write_text("safe local sample\n", encoding="utf-8")
    assert sha256_file(path) == sha256_file(path)
    assert len(sha256_file(path)) == 64
