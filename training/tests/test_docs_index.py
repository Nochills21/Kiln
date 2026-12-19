"""Docs passages for offline lookup in the desktop app."""

from __future__ import annotations

import json
import sys
from pathlib import Path

TRAINING = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TRAINING / "export"))

import docs_index  # noqa: E402

DOC = {"source": "react-docs", "kind": "docs", "licence": "CC-BY-4.0", "repo": "https://github.com/reactjs/react.dev",
       "commit": "3d9862bce9612a3aefb110d6e1f623e907e8bce2", "path": "src/content/reference/react/useState.md"}


def test_sections_become_titled_passages_with_links(tmp_path: Path) -> None:
    long = "\n\n".join(f"Paragraph {i} explains state updates in detail, with an example. " * 4 for i in range(12))
    text = f"# useState\n\nIntro text that is long enough to keep as a passage on its own here.\n\n## Usage\n\n{long}\n\n### Tiny\n\nshort"
    domain = tmp_path / "domain"
    domain.mkdir()
    rows = [{**DOC, "text": text}, {**DOC, "kind": "code", "text": "// a.ts\nexport const a = 1;" * 50}]
    (domain / "domain_train.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
    out = tmp_path / "docs.jsonl"
    assert docs_index.main(["--domain-dir", str(domain), "--out", str(out)]) == 0
    passages = [json.loads(line) for line in out.read_text(encoding="utf-8").splitlines()]
    titles = {p["title"] for p in passages}
    assert "useState — Usage" in titles and "useState — Tiny" not in titles  # too short to keep
    usage = [p for p in passages if p["title"] == "useState — Usage"]
    assert len(usage) > 1 and all(len(p["text"]) <= docs_index.MAX_CHARS * 2 for p in usage)
    assert all(p["source"] == "React" and p["url"].endswith(f"/blob/{DOC['commit']}/{DOC['path']}") for p in passages)
    assert not any("export const a" in p["text"] for p in passages)  # code files are not passages
