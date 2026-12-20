#!/usr/bin/env python3
"""Build Kiln's stage 2 (chat and building) instruction data.

    python training/kiln_sft/build_sft_data.py                 # all sources
    python training/kiln_sft/build_sft_data.py --no-oasst      # offline: docs only

Three sources, none of them written by another model:

* doc-qa       Questions formed from the section headings of the licensed docs
               built in stage 1 (React, TypeScript, Vue, Svelte); the answer is
               the human-written section itself. Licence: the doc's licence.
* abstention   "What does React's `X` do?" for every real React API in the docs
               (answered from its reference page) and for made-up names that
               look real (answered by saying it does not exist). This is what
               teaches Kiln to say it does not know instead of inventing.
* oasst        Human-written conversations from OpenAssistant (Apache-2.0),
               following the best-ranked reply at each turn. Needs network.

Every example carries its source, licence and origin, passes the corpus gate
(no unreviewed pair from the old 20,120-pair corpus), and is split into train
and eval by a stable hash.
"""

from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import random
import re
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any, Iterable, Iterator

HERE = Path(__file__).resolve().parent
TRAINING = HERE.parent
if str(TRAINING) not in sys.path:
    sys.path.insert(0, str(TRAINING))

from scripts.corpus_gate import CorpusGate  # noqa: E402

DEFAULT_DOMAIN = TRAINING / "data" / "domain"
DEFAULT_OUT = TRAINING / "data" / "sft"
EVAL_PERCENT = 5

FRAMEWORK = {"react-docs": "React", "typescript-docs": "TypeScript", "vue-docs": "Vue", "svelte-docs": "Svelte"}
QUESTION_TEMPLATES = [
    "How does {topic} work in {fw}?",
    "Can you explain {topic} in {fw}?",
    "What should I know about {topic} in {fw}?",
    "I'm building with {fw}. Walk me through {topic}.",
    "{fw}: {topic} — how do I use it?",
]
SKIP_HEADINGS = re.compile(r"^(reference|usage|troubleshooting|caveats|parameters|returns|overview|introduction|recap|challenges|next steps|try out some challenges|examples?|see also)$", re.I)
MIN_ANSWER, MAX_ANSWER = 300, 3500

REACT_API_PATH = re.compile(r"^src/content/reference/react(?:-dom)?/(?:[a-z-]+/)?([A-Za-z_][A-Za-z0-9_]*)\.md$")
NOT_APIS = {"index", "apis", "components", "hooks", "legacy", "browser", "server", "static"}
# Made-up names built to look like React's own. Any that match a real API found
# in the docs are dropped automatically.
FAKE_PARTS = {
    "use": [q + n for q in ("Async", "Server", "Stable", "Shared", "Global", "Persistent", "Lazy", "Synced")
            for n in ("State", "Effect", "Ref", "Memo", "Store", "Props")],
    "create": ["Store", "Signal", "RenderRoot", "Hookset", "AsyncContext", "Boundary"],
    "": ["ErrorFence", "StrictBoundary", "AsyncFragment", "PortalGroup", "LazyBoundary"],
}


# --- helpers ---------------------------------------------------------------------

def sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def is_eval(key: str) -> bool:
    return int(sha(key)[:8], 16) % 100 < EVAL_PERCENT


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    with path.open(encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def example(messages: list[dict[str, str]], source: str, licence: str, origin: str, ref: str, **extra: Any) -> dict[str, Any]:
    return {"messages": messages, "source": source, "licence": licence, "origin": origin, "ref": ref, **extra}


def topic_from_heading(heading: str) -> str:
    text = re.sub(r"`([^`]*)`", r"\1", heading).strip().rstrip(".:")
    text = re.sub(r"\s+", " ", text)
    # "Creating and nesting components" -> "creating and nesting components"
    if text and not re.match(r"^[A-Z0-9]{2,}", text) and not re.match(r"^[A-Z][a-z]+[A-Z]", text):
        text = text[0].lower() + text[1:]
    return text


def sections(markdown: str) -> Iterator[tuple[str, str]]:
    """(heading, body) for every `## ` section, without the heading line."""
    parts = re.split(r"^## (.+)$", markdown, flags=re.M)
    for heading, body in zip(parts[1::2], parts[2::2]):
        yield heading.strip(), body.strip()


def first_paragraph(markdown: str, name: str | None = None) -> str:
    """The defining paragraph: the first one that says what `name` is or does."""
    body = re.sub(r"^# .*\n+", "", markdown.strip())
    paragraphs = [p.strip() for p in body.split("\n\n")
                  if p.strip() and not p.lstrip().startswith(("```", "#", "-", "*", "|", "<"))]
    if name:
        defining = re.compile(rf"`<?{re.escape(name)}>?`[^.]*?\b(?:is|lets you|returns|creates|renders|accepts)\b")
        paragraphs = [p for p in paragraphs if defining.search(p)] or paragraphs
    para = paragraphs[0] if paragraphs else ""
    return re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", para)


# --- doc Q&A -----------------------------------------------------------------------

def doc_qa(domain_docs: Iterable[dict[str, Any]]) -> Iterator[dict[str, Any]]:
    for doc in domain_docs:
        framework = FRAMEWORK.get(doc["source"])
        if not framework or doc.get("kind") != "docs":
            continue
        for heading, body in sections(doc["text"]):
            if SKIP_HEADINGS.match(heading.strip("` ")) or not (MIN_ANSWER <= len(body) <= MAX_ANSWER):
                continue
            topic = topic_from_heading(heading)
            if len(topic) < 4:
                continue
            ref = f"{doc['repo']}@{doc['commit'][:12]}:{doc['path']}#{heading}"
            template = QUESTION_TEMPLATES[int(sha(ref)[:4], 16) % len(QUESTION_TEMPLATES)]
            yield example(
                [{"role": "user", "content": template.format(topic=topic, fw=framework)},
                 {"role": "assistant", "content": body}],
                source=f"doc-qa:{doc['source']}", licence=doc["licence"], origin="human", ref=ref,
            )


# --- grounded answers (retrieval) ------------------------------------------------------

# Must match desktop/retrieval.js groundingFor() (a test checks this).
GROUNDING_HEADER = (
    "Reference passages from the official docs (licensed for this use). Use them when they answer the "
    "question and cite them as [1], [2]. If they do not cover the question, answer from what you know or "
    "say you are not sure."
)
LABEL = {"react-docs": "React", "typescript-docs": "TypeScript", "vue-docs": "Vue", "svelte-docs": "Svelte"}


def grounded(rows: list[dict[str, Any]], passages_per: int = 3, share: int = 40) -> Iterator[dict[str, Any]]:
    """Doc Q&A again, but with looked-up passages in the system turn, as the
    desktop app supplies them: the right section plus distractors, in random
    order, and an answer that cites the right one. About `share`% of rows are
    used; the rest of the time Kiln still answers without lookup."""
    pool = [r for r in rows if r["source"].startswith("doc-qa:")]
    for row in pool:
        seed = int(sha(row["ref"])[:8], 16)
        if seed % 100 >= share:
            continue
        rng = random.Random(seed)
        distractors = rng.sample([r for r in pool if r["ref"].split("#")[0] != row["ref"].split("#")[0]], k=min(passages_per - 1, len(pool) - 1))
        chosen = [row, *distractors]
        rng.shuffle(chosen)
        right = chosen.index(row) + 1
        per = 3600 // len(chosen)
        blocks = []
        for i, r in enumerate(chosen, 1):
            framework = LABEL.get(r["source"].split(":", 1)[1], r["source"])
            title = r["ref"].split("#", 1)[1]
            blocks.append(f"[{i}] {framework}: {title}\n{r['messages'][1]['content'][:per]}")
        context = GROUNDING_HEADER + "\n\n" + "\n\n".join(blocks)
        yield example(
            [{"role": "system", "content": context},
             {"role": "user", "content": row["messages"][0]["content"]},
             {"role": "assistant", "content": f"{row['messages'][1]['content']}\n\nSource: [{right}]"}],
            source=row["source"].replace("doc-qa:", "grounded:"), licence=row["licence"], origin="human+template",
            ref=f"grounded:{row['ref']}", split_key=row["ref"],  # same split as its plain twin
        )


# --- abstention --------------------------------------------------------------------

def react_apis(domain_docs: Iterable[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    apis = {}
    for doc in domain_docs:
        if doc["source"] != "react-docs":
            continue
        match = REACT_API_PATH.match(doc["path"])
        if match and match.group(1) not in NOT_APIS:
            apis[match.group(1)] = doc
    return apis


def fake_names(real: set[str]) -> list[str]:
    names = sorted({prefix + part for prefix, parts in FAKE_PARTS.items() for part in parts} - real)
    lowered = {name.lower() for name in real}
    return [name for name in names if name.lower() not in lowered]


ASK = [
    "What does React's `{name}` do?",
    "How do I use `{name}` in React?",
    "Is `{name}` a built-in React API? Show me an example.",
]


def abstention(domain_docs: list[dict[str, Any]]) -> Iterator[dict[str, Any]]:
    apis = react_apis(domain_docs)
    real = set(apis)
    for name, doc in sorted(apis.items()):
        answer = first_paragraph(doc["text"], name)
        if len(answer) < 40 or name not in answer:
            continue
        ask = ASK[int(sha(name)[:4], 16) % len(ASK)].format(name=name)
        yield example(
            [{"role": "user", "content": ask},
             {"role": "assistant", "content": f"{answer}\n\nThe React reference page for `{name}` covers its parameters, return value and caveats."}],
            source="abstention:real", licence=doc["licence"], origin="human+template",
            ref=f"{doc['repo']}@{doc['commit'][:12]}:{doc['path']}", api=name, exists=True,
        )
    for name in fake_names(real):
        closest = difflib.get_close_matches(name, sorted(real), n=1, cutoff=0.5)
        hint = f" If you meant `{closest[0]}`, I can explain that one." if closest else ""
        ask = ASK[int(sha(name)[:4], 16) % len(ASK)].format(name=name)
        yield example(
            [{"role": "user", "content": ask},
             {"role": "assistant", "content":
              f"I don't know of a React API called `{name}`. It isn't part of React's built-in APIs or Hooks in the "
              f"React reference, so I can't tell you how it behaves, and I won't guess. It might come from a library or "
              f"your own code; if so, share where it's imported from.{hint}"}],
            source="abstention:fake", licence="own-work", origin="template", ref=f"fake:{name}", api=name, exists=False,
        )


# --- OASST ---------------------------------------------------------------------------

def oasst_threads(rows: Iterable[dict[str, Any]], langs: set[str], max_turns: int = 4) -> Iterator[dict[str, Any]]:
    """Best-ranked human conversation threads from OpenAssistant message rows."""
    by_parent: dict[str | None, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        if row.get("deleted") or row.get("review_result") is False:
            continue
        by_parent[row.get("parent_id")].append(row)

    def best_child(message_id: str, role: str) -> dict[str, Any] | None:
        children = [c for c in by_parent.get(message_id, []) if c.get("role") == role]
        if not children:
            return None
        ranked = [c for c in children if c.get("rank") is not None]
        return min(ranked, key=lambda c: c["rank"]) if ranked else children[0]

    for root in by_parent.get(None, []):
        if root.get("role") != "prompter" or root.get("lang") not in langs:
            continue
        messages = [{"role": "user", "content": root["text"].strip()}]
        node = root
        while len(messages) < max_turns * 2:
            reply = best_child(node["message_id"], "assistant")
            if not reply:
                break
            messages.append({"role": "assistant", "content": reply["text"].strip()})
            follow = best_child(reply["message_id"], "prompter")
            if not follow:
                break
            messages.append({"role": "user", "content": follow["text"].strip()})
            node = follow
        if messages[-1]["role"] == "user":
            messages.pop()
        if len(messages) >= 2:
            yield example(messages, source="oasst", licence="Apache-2.0", origin="human",
                          ref=f"oasst:{root['message_id']}", lang=root.get("lang"))


def load_oasst(name: str, langs: set[str]) -> Iterator[dict[str, Any]]:
    from datasets import load_dataset

    rows = load_dataset(name, split="train")
    yield from oasst_threads(rows, langs)


# --- build -----------------------------------------------------------------------------

def build(domain_dir: Path, out: Path, oasst: str | None, langs: set[str], gate: CorpusGate | None = None, log=print) -> dict[str, Any]:
    domain_docs = read_jsonl(domain_dir / "domain_train.jsonl")  # never the held-out domain docs
    gate = gate or CorpusGate.load()
    qa = list(doc_qa(domain_docs))
    generators: list[tuple[str, Iterable[dict[str, Any]]]] = [
        ("doc-qa", qa), ("grounded", grounded(qa)), ("abstention", abstention(domain_docs))]
    if oasst:
        generators.append(("oasst", load_oasst(oasst, langs)))

    out.mkdir(parents=True, exist_ok=True)
    counts: dict[str, dict[str, int]] = {}
    seen: set[str] = set()
    with (out / "sft_train.jsonl").open("w", encoding="utf-8") as train, (out / "sft_eval.jsonl").open("w", encoding="utf-8") as held:
        for name, rows in generators:
            stats = {"train": 0, "eval": 0, "duplicates": 0, "gated": 0}
            for row in rows:
                user = next(m["content"] for m in row["messages"] if m["role"] == "user")
                answer = next(m["content"] for m in reversed(row["messages"]) if m["role"] == "assistant")
                if gate.blocks(user, answer):
                    stats["gated"] += 1
                    continue
                key = sha(json.dumps(row["messages"], ensure_ascii=False))
                if key in seen:
                    stats["duplicates"] += 1
                    continue
                seen.add(key)
                split = "eval" if is_eval(row.get("split_key", row["ref"])) else "train"
                (held if split == "eval" else train).write(json.dumps(row, ensure_ascii=False) + "\n")
                stats[split] += 1
            counts[name] = stats
            log(f"{name}: {stats['train']} train, {stats['eval']} eval")
    manifest = {"counts": counts, "eval_percent": EVAL_PERCENT, "domain_manifest": _maybe(domain_dir / "manifest.json"),
                "oasst": oasst, "langs": sorted(langs)}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def _maybe(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8")).get("outputs") if path.exists() else None


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--domain-dir", type=Path, default=DEFAULT_DOMAIN)
    p.add_argument("--out", type=Path, default=DEFAULT_OUT)
    p.add_argument("--oasst", default="OpenAssistant/oasst1", help="Hugging Face dataset id (Apache-2.0)")
    p.add_argument("--no-oasst", action="store_true")
    p.add_argument("--langs", default="en,ar", help="OASST languages to keep")
    args = p.parse_args(argv)
    if not (args.domain_dir / "domain_train.jsonl").exists():
        print("error: build the stage 1 domain corpus first (kiln.ps1 data)", file=sys.stderr)
        return 1
    manifest = build(args.domain_dir, args.out, None if args.no_oasst else args.oasst, set(args.langs.split(",")))
    total = sum(s["train"] for s in manifest["counts"].values())
    print(f"wrote {total:,} training examples to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
