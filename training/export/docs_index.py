#!/usr/bin/env python3
"""Package the licensed docs as passages Kiln can look up while answering.

    python training/export/docs_index.py --out kiln-docs.jsonl

Reads the stage 1 domain corpus (React, TypeScript, Vue, Svelte docs and the
HTML standard; all permissively licensed and pinned), splits each document at
its headings into passages of at most ~1,500 characters, and writes one JSON
line per passage with its title, source, licence and a link back to the exact
file and commit. The desktop app searches these offline and cites them.
Source code files are left out: passages are for explaining, not copying.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any, Iterator

TRAINING = Path(__file__).resolve().parents[1]
DEFAULT_DOMAIN = TRAINING / "data" / "domain"
MAX_CHARS = 1500
MIN_CHARS = 120
LABEL = {"react-docs": "React", "typescript-docs": "TypeScript", "vue-docs": "Vue", "svelte-docs": "Svelte", "whatwg-html": "HTML standard"}


def link(doc: dict[str, Any]) -> str:
    repo, commit, path = doc["repo"], doc["commit"], doc["path"].split("#")[0]
    return f"{repo}/blob/{commit}/{path}"


def split_sections(text: str) -> Iterator[tuple[str, str]]:
    """(heading, body) pairs at #, ## and ### headings."""
    title = ""
    heading, lines = "", []
    for line in text.splitlines():
        match = re.match(r"^(#{1,3}) (.+)$", line)
        if match:
            if lines:
                yield heading or title, "\n".join(lines).strip()
            if match.group(1) == "#":
                title = match.group(2).strip()
                heading = title
            else:
                heading = f"{title} — {match.group(2).strip()}" if title else match.group(2).strip()
            lines = []
        else:
            lines.append(line)
    if lines:
        yield heading or title, "\n".join(lines).strip()


def pieces(body: str) -> Iterator[str]:
    """Split a long section at paragraph breaks into passages of at most MAX_CHARS."""
    current = ""
    for paragraph in re.split(r"\n{2,}", body):
        if current and len(current) + len(paragraph) + 2 > MAX_CHARS:
            yield current
            current = ""
        current = f"{current}\n\n{paragraph}" if current else paragraph
        while len(current) > MAX_CHARS * 2:  # one huge paragraph
            yield current[:MAX_CHARS]
            current = current[MAX_CHARS:]
    if current:
        yield current


def passages(docs: list[dict[str, Any]]) -> Iterator[dict[str, Any]]:
    for doc in docs:
        if doc.get("kind") == "code":
            continue
        for heading, body in split_sections(doc["text"]):
            for n, text in enumerate(pieces(body)):
                if len(text) < MIN_CHARS:
                    continue
                yield {
                    "title": heading,
                    "source": LABEL.get(doc["source"], doc["source"]),
                    "licence": doc["licence"],
                    "url": link(doc),
                    "text": text.strip(),
                    "part": n,
                }


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--domain-dir", type=Path, default=DEFAULT_DOMAIN)
    p.add_argument("--out", type=Path, required=True)
    args = p.parse_args(argv)
    docs = []
    for name in ("domain_train.jsonl", "domain_eval.jsonl"):
        path = args.domain_dir / name
        if path.exists():
            docs += [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    if not docs:
        print("error: build the stage 1 domain corpus first", flush=True)
        return 1
    args.out.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with args.out.open("w", encoding="utf-8") as handle:
        for index, passage in enumerate(passages(docs)):
            handle.write(json.dumps({"id": index, **passage}, ensure_ascii=False) + "\n")
            count += 1
    print(f"wrote {count:,} passages to {args.out} ({args.out.stat().st_size / 1e6:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
