"""Stage 3: MBPP→JavaScript tasks, the Node grader, and verified-answer collection."""

from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

import pytest

TRAINING = Path(__file__).resolve().parents[1]
CODE = TRAINING / "kiln_code"
for extra in (CODE, TRAINING / "kiln_cpt"):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))

import mbpp_js  # noqa: E402
from grade import extract_code, grade  # noqa: E402
from solve import collect, evaluate, write_sft  # noqa: E402

needs_node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")

ROW_11 = {
    "task_id": 11, "text": "Write a python function to remove first and last occurrence of a given character from the string.",
    "code": "def remove_Occ(s,ch): \r\n    return s", "test_setup_code": "",
    "test_list": ['assert remove_Occ("hello","l") == "heo"', 'assert remove_Occ("abcda","a") == "bcd"', 'assert remove_Occ("PHP","P") == "H"'],
}
SOLUTION_11 = """```js
function remove_Occ(s, ch) {
  const first = s.indexOf(ch);
  if (first !== -1) s = s.slice(0, first) + s.slice(first + 1);
  const last = s.lastIndexOf(ch);
  if (last !== -1) s = s.slice(0, last) + s.slice(last + 1);
  return s;
}
```"""


def test_asserts_translate_to_node_deep_equality() -> None:
    name, js = mbpp_js.translate_assert("assert f([1, -2], (3, 'a'), None, True) == [[1, 2], 0.5]")
    assert name == "f"
    assert js == 'assert.deepStrictEqual(f([1, -2], [3, "a"], null, true), [[1, 2], 0.5]);'
    for bad in ("assert f({1: 2}) == 1", "assert f(x) == 1", "assert f(1) != 2", "assert f(1)", "assert f(a=1) == 2"):
        with pytest.raises((mbpp_js.Untranslatable, SyntaxError)):
            mbpp_js.translate_assert(bad)


def test_splits_follow_the_mbpp_paper() -> None:
    assert [mbpp_js.split_of(i) for i in (5, 11, 510, 511, 600, 601, 974)] == [None, "test", "test", "validation", "validation", "train", "train"]


def test_translate_keeps_description_signature_and_drops_python_wording() -> None:
    task = mbpp_js.translate(ROW_11)
    assert task.split == "test" and task.name == "remove_Occ" and task.params == ["s", "ch"]
    assert len(task.tests) == 3
    prompt = task.prompt()
    assert "`remove_Occ(s, ch)`" in prompt and "python" not in prompt.lower()


def test_build_writes_learn_and_eval_files_without_mixing(tmp_path: Path) -> None:
    rows = [ROW_11, {**ROW_11, "task_id": 700}, {**ROW_11, "task_id": 3}, {**ROW_11, "task_id": 701, "test_list": ["assert f({1: 2}) == 1"]}]
    path = tmp_path / "mbpp.jsonl"
    path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
    manifest = mbpp_js.build(path, tmp_path / "out")
    assert manifest["counts"] == {"mbpp_js_learn.jsonl": 1, "mbpp_js_eval.jsonl": 1}
    learn = [json.loads(l) for l in (tmp_path / "out" / "mbpp_js_learn.jsonl").read_text().splitlines()]
    assert [t["task_id"] for t in learn] == [700]


def test_extract_code_prefers_the_block_defining_the_function() -> None:
    answer = "Here:\n```js\nconsole.log(1)\n```\nand\n```javascript\nfunction f(x) { return x }\n```"
    assert extract_code(answer, "f") == "function f(x) { return x }"
    assert extract_code("no code", "f") is None


@needs_node
def test_grader_runs_translated_tests_with_node() -> None:
    task = mbpp_js.translate(ROW_11)
    assert grade(SOLUTION_11, task.name, task.tests).passed
    wrong = grade("```js\nfunction remove_Occ(s, ch) { return s }\n```", task.name, task.tests)
    assert not wrong.passed and "AssertionError" in wrong.reason
    hang = grade("```js\nfunction remove_Occ(s, ch) { while (true) {} }\n```", task.name, task.tests, timeout=1)
    assert hang.reason == "timeout"


def fake_generator(answers_by_prompt):
    def generate(prompts, k, temperature):
        return [answers_by_prompt(p)[:k] for p in prompts]
    return generate


@needs_node
def test_collect_keeps_only_distinct_passing_answers_and_refuses_eval_tasks() -> None:
    task = {**mbpp_js.asdict(mbpp_js.translate({**ROW_11, "task_id": 700})), "prompt": "p"}
    bad = "```js\nfunction remove_Occ(s, ch) { return s }\n```"
    respaced = SOLUTION_11.replace("  ", "    ")
    rows, stats = collect([task], fake_generator(lambda p: [bad, SOLUTION_11, SOLUTION_11, respaced, bad]), k=5, temperature=0.8)
    assert stats["solved"] == 1 and len(rows) == 1  # the respaced copy is a duplicate
    assert rows[0]["origin"] == "kiln-self-verified" and rows[0]["messages"][0]["content"] == "p"
    with pytest.raises(ValueError, match="evaluation only"):
        collect([{**task, "split": "test"}], fake_generator(lambda p: [SOLUTION_11]), k=1, temperature=0.8)


@needs_node
def test_evaluate_reports_pass_at_1() -> None:
    task = {**mbpp_js.asdict(mbpp_js.translate(ROW_11)), "prompt": "p"}
    report = evaluate([task, {**task, "task_id": 12}], fake_generator(lambda p: [SOLUTION_11]))
    assert report["pass_at_1"] == 1.0 and report["total"] == 2


def test_write_sft_mixes_in_chat_replay_and_holds_out_tasks(tmp_path: Path) -> None:
    rows = [{"task_id": i, "messages": [{"role": "user", "content": f"q{i}"}, {"role": "assistant", "content": "a"}]} for i in range(600, 700)]
    replay = [{"messages": [{"role": "user", "content": f"chat{i}"}, {"role": "assistant", "content": "b"}]} for i in range(500)]
    write_sft(rows, replay, tmp_path, {"kept": 100})
    train = (tmp_path / "sft_train.jsonl").read_text().splitlines()
    evals = (tmp_path / "sft_eval.jsonl").read_text().splitlines()
    manifest = json.loads((tmp_path / "manifest.json").read_text())
    assert manifest["replay_rows"] == 100 - manifest["eval_rows"]
    assert len(train) == 2 * (100 - len(evals)) and 0 < len(evals) < 30


@needs_node
def test_page_requests_vary_and_the_app_checker_grades_them() -> None:
    import pages

    requests = pages.briefs(50)
    assert len({r["request"] for r in requests}) == 50
    system = pages.prompts()
    assert system["kiln"].startswith("You are Kiln") and "Load nothing from the internet" in system["build"]
    good = ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
            "<title>Bakery</title></head><body><main><p>Bread</p></main></body></html>")
    bad = '<html><body><img src="https://x.test/a.png"></body></html>'
    issues = pages.check([good, bad])
    assert issues[0] == [] and len(issues[1]) >= 4


@needs_node
def test_collect_pages_keeps_only_pages_that_pass(tmp_path) -> None:
    import pages
    from solve import collect_pages

    good = ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
            "<title>Bakery</title></head><body><main><p>Bread</p></main></body></html>")
    requests = pages.briefs(2)
    answers = {f"Build this: {requests[0]['request']}": ["```html\n<p>broken</p>\n```", f"```html\n{good}\n```"],
               f"Build this: {requests[1]['request']}": ["no page", "```html\n<html></html>\n```"]}

    def generate(prompts, k, temperature, system=None, max_tokens=None):
        assert system == "RULES" and max_tokens
        return [answers[p][:k] for p in prompts]

    rows, stats = collect_pages(requests, generate, 2, 0.8, "RULES", pages.check)
    assert stats == {"page_requests": 2, "pages_kept": 1}
    assert rows[0]["messages"][0] == {"role": "system", "content": "RULES"}
    assert good in rows[0]["messages"][2]["content"] and rows[0]["origin"] == "kiln-self-verified"
