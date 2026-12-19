import json
import subprocess
import sys
from pathlib import Path

import pytest
import torch

from training.kacf import KACFConfig, KACFModel
from training.benchmarks.sweep_kacf_depth import load_sweep_records

from training.kacf.sweep import select_depth_targets, sweep_quality_metrics


def test_depth_targets_select_earliest_correct_depth_within_nll_margin():
    losses = torch.tensor([
        [0.25, 0.2, 0.4, 0.3],
        [0.3, 0.3, 0.5, 0.4],
        [0.2, 0.2, 0.3, 0.5],
    ])
    predictions = torch.tensor([
        [4, 2, 7, 8],
        [4, 3, 7, 8],
        [4, 3, 6, 9],
    ])
    targets = torch.tensor([4, 3, 7, -100])
    # Token 0 can stop at depth 1; token 1 needs depth 2; token 2's
    # full-depth prediction is wrong; masked token 3 uses maximum depth.
    selected = select_depth_targets(losses, predictions, targets, max_nll_delta=0.15)
    assert selected.tolist() == [1, 2, 3, 3]


def test_depth_targets_require_full_depth_correctness():
    losses = torch.tensor([[0.1], [0.2]])
    predictions = torch.tensor([[9], [8]])
    target = torch.tensor([9])
    assert select_depth_targets(losses, predictions, target, max_nll_delta=1.0).tolist() == [2]


def test_depth_sweep_rejects_invalid_inputs():
    with pytest.raises(ValueError, match="share \\[depth, sequence\\]"):
        select_depth_targets(torch.ones((2, 3)), torch.ones((2, 2)), torch.ones(3), max_nll_delta=0.1)
    with pytest.raises(ValueError, match="non-negative"):
        select_depth_targets(torch.ones((2, 1)), torch.ones((2, 1)), torch.ones(1), max_nll_delta=-0.1)


def test_depth_metrics_report_nll_and_accuracy_per_depth():
    losses = torch.tensor([[0.5, 0.7], [0.2, 0.4]])
    predictions = torch.tensor([[1, 0], [1, 2]])
    targets = torch.tensor([1, 2])
    rows = sweep_quality_metrics(losses, predictions, targets)
    assert rows[0]["token_accuracy"] == 0.5
    assert rows[1]["token_accuracy"] == 1.0
    assert rows[1]["mean_nll"] == pytest.approx(0.3)



def test_sweep_cli_runs_fixed_checkpoint_and_exports_controller_labels(tmp_path):
    repo_root = Path(__file__).resolve().parents[2]
    torch.manual_seed(31)
    model = KACFModel(KACFConfig(
        vocab_size=32, max_seq_len=8, width=8, layers=2,
        heads=2, experts=1, expert_top_k=1,
    ))
    checkpoint = tmp_path / "model.pt"
    torch.save({
        "format": "kiln-kacf-state-dict-v1",
        "model": model.state_dict(),
        "config": model.architecture_manifest(),
    }, checkpoint)
    inputs = torch.tensor([[1, 2, 3, 4]], dtype=torch.long)
    model.eval()
    with torch.inference_mode():
        targets = model(inputs)["logits"][0].argmax(dim=-1).tolist()

    dataset = tmp_path / "eval.jsonl"
    dataset.write_text(json.dumps({
        "sample_id": "sweep-case",
        "input_ids": inputs[0].tolist(),
        "target_ids": targets,
        "risk": [0.0, 0.0, 0.0, 0.0],
    }) + "\n", encoding="utf-8")
    report_path = tmp_path / "report.json"
    labels_path = tmp_path / "labels.jsonl"

    subprocess.run([
        sys.executable, "-m", "training.benchmarks.sweep_kacf_depth",
        "--checkpoint", str(checkpoint),
        "--dataset", str(dataset),
        "--report", str(report_path),
        "--labels-out", str(labels_path),
        "--max-nll-delta", "0.05",
        "--device", "cpu",
    ], cwd=repo_root, check=True, capture_output=True, text=True)

    report = json.loads(report_path.read_text(encoding="utf-8"))
    exported = json.loads(labels_path.read_text(encoding="utf-8").strip())
    assert len(report["depth_results"]) == 2
    assert report["scored_tokens"] == 4
    assert exported["label_source"] == "same_weight_quality_sweep_v1"
    assert exported["depth_targets"][-1] in (1, 2)
    assert exported["risk"] == [0.0, 0.0, 0.0, 0.0]


def test_sweep_dataset_rejects_nan_risk(tmp_path):
    path = tmp_path / "eval.jsonl"
    path.write_text(json.dumps({
        "sample_id": "bad-risk",
        "input_ids": [1, 2],
        "target_ids": [2, 3],
        "risk": [0.0, float("nan")],
    }) + "\n", encoding="utf-8")
    with pytest.raises(ValueError, match="risk"):
        load_sweep_records(path, vocab_size=8, max_seq_len=4)
