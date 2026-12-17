"""Tests for stage 2 instruction data and training (training/kiln_sft)."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

TRAINING = Path(__file__).resolve().parents[1]
SFT = TRAINING / "kiln_sft"
for extra in (SFT, TRAINING):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))

import build_sft_data as bsd  # noqa: E402
from scripts.corpus_gate import DEFAULT_CORPUS, CorpusGate  # noqa: E402

try:
    import torch  # noqa: F401

    HAVE_TORCH = True
except ImportError:
    HAVE_TORCH = False

REPO = "https://github.com/reactjs/react.dev"
COMMIT = "3d9862bce9612a3aefb110d6e1f623e907e8bce2"
BODY = "Call it at the top level of your component. " * 12


def doc(path: str, text: str, source: str = "react-docs", licence: str = "CC-BY-4.0") -> dict:
    return {"text": text, "source": source, "kind": "docs", "repo": REPO, "commit": COMMIT, "path": path, "licence": licence}


def fixture_docs() -> list[dict]:
    return [
        doc("src/content/reference/react/useState.md",
            "# useState\n\n`useState` is a React Hook that lets you add a state variable to your component.\n\n"
            f"## Reference\n\n{BODY}\n\n## Updating state based on the previous state\n\n{BODY}"),
        doc("src/content/reference/react/useEffect.md",
            "# useEffect\n\n`useEffect` is a React Hook that lets you synchronize a component with an external system.\n"),
        doc("src/content/reference/react/index.md", "# React Reference Overview\n\nThis section lists the APIs.\n"),
        doc("packages/documentation/copy/en/handbook-v2/Generics.md",
            f"# Generics\n\n## Working with Generic Type Variables\n\n{BODY}", source="typescript-docs"),
    ]


def test_doc_qa_turns_sections_into_questions_with_provenance() -> None:
    rows = list(bsd.doc_qa(fixture_docs()))
    topics = [r["messages"][0]["content"] for r in rows]
    assert any("updating state based on the previous state" in t and "React" in t for t in topics)
    assert any("working with Generic Type Variables" in t and "TypeScript" in t for t in topics)
    assert not any("reference" in t.lower().split(" in ")[0] for t in topics)  # generic headings skipped
    row = rows[0]
    assert row["origin"] == "human" and row["licence"] == "CC-BY-4.0" and COMMIT[:12] in row["ref"]
    assert row["messages"][1]["content"] == BODY.strip()


def test_abstention_answers_real_apis_and_refuses_made_up_ones() -> None:
    rows = list(bsd.abstention(fixture_docs()))
    real = {r["api"]: r for r in rows if r["exists"]}
    fake = [r for r in rows if not r["exists"]]
    assert set(real) == {"useState", "useEffect"}  # index.md is not an API
    assert "lets you add a state variable" in real["useState"]["messages"][1]["content"]
    assert fake and all(r["api"] not in real for r in fake)
    assert all("I don't know of a React API" in r["messages"][1]["content"] for r in fake)
    assert all(r["licence"] == "own-work" for r in fake)


def test_made_up_names_never_collide_with_real_ones() -> None:
    assert "useAsyncState" not in bsd.fake_names({"useAsyncState"})
    sft_probes = __import__("train_sft").FAKE_PROBES
    assert not set(sft_probes) & set(bsd.fake_names(set())), "probe names must stay out of training data"


def oasst_row(mid, parent, role, text, rank=None, lang="en", **extra) -> dict:
    return {"message_id": mid, "parent_id": parent, "role": role, "text": text, "rank": rank, "lang": lang,
            "deleted": False, "review_result": True, **extra}


def test_oasst_threads_follow_the_best_ranked_human_reply() -> None:
    rows = [
        oasst_row("p1", None, "prompter", "How do I center a div?"),
        oasst_row("a1", "p1", "assistant", "Use flexbox on the parent.", rank=0),
        oasst_row("a2", "p1", "assistant", "Tables.", rank=1),
        oasst_row("p2", "a1", "prompter", "And vertically?"),
        oasst_row("a3", "p2", "assistant", "align-items: center.", rank=0),
        oasst_row("a4", "p2", "assistant", "Deleted reply", rank=1, deleted=True),
        oasst_row("x1", None, "prompter", "Bonjour", lang="fr"),
        oasst_row("x2", "x1", "assistant", "Salut", rank=0, lang="fr"),
    ]
    threads = list(bsd.oasst_threads(rows, {"en"}))
    assert len(threads) == 1
    assert [m["content"] for m in threads[0]["messages"]] == [
        "How do I center a div?", "Use flexbox on the parent.", "And vertically?", "align-items: center."]
    assert threads[0]["licence"] == "Apache-2.0" and threads[0]["origin"] == "human"


def test_build_writes_splits_and_drops_unreviewed_corpus_pairs(tmp_path: Path) -> None:
    domain = tmp_path / "domain"
    domain.mkdir()
    (domain / "domain_train.jsonl").write_text("\n".join(json.dumps(d) for d in fixture_docs()) + "\n", encoding="utf-8")
    # An old, unreviewed corpus answer hidden in a doc section must be dropped.
    old = next(p for p in json.loads(DEFAULT_CORPUS.read_text(encoding="utf-8"))
               if bsd.MIN_ANSWER <= len(p["answer"]) <= bsd.MAX_ANSWER)
    leaked = doc("src/content/learn/leak.md", f"# Leak\n\n## {old['prompt']}\n\n{old['answer']}")

    with (domain / "domain_train.jsonl").open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(leaked) + "\n")
    manifest = bsd.build(domain, tmp_path / "sft", oasst=None, langs={"en"}, gate=CorpusGate.load(), log=lambda *_: None)
    rows = [json.loads(line) for name in ("sft_train.jsonl", "sft_eval.jsonl")
            for line in (tmp_path / "sft" / name).read_text(encoding="utf-8").splitlines()]
    assert manifest["counts"]["doc-qa"]["gated"] == 1
    assert all(old["answer"] not in r["messages"][-1]["content"] for r in rows)
    assert {r["source"] for r in rows} >= {"abstention:real", "abstention:fake"}


@pytest.mark.skipif(not HAVE_TORCH, reason="PyTorch is not installed")
def test_sft_smoke_trains_resumes_and_reports_abstention(tmp_path: Path) -> None:
    data = tmp_path / "sft"
    data.mkdir()
    rows = list(bsd.doc_qa(fixture_docs())) + list(bsd.abstention(fixture_docs()))
    (data / "sft_train.jsonl").write_text("\n".join(json.dumps(r) for r in rows * 3) + "\n", encoding="utf-8")
    (data / "sft_eval.jsonl").write_text("\n".join(json.dumps(r) for r in rows[:4]) + "\n", encoding="utf-8")
    out = tmp_path / "run"
    base = [sys.executable, str(SFT / "train_sft.py"), "--smoke", "--device", "cpu", "--data-dir", str(data),
            "--micro-batch", "2", "--grad-accum", "2", "--epochs", "1", "--save-every", "1", "--max-new-tokens", "8",
            "--lr", "1e-3", "--out", str(out)]
    first = subprocess.run([*base, "--max-steps", "2"], capture_output=True, text=True)
    assert first.returncode == 0, first.stderr[-2000:]
    second = subprocess.run(base, capture_output=True, text=True)
    assert second.returncode == 0, second.stderr[-2000:]
    assert "resumed at step 2" in second.stdout
    report = json.loads((out / "report.json").read_text())
    for key in ("eval_loss", "fake_refused", "real_answered"):
        assert key in report["before"] and key in report["after"]
    assert "accept" in report["decision"] and (out / "final").exists()


@pytest.mark.skipif(not HAVE_TORCH, reason="PyTorch is not installed")
def test_sft_with_lora_resumes_and_saves_a_merged_model(tmp_path: Path) -> None:
    data = tmp_path / "sft"
    data.mkdir()
    rows = list(bsd.doc_qa(fixture_docs())) + list(bsd.abstention(fixture_docs()))
    (data / "sft_train.jsonl").write_text("\n".join(json.dumps(r) for r in rows * 3) + "\n", encoding="utf-8")
    (data / "sft_eval.jsonl").write_text("\n".join(json.dumps(r) for r in rows[:4]) + "\n", encoding="utf-8")
    out = tmp_path / "run"
    base = [sys.executable, str(SFT / "train_sft.py"), "--smoke", "--device", "cpu", "--data-dir", str(data), "--lora-rank", "4",
            "--micro-batch", "2", "--grad-accum", "2", "--epochs", "1", "--save-every", "1", "--max-new-tokens", "4", "--out", str(out)]
    first = subprocess.run([*base, "--max-steps", "1"], capture_output=True, text=True)
    assert first.returncode == 0, first.stderr[-2000:]
    second = subprocess.run(base, capture_output=True, text=True)
    assert second.returncode == 0, second.stderr[-2000:]
    assert "resumed at step 1" in second.stdout
    assert (out / "final" / "config.json").exists() and not (out / "final" / "adapter_config.json").exists()


def test_grounded_examples_cite_the_right_passage_among_distractors() -> None:
    docs = fixture_docs() + [doc(f"src/content/learn/page{i}.md", f"# Page {i}\n\n## Topic number {i} explained\n\n{BODY}") for i in range(6)]
    qa = list(bsd.doc_qa(docs))
    rows = list(bsd.grounded(qa, share=100))
    assert len(rows) == len(qa)
    for row in rows:
        system, user, answer = row["messages"]
        assert system["role"] == "system" and system["content"].startswith(bsd.GROUNDING_HEADER)
        cited = int(answer["content"].rsplit("[", 1)[1].rstrip("]"))
        block = system["content"].split(f"[{cited}] ", 1)[1]
        title = row["ref"].split("#", 1)[1]
        assert block.split("\n", 1)[0].endswith(title)  # the cited passage is the one answering the question
        assert system["content"].count("\n[") >= 2  # distractors are present
        assert row["split_key"] == row["ref"].removeprefix("grounded:")
