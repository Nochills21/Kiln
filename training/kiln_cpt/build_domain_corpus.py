#!/usr/bin/env python3
"""Build Kiln's domain corpus for continued pretraining from pinned sources.

    python training/kiln_cpt/build_domain_corpus.py            # fetch + build
    python training/kiln_cpt/build_domain_corpus.py --offline  # reuse the cache

For every source in sources.yaml this fetches exactly the pinned commit (a
shallow, sparse git fetch), checks that the licence file still says what we
expect, extracts readable text, and writes JSONL documents that each carry
their repo, commit, path and licence. It also writes a held-out evaluation
split, a manifest with counts, and ATTRIBUTION.md for the CC-BY sources.

Only the standard library, PyYAML and git are needed, so it runs the same on
the Windows laptop, in CI and on Linux.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import subprocess
import sys
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Iterator

import yaml

HERE = Path(__file__).resolve().parent
TRAINING = HERE.parent
DEFAULT_SOURCES = HERE / "sources.yaml"
DEFAULT_OUT = TRAINING / "data" / "domain"
DEFAULT_CACHE = TRAINING / "data" / "sources"

EVAL_PERCENT = 2  # documents whose hash lands in the first 2% are held out
MAX_CODE_BYTES = 300_000
MAX_AVG_LINE = 300  # longer average lines are minified or generated code
MIN_DOC_CHARS = 200
CHARS_PER_TOKEN = 4.0  # rough estimate for planning; the trainer counts exactly


class SourceError(RuntimeError):
    """A source could not be fetched or failed its licence check."""


@dataclass
class Source:
    id: str
    repo: str
    commit: str
    licence: str
    licence_file: str
    licence_marker: str
    attribution: str
    kind: str
    format: str
    include: list[str]
    exclude: list[str] = field(default_factory=list)

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> "Source":
        missing = [key for key in ("id", "repo", "commit", "licence", "licence_file", "licence_marker", "format", "include") if not raw.get(key)]
        if missing:
            raise SourceError(f"source {raw.get('id', '?')} is missing {', '.join(missing)}")
        if not re.fullmatch(r"[0-9a-f]{40}", str(raw["commit"])):
            raise SourceError(f"source {raw['id']} must pin a full 40-character commit, not {raw['commit']!r}")
        return cls(
            id=str(raw["id"]),
            repo=str(raw["repo"]),
            commit=str(raw["commit"]),
            licence=str(raw["licence"]),
            licence_file=str(raw["licence_file"]),
            licence_marker=str(raw["licence_marker"]),
            attribution=str(raw.get("attribution") or raw["repo"]),
            kind=str(raw.get("kind") or "docs"),
            format=str(raw["format"]),
            include=list(raw["include"]),
            exclude=list(raw.get("exclude") or []),
        )


def load_sources(path: Path) -> list[Source]:
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    sources = [Source.from_dict(item) for item in data.get("sources") or []]
    ids = [source.id for source in sources]
    if len(ids) != len(set(ids)):
        raise SourceError("source ids must be unique")
    return sources


# --- paths -------------------------------------------------------------------

def glob_regex(pattern: str) -> re.Pattern[str]:
    """Translate a gitignore-style glob (*, **, ?) to an anchored regex."""
    out = []
    i = 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pattern[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    return re.compile("^" + "".join(out) + "$")


def selected(path: str, include: list[str], exclude: list[str]) -> bool:
    return any(glob_regex(p).match(path) for p in include) and not any(glob_regex(p).match(path) for p in exclude)


# --- fetching ------------------------------------------------------------------

def git(args: list[str], cwd: Path) -> str:
    completed = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    if completed.returncode != 0:
        raise SourceError(f"git {' '.join(args)} failed: {completed.stderr.strip()[-400:]}")
    return completed.stdout.strip()


def checkout_dir(cache: Path, repo: str, commit: str) -> Path:
    name = re.sub(r"[^A-Za-z0-9]+", "_", repo.split("github.com/")[-1]).strip("_")
    return cache / f"{name}-{commit[:12]}"


def fetch(repo: str, commit: str, patterns: list[str], cache: Path, offline: bool) -> Path:
    """Check out one commit of a repository, limited to the files we use."""
    target = checkout_dir(cache, repo, commit)
    if (target / ".git").exists():
        try:
            if git(["rev-parse", "HEAD"], target) == commit:
                return target
        except SourceError:
            pass
    if offline:
        raise SourceError(f"{repo}@{commit[:12]} is not in the cache and --offline is set")
    target.mkdir(parents=True, exist_ok=True)
    git(["init", "-q"], target)
    try:
        git(["remote", "add", "origin", repo], target)
    except SourceError:
        git(["remote", "set-url", "origin", repo], target)
    git(["sparse-checkout", "init", "--no-cone"], target)
    git(["sparse-checkout", "set", "--no-cone", *patterns], target)
    try:
        git(["fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", commit], target)
    except SourceError:
        git(["fetch", "-q", "--depth", "1", "origin", commit], target)
    git(["checkout", "-q", "FETCH_HEAD"], target)
    if git(["rev-parse", "HEAD"], target) != commit:
        raise SourceError(f"{repo}: checked out the wrong commit")
    return target


def verify_licence(source: Source, root: Path) -> None:
    licence = root / source.licence_file
    if not licence.is_file():
        raise SourceError(f"{source.id}: licence file {source.licence_file} is missing at {source.commit[:12]}")
    text = licence.read_text(encoding="utf-8", errors="replace")
    if source.licence_marker not in text:
        raise SourceError(
            f"{source.id}: {source.licence_file} no longer contains {source.licence_marker!r}; "
            "review the licence before using this source"
        )


def files_for(source: Source, root: Path) -> list[str]:
    tracked = git(["ls-files"], root).splitlines()
    return sorted(path for path in tracked if selected(path, source.include, source.exclude))


# --- extraction ----------------------------------------------------------------

FRONTMATTER = re.compile(r"\A---\s*\n(.*?)\n---\s*\n", re.S)
FRONTMATTER_TITLE = re.compile(r"^title:\s*(.+)$", re.M)
HEADING_ANCHOR = re.compile(r"\s*\{(?:/\*.*?\*/|#[\w-]+)\}")  # {/*id*/} and {#id}
TAG_ONLY_LINE = re.compile(r"^\s*</?[A-Za-z][\w:.-]*(?:\s[^>]*)?/?>\s*$")  # <Intro>, </div>, ...
MDX_IMPORT = re.compile(r"^(?:import|export)\s.+$")
CONTAINER_FENCE = re.compile(r"^\s*:::+.*$")
LEADING_BLOCK = re.compile(r"\A\s*<(script|style)\b[^>]*>.*?</\1>\s*", re.S)


def clean_markdown(text: str) -> str:
    title = ""
    match = FRONTMATTER.match(text)
    if match:
        # Frontmatter is not always valid YAML (Svelte titles like `{#if ...}`),
        # so read the title line directly.
        found = FRONTMATTER_TITLE.search(match.group(1))
        if found:
            title = found.group(1).strip().strip("'\"")
        text = text[match.end():]
    while True:
        stripped = LEADING_BLOCK.sub("", text, count=1)
        if stripped == text:
            break
        text = stripped
    lines: list[str] = []
    in_fence = False
    for line in text.splitlines():
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
            lines.append(line)
            continue
        if in_fence:
            lines.append(line)
            continue
        if TAG_ONLY_LINE.match(line) or MDX_IMPORT.match(line) or CONTAINER_FENCE.match(line):
            continue
        lines.append(HEADING_ANCHOR.sub("", line).rstrip())
    body = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    if title and not body.startswith("# "):
        body = f"# {title}\n\n{body}"
    return body


def clean_code(text: str, path: str) -> str | None:
    if len(text.encode("utf-8")) > MAX_CODE_BYTES:
        return None
    lines = text.splitlines() or [""]
    if sum(len(line) for line in lines) / len(lines) > MAX_AVG_LINE:
        return None
    comment = "#" if path.endswith((".py", ".sh", ".yaml", ".yml")) else "//"
    return f"{comment} {path}\n{text.strip()}"


BLOCK_TAGS = re.compile(r"</?(?:p|div|li|dt|dd|tr|pre|table|ul|ol|dl|section|h[1-6]|br|hr)\b[^>]*>", re.I)
ANY_TAG = re.compile(r"<[^>]+>")
COMMENT = re.compile(r"<!--.*?-->", re.S)
SECTION_SPLIT = re.compile(r"(?=<h[23]\b)", re.I)
HEADING_TEXT = re.compile(r"<h[23]\b[^>]*>(.*?)</h[23]>", re.I | re.S)


def html_to_text(fragment: str) -> str:
    fragment = COMMENT.sub("", fragment)
    fragment = BLOCK_TAGS.sub("\n", fragment)
    fragment = ANY_TAG.sub("", fragment)
    fragment = html.unescape(fragment)
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in fragment.splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def whatwg_sections(text: str) -> Iterator[tuple[str, str]]:
    """Split the WHATWG HTML source into (heading, plain text) sections."""
    for index, chunk in enumerate(SECTION_SPLIT.split(text)):
        match = HEADING_TEXT.search(chunk)
        heading = html_to_text(match.group(1)) if match else f"section {index}"
        body = html_to_text(chunk)
        if body:
            yield heading, body


def extract(source: Source, root: Path, path: str) -> Iterator[tuple[str, str]]:
    """Yield (document path, text) pairs for one file."""
    raw = (root / path).read_text(encoding="utf-8", errors="replace")
    if source.format == "markdown":
        yield path, clean_markdown(raw)
    elif source.format == "code":
        cleaned = clean_code(raw, path)
        if cleaned:
            yield path, cleaned
    elif source.format == "whatwg-source":
        for heading, body in whatwg_sections(raw):
            yield f"{path}#{heading}", f"# {heading}\n\n{body}"
    else:
        raise SourceError(f"{source.id}: unknown format {source.format!r}")


# --- build ---------------------------------------------------------------------

def sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def is_eval(digest: str) -> bool:
    return int(digest[:8], 16) % 100 < EVAL_PERCENT


def build(sources: list[Source], cache: Path, out: Path, offline: bool = False, log=print) -> dict[str, Any]:
    out.mkdir(parents=True, exist_ok=True)
    groups: dict[tuple[str, str], list[Source]] = defaultdict(list)
    for source in sources:
        groups[(source.repo, source.commit)].append(source)

    seen: set[str] = set()
    stats: dict[str, dict[str, Any]] = {}
    train_path, eval_path = out / "domain_train.jsonl", out / "domain_eval.jsonl"
    with train_path.open("w", encoding="utf-8") as train, eval_path.open("w", encoding="utf-8") as held:
        for (repo, commit), members in groups.items():
            patterns = sorted({p for s in members for p in s.include} | {s.licence_file for s in members})
            root = fetch(repo, commit, patterns, cache, offline)
            for source in members:
                verify_licence(source, root)
                counts = {"files": 0, "docs": 0, "eval_docs": 0, "chars": 0, "duplicates": 0, "skipped": 0}
                for path in files_for(source, root):
                    counts["files"] += 1
                    for doc_path, text in extract(source, root, path):
                        if len(text) < MIN_DOC_CHARS:
                            counts["skipped"] += 1
                            continue
                        digest = sha256(" ".join(text.split()))
                        if digest in seen:
                            counts["duplicates"] += 1
                            continue
                        seen.add(digest)
                        record = {
                            "text": text,
                            "source": source.id,
                            "kind": source.kind,
                            "repo": source.repo,
                            "commit": source.commit,
                            "path": doc_path,
                            "licence": source.licence,
                            "sha256": digest,
                        }
                        held_out = is_eval(digest)
                        (held if held_out else train).write(json.dumps(record, ensure_ascii=False) + "\n")
                        counts["eval_docs" if held_out else "docs"] += 1
                        counts["chars"] += len(text)
                counts["est_tokens"] = int(counts["chars"] / CHARS_PER_TOKEN)
                stats[source.id] = {
                    **counts,
                    "repo": source.repo,
                    "commit": source.commit,
                    "licence": source.licence,
                    "attribution": source.attribution,
                }
                log(f"{source.id}: {counts['docs']} train + {counts['eval_docs']} eval docs, ~{counts['est_tokens']:,} tokens")

    manifest = {
        "sources": stats,
        "totals": {
            "docs": sum(s["docs"] for s in stats.values()),
            "eval_docs": sum(s["eval_docs"] for s in stats.values()),
            "chars": sum(s["chars"] for s in stats.values()),
            "est_tokens": sum(s["est_tokens"] for s in stats.values()),
        },
        "outputs": {
            "train": {"path": train_path.name, "sha256": file_sha256(train_path)},
            "eval": {"path": eval_path.name, "sha256": file_sha256(eval_path)},
        },
        "eval_percent": EVAL_PERCENT,
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (out / "ATTRIBUTION.md").write_text(attribution_markdown(sources), encoding="utf-8")
    return manifest


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def attribution_markdown(sources: Iterable[Source]) -> str:
    lines = [
        "# Attribution for Kiln's domain training data",
        "",
        "Kiln models trained on this corpus include material from the sources below.",
        "Ship this file (or its contents) with any model trained on it.",
        "",
        "| Source | Licence | Commit | Attribution |",
        "|---|---|---|---|",
    ]
    for source in sources:
        lines.append(f"| {source.repo} | {source.licence} | `{source.commit[:12]}` | {source.attribution} |")
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--sources", type=Path, default=DEFAULT_SOURCES)
    parser.add_argument("--cache", type=Path, default=DEFAULT_CACHE)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--offline", action="store_true", help="use only already-fetched sources")
    args = parser.parse_args(argv)
    try:
        manifest = build(load_sources(args.sources), args.cache, args.out, offline=args.offline)
    except SourceError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    totals = manifest["totals"]
    print(f"wrote {totals['docs']:,} training docs and {totals['eval_docs']:,} eval docs, ~{totals['est_tokens']:,} tokens")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
