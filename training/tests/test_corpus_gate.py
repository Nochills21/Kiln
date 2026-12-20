"""The corpus gate keeps unreviewed Kiln corpus pairs out of training."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

TRAINING = Path(__file__).resolve().parents[1]
if str(TRAINING) not in sys.path:
    sys.path.insert(0, str(TRAINING))

from scripts.corpus_gate import (  # noqa: E402
    DEFAULT_CORPUS,
    DEFAULT_MANIFEST,
    CorpusGate,
    norm_pair_hash,
    pair_hash,
    payload_pair,
)

PREPARE = TRAINING / "scripts" / "04_prepare_dataset.py"
NOVEL_PROMPT = "How should a Kiln test name describe the behaviour it checks today?"
NOVEL_ANSWER = "Name the observable behaviour and the condition, so a failure explains itself without opening the file."


def corpus() -> list[dict]:
    return json.loads(DEFAULT_CORPUS.read_text(encoding="utf-8"))


def manifest() -> dict:
    return json.loads(DEFAULT_MANIFEST.read_text(encoding="utf-8"))


def test_python_hashes_match_the_node_manifest_for_every_pair() -> None:
    pairs = corpus()
    rows = manifest()["pairs"]
    assert len(rows) == len(pairs)
    for row, pair in zip(rows, pairs):
        assert row[1] == pair_hash(pair["prompt"], pair["answer"]), row[0]
        assert row[2] == norm_pair_hash(pair["prompt"], pair["answer"]), row[0]


def test_gate_blocks_corpus_pairs_and_their_case_or_spacing_variants() -> None:
    gate = CorpusGate.load()
    pair = corpus()[100]
    assert gate.blocks(pair["prompt"], pair["answer"])
    assert gate.blocks("  " + pair["prompt"].upper(), pair["answer"].replace(" ", "  "))
    assert not gate.blocks(NOVEL_PROMPT, NOVEL_ANSWER)


def test_gate_blocks_an_unreviewed_answer_under_a_new_question() -> None:
    gate = CorpusGate.load()
    pair = next(p for p in corpus() if len(p["answer"]) > 80)
    assert gate.blocks("A completely different question?", pair["answer"])
    assert gate.blocks("Another one", "  " + pair["answer"].upper())
    assert not gate.blocks("Short?", "Yes.")


def test_payload_pair_reads_sft_and_dpo_shapes() -> None:
    sft = {"messages": [{"role": "system", "content": "s"}, {"role": "user", "content": "q"}, {"role": "assistant", "content": "a"}]}
    assert payload_pair(sft) == ("q", "a")
    dpo = {"prompt": "q", "chosen": "good", "rejected": "bad"}
    assert payload_pair(dpo) == ("q", "good")
    assert payload_pair({"messages": []}) is None


def run_prepare(tmp_path: Path, config: dict, *extra: str) -> dict:
    config_path = tmp_path / "mix.json"  # JSON is valid YAML
    config_path.write_text(json.dumps(config), encoding="utf-8")
    out = tmp_path / "out"
    subprocess.run(
        [sys.executable, str(PREPARE), "--config", str(config_path), "--out-dir", str(out), *extra],
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads((out / "manifest.json").read_text(encoding="utf-8"))


def sft_line(prompt: str, answer: str) -> str:
    return json.dumps({"messages": [{"role": "user", "content": prompt}, {"role": "assistant", "content": answer}]})


def test_prepare_drops_unreviewed_corpus_pairs_from_any_source(tmp_path: Path) -> None:
    pair = corpus()[0]
    teacher = tmp_path / "teacher.jsonl"
    teacher.write_text(
        sft_line(pair["prompt"], pair["answer"]) + "\n" + sft_line(NOVEL_PROMPT, NOVEL_ANSWER) + "\n",
        encoding="utf-8",
    )
    dpo = tmp_path / "dpo.jsonl"
    dpo.write_text(json.dumps({"prompt": pair["prompt"], "chosen": pair["answer"], "rejected": "no"}) + "\n", encoding="utf-8")
    result = run_prepare(
        tmp_path,
        {
            "min_tokens": 1,
            "val_fraction": 0,
            "sources": {"teacher": {"paths": [str(teacher)], "weight": 1.0}},
            "dpo": {"paths": [str(dpo)]},
        },
    )
    assert result["drops"]["unverified_corpus_pair"] == 2
    assert result["counts"]["train"] == 1
    assert result["counts"]["dpo_total"] == 0
    assert result["corpus_gate"]["verified_pairs"] == 0
    trained = (tmp_path / "out" / "train.jsonl").read_text(encoding="utf-8")
    assert NOVEL_PROMPT in trained and pair["prompt"] not in trained


def test_only_reviewed_pairs_enter_through_the_corpus_source(tmp_path: Path) -> None:
    pairs = [
        {"prompt": "Reviewed question about Kiln release notes?", "answer": "A reviewed answer that a person checked line by line."},
        {"prompt": "Unreviewed question about Kiln release notes?", "answer": "An unreviewed answer written by a teacher model."},
    ]
    corpus_path = tmp_path / "corpus.json"
    corpus_path.write_text(json.dumps(pairs), encoding="utf-8")
    hashes = [pair_hash(p["prompt"], p["answer"]) for p in pairs]
    manifest_path = tmp_path / "corpus-verification.json"
    manifest_path.write_text(
        json.dumps(
            {
                "reviews": {hashes[0]: {"by": "owner", "at": "2026-12-17"}},
                "pairs": [
                    [0, hashes[0], norm_pair_hash(pairs[0]["prompt"], pairs[0]["answer"]), "human", "seed", "verified"],
                    # Marked verified but with no review record: must stay out.
                    [1, hashes[1], norm_pair_hash(pairs[1]["prompt"], pairs[1]["answer"]), "model", "gemini", "verified"],
                ],
            }
        ),
        encoding="utf-8",
    )
    result = run_prepare(
        tmp_path,
        {
            "min_tokens": 1,
            "val_fraction": 0,
            "sources": {"kiln_corpus": {"type": "kiln_corpus", "corpus": str(corpus_path), "weight": 1.0}},
        },
        "--corpus-manifest",
        str(manifest_path),
    )
    assert result["counts"]["train"] == 1
    assert result["corpus_gate"] == {**result["corpus_gate"], "verified_pairs": 1, "blocked_pairs": 1}
    trained = (tmp_path / "out" / "train.jsonl").read_text(encoding="utf-8")
    assert "Reviewed question" in trained and "Unreviewed question" not in trained


def test_prepare_refuses_to_run_without_the_manifest(tmp_path: Path) -> None:
    config_path = tmp_path / "mix.json"
    config_path.write_text(json.dumps({"sources": {"x": {"paths": []}}}), encoding="utf-8")
    completed = subprocess.run(
        [sys.executable, str(PREPARE), "--config", str(config_path), "--out-dir", str(tmp_path / "o"),
         "--corpus-manifest", str(tmp_path / "missing.json")],
        capture_output=True,
        text=True,
    )
    assert completed.returncode != 0
    assert "corpus manifest not found" in completed.stderr
