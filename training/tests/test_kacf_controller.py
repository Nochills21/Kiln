import json
import subprocess
import sys
from pathlib import Path

import pytest
import torch

from training.kacf.controller import (
    apply_controller_calibration,
    continuation_targets,
    fit_controller_calibration,
    load_controller_records,
    sha256_file,
)
from training.kacf import KACFConfig, KACFModel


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



def test_controller_training_calibration_and_adaptive_inference_round_trip(tmp_path):
    repo_root = Path(__file__).resolve().parents[2]
    torch.manual_seed(11)
    model = KACFModel(KACFConfig(
        vocab_size=32, max_seq_len=8, width=8, layers=2,
        heads=2, experts=1, expert_top_k=1,
    ))
    base_checkpoint = tmp_path / "base.pt"
    torch.save({
        "format": "kiln-kacf-state-dict-v1",
        "model": model.state_dict(),
        "config": model.architecture_manifest(),
    }, base_checkpoint)

    def write_data(path, prefix):
        with path.open("w", encoding="utf-8") as handle:
            for index in range(8):
                record = _record(
                    f"{prefix}-{index}",
                    [1, 2, 3, 4],
                    [1, 2, 1, 2],
                )
                handle.write(json.dumps(record) + "\n")

    train_data = tmp_path / "train.jsonl"
    calibration_data = tmp_path / "calibration.jsonl"
    write_data(train_data, "train")
    write_data(calibration_data, "cal")

    trained_checkpoint = tmp_path / "trained.pt"
    subprocess.run([
        sys.executable, "-m", "training.train.train_kacf_controller",
        "--checkpoint", str(base_checkpoint),
        "--train-data", str(train_data),
        "--output", str(trained_checkpoint),
        "--steps", "2", "--batch-size", "2", "--device", "cpu",
    ], cwd=repo_root, check=True, capture_output=True, text=True)

    trained_payload = torch.load(trained_checkpoint, map_location="cpu", weights_only=True)
    assert trained_payload["controller_training"]["base_model_frozen"] is True
    assert trained_payload["controller_training"]["training_data_sha256"] == sha256_file(train_data)

    calibration_path = tmp_path / "calibration.json"
    subprocess.run([
        sys.executable, "-m", "training.train.calibrate_kacf_controller",
        "--checkpoint", str(trained_checkpoint),
        "--calibration-data", str(calibration_data),
        "--output", str(calibration_path),
        "--min-samples", "1",
        "--max-false-stop-rate", "0",
        "--device", "cpu",
    ], cwd=repo_root, check=True, capture_output=True, text=True)

    artifact = json.loads(calibration_path.read_text(encoding="utf-8"))
    assert artifact["ready_for_inference"] is True
    assert artifact["checkpoint_sha256"] == sha256_file(trained_checkpoint)

    calibrated_model = KACFModel(KACFConfig(**trained_payload["config"]["config"]))
    calibrated_model.load_state_dict(trained_payload["model"], strict=True)
    calibrated_model.eval()
    result = calibrated_model.forward_adaptive(
        torch.tensor([[1, 2, 3, 4]], dtype=torch.long),
        risk=torch.zeros((1, 4)),
        calibration=artifact,
        model_fingerprint=sha256_file(trained_checkpoint),
    )
    assert result["calibration_used"] is True
    assert result["adaptive_fallback"] is False
    assert result["token_depths"].shape == (1, 4)

    # Different bytes but the same sample IDs must still be rejected.
    overlapping = tmp_path / "overlapping-calibration.jsonl"
    overlapping.write_text(
        train_data.read_text(encoding="utf-8") + "\n",
        encoding="utf-8",
    )
    rejected = subprocess.run([
        sys.executable, "-m", "training.train.calibrate_kacf_controller",
        "--checkpoint", str(trained_checkpoint),
        "--calibration-data", str(overlapping),
        "--output", str(tmp_path / "should-not-exist.json"),
        "--min-samples", "1",
        "--device", "cpu",
    ], cwd=repo_root, check=False, capture_output=True, text=True)
    assert rejected.returncode != 0
    assert "overlaps controller training IDs" in rejected.stderr
