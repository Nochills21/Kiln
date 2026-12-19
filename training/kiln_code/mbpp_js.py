#!/usr/bin/env python3
"""Turn MBPP (crowd-sourced Python problems) into JavaScript tasks with tests.

    python training/kiln_code/mbpp_js.py            # fetch the pinned MBPP and build tasks

MBPP comes from google-research/google-research at a pinned commit (Apache-2.0
repository licence; the dataset card lists CC-BY-4.0). Each problem has a plain
English description, a Python reference solution and three `assert f(...) == x`
tests. This script keeps the description, reads the function name and
parameters from the reference solution, and translates each assert into a
Node `assert.deepStrictEqual` call. A problem is kept only when every one of
its tests translates (literals only: numbers, strings, booleans, None, lists,
tuples). The Python solution itself is never used as training data.

Splits follow the MBPP paper: tasks 601-974 (train) and 511-600 (validation)
are for stage 3 learning; tasks 11-510 (test) are held out for evaluation and
must never be trained on.
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
TRAINING = HERE.parent
sys.path.insert(0, str(TRAINING / "kiln_cpt"))

from build_domain_corpus import Source, fetch, verify_licence  # noqa: E402

MBPP = Source.from_dict({
    "id": "mbpp",
    "repo": "https://github.com/google-research/google-research",
    "commit": "98ace6a114111c2a4dbbf6e4eb085d78622fb781",
    "licence": "Apache-2.0",
    "licence_file": "LICENSE",
    "licence_marker": "Apache License",
    "attribution": "MBPP (Austin et al., 2021), google-research/google-research, Apache-2.0 repository licence",
    "format": "code",
    "include": ["mbpp/mbpp.jsonl"],
})
DEFAULT_OUT = TRAINING / "data" / "code"
DEFAULT_CACHE = TRAINING / "data" / "sources"


class Untranslatable(ValueError):
    pass


@dataclass
class JsTask:
    task_id: int
    split: str
    name: str
    params: list[str]
    description: str
    tests: list[str]
    licence: str = MBPP.licence
    source: str = f"{MBPP.repo}@{MBPP.commit[:12]}:mbpp/mbpp.jsonl"

    def prompt(self) -> str:
        signature = f"{self.name}({', '.join(self.params)})"
        task = re.sub(r"\b[Pp]ython\s+", "", self.description.strip())
        return (f"Write a JavaScript function `{signature}` for this task: {task}\n"
                "Reply with the complete function in one ```js code block.")


def split_of(task_id: int) -> str | None:
    if 11 <= task_id <= 510:
        return "test"
    if 511 <= task_id <= 600:
        return "validation"
    if 601 <= task_id <= 974:
        return "train"
    return None  # 1-10 are the paper's few-shot examples


def to_js(node: ast.AST) -> str:
    """A Python literal expression as a JavaScript literal."""
    if isinstance(node, ast.Constant):
        value = node.value
        if value is None:
            return "null"
        if isinstance(value, bool):
            return "true" if value else "false"
        if isinstance(value, (int, float)):
            if isinstance(value, int) and abs(value) > 2**53:
                raise Untranslatable("integer beyond JavaScript's safe range")
            return repr(value)
        if isinstance(value, str):
            return json.dumps(value)
        raise Untranslatable(f"constant {type(value).__name__}")
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        return "-" + to_js(node.operand)
    if isinstance(node, (ast.List, ast.Tuple)):
        return "[" + ", ".join(to_js(item) for item in node.elts) + "]"
    raise Untranslatable(type(node).__name__)


def translate_assert(source: str) -> tuple[str, str]:
    """`assert f(a, b) == x` -> (function name, JS assertion)."""
    tree = ast.parse(source.strip())
    statement = tree.body[0] if len(tree.body) == 1 else None
    if not isinstance(statement, ast.Assert):
        raise Untranslatable("not a single assert")
    test = statement.test
    if not (isinstance(test, ast.Compare) and len(test.ops) == 1 and isinstance(test.ops[0], ast.Eq)):
        raise Untranslatable("not an equality")
    call = test.left
    if not (isinstance(call, ast.Call) and isinstance(call.func, ast.Name)) or call.keywords:
        raise Untranslatable("left side is not a plain call")
    args = ", ".join(to_js(arg) for arg in call.args)
    expected = to_js(test.comparators[0])
    return call.func.id, f"assert.deepStrictEqual({call.func.id}({args}), {expected});"


def signature(code: str, name: str) -> list[str]:
    match = re.search(rf"def\s+{re.escape(name)}\s*\(([^)]*)\)", code)
    if not match:
        raise Untranslatable("reference solution does not define the tested function")
    params = []
    for raw in match.group(1).split(","):
        param = raw.split("=")[0].split(":")[0].strip().lstrip("*")
        if param:
            params.append(param)
    return params


def translate(row: dict[str, Any]) -> JsTask:
    split = split_of(int(row["task_id"]))
    if split is None:
        raise Untranslatable("few-shot example")
    if row.get("test_setup_code", "").strip():
        raise Untranslatable("needs setup code")
    names, tests = set(), []
    for line in row["test_list"]:
        name, js = translate_assert(line)
        names.add(name)
        tests.append(js)
    if len(names) != 1:
        raise Untranslatable("tests call different functions")
    name = names.pop()
    return JsTask(task_id=int(row["task_id"]), split=split, name=name, params=signature(row["code"], name),
                  description=row["text"], tests=tests)


def build(mbpp_jsonl: Path, out: Path) -> dict[str, Any]:
    out.mkdir(parents=True, exist_ok=True)
    kept: dict[str, list[JsTask]] = {"train": [], "validation": [], "test": []}
    skipped: dict[str, int] = {}
    for line in mbpp_jsonl.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            task = translate(json.loads(line))
        except (Untranslatable, SyntaxError) as error:
            reason = str(error).split(":")[0]
            skipped[reason] = skipped.get(reason, 0) + 1
            continue
        kept[task.split].append(task)
    # Learning uses train + validation; the test split is evaluation only.
    files = {"mbpp_js_learn.jsonl": kept["train"] + kept["validation"], "mbpp_js_eval.jsonl": kept["test"]}
    for name, tasks in files.items():
        with (out / name).open("w", encoding="utf-8") as handle:
            for task in tasks:
                handle.write(json.dumps({**asdict(task), "prompt": task.prompt()}) + "\n")
    manifest = {"counts": {name: len(tasks) for name, tasks in files.items()}, "skipped": skipped,
                "source": MBPP.repo, "commit": MBPP.commit, "attribution": MBPP.attribution}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--cache", type=Path, default=DEFAULT_CACHE)
    p.add_argument("--out", type=Path, default=DEFAULT_OUT)
    p.add_argument("--mbpp", type=Path, default=None, help="use a local mbpp.jsonl instead of fetching")
    args = p.parse_args(argv)
    path = args.mbpp
    if path is None:
        root = fetch(MBPP.repo, MBPP.commit, [*MBPP.include, MBPP.licence_file], args.cache, offline=False)
        verify_licence(MBPP, root)
        path = root / "mbpp" / "mbpp.jsonl"
    manifest = build(path, args.out)
    print(json.dumps(manifest["counts"]), "skipped:", json.dumps(manifest["skipped"]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
