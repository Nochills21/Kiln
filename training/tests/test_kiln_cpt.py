"""Tests for the laptop continued-pretraining kit (training/kiln_cpt)."""

from __future__ import annotations

import json
import math
import subprocess
import sys
from pathlib import Path

import pytest

TRAINING = Path(__file__).resolve().parents[1]
CPT = TRAINING / "kiln_cpt"
if str(CPT) not in sys.path:
    sys.path.insert(0, str(CPT))

import build_domain_corpus as bdc  # noqa: E402
from cpt_core import choose_precision, decide, is_heldout, plan_tokens, steps_for, wsd_lr_factor  # noqa: E402

try:
    import torch  # noqa: F401

    HAVE_TORCH = True
except ImportError:
    HAVE_TORCH = False


# --- schedule, budget, decision ---------------------------------------------------

def test_wsd_schedule_rewarms_holds_and_decays() -> None:
    total = 1000
    factors = [wsd_lr_factor(step, total, warmup_frac=0.01, decay_frac=0.15, min_ratio=0.1) for step in range(total)]
    assert factors[0] == pytest.approx(0.1)  # 1/10 warmup steps
    assert factors[9] == pytest.approx(1.0)
    assert all(f == 1.0 for f in factors[10:850])
    assert factors[-1] == pytest.approx(0.1)
    tail = factors[850:]
    assert all(a >= b for a, b in zip(tail, tail[1:]))


def test_token_budget_follows_domain_epochs_and_replay() -> None:
    # 3M domain tokens, 3 passes, 40% replay -> 15M total tokens.
    assert plan_tokens(3_000_000, 3, 0.4) == 15_000_000
    assert steps_for(15_000_000, 2048, 2, 16) == math.ceil(15_000_000 / 65_536)
    with pytest.raises(ValueError):
        plan_tokens(1, 1, 1.0)


def test_decision_requires_domain_gain_without_forgetting() -> None:
    before = {"domain": 10.0, "general": 20.0}
    assert decide(before, {"domain": 8.0, "general": 20.5}).accept
    forgot = decide(before, {"domain": 8.0, "general": 22.0})
    assert not forgot.accept and "forgetting" in forgot.reasons[0]
    no_gain = decide(before, {"domain": 9.95, "general": 20.0})
    assert not no_gain.accept
    assert not decide(before, {"domain": float("nan"), "general": 20.0}).accept


def test_replay_holdout_is_stable_and_about_one_percent() -> None:
    texts = [f"document number {i} about the web platform" for i in range(5000)]
    held = [t for t in texts if is_heldout(t)]
    assert 20 <= len(held) <= 90
    assert is_heldout(held[0]) and is_heldout("  ".join(held[0].split(" ")))


# --- corpus builder -----------------------------------------------------------------

def test_glob_matching_like_git() -> None:
    assert bdc.selected("src/content/learn/a/b.md", ["src/content/learn/**/*.md"], [])
    assert bdc.selected("src/content/learn/b.md", ["src/content/learn/**/*.md"], [])
    assert not bdc.selected("src/content/blog/b.md", ["src/content/learn/**/*.md"], [])
    assert bdc.selected("packages/core/src/x.ts", ["packages/*/src/**/*.ts"], [])
    assert not bdc.selected("packages/core/src/__tests__/x.ts", ["packages/*/src/**/*.ts"], ["**/__tests__/**"])


def test_markdown_cleaning_keeps_code_and_drops_markup() -> None:
    raw = (
        "---\ntitle: Quick Start\ntags: {#if x}\n---\n"
        "<Intro>\n\nWelcome.\n\n</Intro>\n\n"
        "## Components {/*components*/}\n\n"
        "## Events {#events}\n\n"
        "::: tip\nA tip.\n:::\n\n"
        "```html\n<div>\n</div>\n```\n"
    )
    cleaned = bdc.clean_markdown(raw)
    assert cleaned.startswith("# Quick Start")
    assert "<Intro>" not in cleaned and "Welcome." in cleaned
    assert "## Components\n" in cleaned and "## Events\n" in cleaned
    assert ":::" not in cleaned and "A tip." in cleaned
    assert "```html\n<div>\n</div>\n```" in cleaned  # tags inside code fences stay


def test_code_cleaning_skips_minified_files_and_labels_paths() -> None:
    assert bdc.clean_code("const a = 1;\n", "src/a.ts").startswith("// src/a.ts")
    assert bdc.clean_code("x" * 5000, "dist/app.min.js") is None


def test_whatwg_source_splits_into_plain_text_sections() -> None:
    source = "<h2 id=a>Intro</h2><p>The <code>a</code> element &amp; more.</p><!-- note --><h3>Details</h3><p>Text.</p>"
    sections = list(bdc.whatwg_sections(source))
    assert [heading for heading, _ in sections] == ["Intro", "Details"]
    assert "The a element & more." in sections[0][1] and "note" not in sections[0][1]


def test_sources_must_pin_full_commits(tmp_path: Path) -> None:
    config = tmp_path / "sources.yaml"
    config.write_text(
        "sources:\n  - {id: x, repo: r, commit: main, licence: MIT, licence_file: LICENSE, "
        "licence_marker: MIT, format: markdown, include: ['*.md']}\n",
        encoding="utf-8",
    )
    with pytest.raises(bdc.SourceError, match="40-character commit"):
        bdc.load_sources(config)


def test_committed_sources_file_is_valid_and_pinned() -> None:
    sources = bdc.load_sources(bdc.DEFAULT_SOURCES)
    assert len(sources) >= 5
    assert {s.licence for s in sources} <= {"CC-BY-4.0", "MIT", "Apache-2.0", "BSD-3-Clause", "CC0-1.0"}


def make_repo(path: Path, licence_text: str) -> str:
    path.mkdir(parents=True)
    run = lambda *args: subprocess.run(["git", *args], cwd=path, check=True, capture_output=True)  # noqa: E731
    run("init", "-q")
    run("config", "user.email", "t@example.test")
    run("config", "user.name", "t")
    run("config", "uploadpack.allowAnySHA1InWant", "true")
    (path / "LICENSE").write_text(licence_text, encoding="utf-8")
    (path / "docs").mkdir()
    body = "Explains how the fetch API streams a response body, with an example and the common mistake. " * 4
    (path / "docs" / "fetch.md").write_text(f"---\ntitle: Fetch\n---\n\n{body}\n", encoding="utf-8")
    (path / "docs" / "copy.md").write_text(f"---\ntitle: Fetch\n---\n\n{body}\n", encoding="utf-8")
    (path / "notes.txt").write_text("not included", encoding="utf-8")
    run("add", ".")
    run("commit", "-q", "-m", "init")
    return subprocess.run(["git", "rev-parse", "HEAD"], cwd=path, check=True, capture_output=True, text=True).stdout.strip()


def fixture_source(repo: Path, commit: str, marker: str = "MIT License") -> bdc.Source:
    return bdc.Source.from_dict({
        "id": "fixture", "repo": repo.as_uri(), "commit": commit, "licence": "MIT", "licence_file": "LICENSE",
        "licence_marker": marker, "format": "markdown", "include": ["docs/**/*.md"], "attribution": "Fixture docs, MIT",
    })


def test_build_fetches_the_pinned_commit_with_provenance_and_dedupe(tmp_path: Path) -> None:
    repo = tmp_path / "upstream"
    commit = make_repo(repo, "The MIT License\nPermission is hereby granted")
    manifest = bdc.build([fixture_source(repo, commit)], tmp_path / "cache", tmp_path / "out", log=lambda *_: None)
    stats = manifest["sources"]["fixture"]
    assert stats["files"] == 2 and stats["duplicates"] == 1
    rows = [json.loads(line) for name in ("domain_train.jsonl", "domain_eval.jsonl")
            for line in (tmp_path / "out" / name).read_text(encoding="utf-8").splitlines()]
    assert len(rows) == 1
    assert rows[0]["commit"] == commit and rows[0]["licence"] == "MIT" and rows[0]["path"].startswith("docs/")
    assert rows[0]["text"].startswith("# Fetch")
    assert "Fixture docs, MIT" in (tmp_path / "out" / "ATTRIBUTION.md").read_text(encoding="utf-8")
    # A second build works offline from the cache.
    bdc.build([fixture_source(repo, commit)], tmp_path / "cache", tmp_path / "out2", offline=True, log=lambda *_: None)


def test_build_refuses_a_source_whose_licence_changed(tmp_path: Path) -> None:
    repo = tmp_path / "upstream"
    commit = make_repo(repo, "All rights reserved.")
    with pytest.raises(bdc.SourceError, match="no longer contains"):
        bdc.build([fixture_source(repo, commit)], tmp_path / "cache", tmp_path / "out", log=lambda *_: None)


# --- training loop (needs PyTorch) -----------------------------------------------------

def write_fixture_data(tmp_path: Path) -> tuple[Path, Path]:
    domain = tmp_path / "domain"
    domain.mkdir()
    topics = ["useEffect cleanup", "CSS grid areas", "TypeScript generics", "fetch streaming", "Svelte runes", "Vue refs"]
    lines = [json.dumps({"text": f"# {t}\n\n" + f"How {t} works in practice, with an example and the usual mistake. " * 20})
             for t in topics * 4]
    (domain / "domain_train.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (domain / "domain_eval.jsonl").write_text("\n".join(lines[:3]) + "\n", encoding="utf-8")
    replay = tmp_path / "replay.jsonl"
    replay.write_text("\n".join(json.dumps({"text": f"General article {i} about rivers, history and cooking. " * 15})
                                for i in range(60)) + "\n", encoding="utf-8")
    return domain, replay


@pytest.mark.skipif(not HAVE_TORCH, reason="PyTorch is not installed")
def test_smoke_training_resumes_and_writes_a_report(tmp_path: Path) -> None:
    domain, replay = write_fixture_data(tmp_path)
    out = tmp_path / "run"
    base = [sys.executable, str(CPT / "train_cpt.py"), "--smoke", "--device", "cpu", "--domain-dir", str(domain),
            "--replay-file", str(replay), "--replay-heldout-percent", "30", "--tokens", "8000", "--seq-len", "64",
            "--micro-batch", "2", "--grad-accum", "2", "--eval-tokens", "500", "--save-every", "1",
            "--lr", "3e-3", "--out", str(out)]
    first = subprocess.run([*base, "--max-steps", "2"], capture_output=True, text=True)
    assert first.returncode == 0, first.stderr[-2000:]
    assert (out / "checkpoint.pt").exists() and json.loads((out / "progress.json").read_text())["step"] == 2

    second = subprocess.run(base, capture_output=True, text=True)
    assert second.returncode == 0, second.stderr[-2000:]
    assert "resumed at step 2" in second.stdout
    report = json.loads((out / "report.json").read_text())
    assert report["steps"] == math.ceil(8000 / (64 * 2 * 2))
    assert set(report["before"]) == {"domain", "general"} and "accept" in report["decision"]
    assert (out / "final" / "NOTICE").exists() and not (out / "checkpoint.pt").exists()
    metrics = [json.loads(line) for line in (out / "metrics.jsonl").read_text().splitlines()]
    assert [m["step"] for m in metrics] == list(range(1, report["steps"] + 1))


@pytest.mark.skipif(not HAVE_TORCH, reason="PyTorch is not installed")
def test_benchmark_smoke_reports_throughput_and_plan(tmp_path: Path) -> None:
    manifest = tmp_path / "manifest.json"
    manifest.write_text(json.dumps({"totals": {"est_tokens": 3_000_000}}), encoding="utf-8")
    out = tmp_path / "bench.json"
    done = subprocess.run([sys.executable, str(CPT / "benchmark.py"), "--smoke", "--steps", "2", "--warmup", "1",
                           "--domain-manifest", str(manifest), "--out", str(out)], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr[-2000:]
    result = json.loads(out.read_text())
    assert result["tokens_per_s"] > 0 and result["planned_cpt_tokens"] == 15_000_000


def test_precision_matches_the_gpu() -> None:
    assert choose_precision("auto", "cuda", (7, 5)) == "fp16"  # Kaggle T4
    assert choose_precision("auto", "cuda", (6, 0)) == "fp16"  # Kaggle P100
    assert choose_precision("auto", "cuda", (9, 0)) == "bf16"
    assert choose_precision("auto", "cuda", None) == "bf16"  # AMD ROCm
    assert choose_precision("auto", "cpu", None) == "fp32"
    assert choose_precision("fp32", "cuda", (9, 0)) == "fp32"


@pytest.mark.skipif(not HAVE_TORCH, reason="PyTorch is not installed")
def test_lora_training_merges_into_a_plain_model(tmp_path: Path) -> None:
    domain, replay = write_fixture_data(tmp_path)
    out = tmp_path / "lora"
    done = subprocess.run([sys.executable, str(CPT / "train_cpt.py"), "--smoke", "--device", "cpu", "--domain-dir", str(domain),
                           "--replay-file", str(replay), "--replay-heldout-percent", "30", "--tokens", "2000", "--seq-len", "64",
                           "--micro-batch", "2", "--grad-accum", "2", "--eval-tokens", "300", "--lora-rank", "4",
                           "--lr", "3e-3", "--out", str(out)], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr[-2000:]
    assert "LoRA rank 4" in done.stdout
    config = json.loads((out / "final" / "config.json").read_text())
    assert config["architectures"] == ["LlamaForCausalLM"]  # merged: no adapter files needed downstream
    assert not (out / "final" / "adapter_config.json").exists()
