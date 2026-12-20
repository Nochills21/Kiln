"""Run a model's JavaScript answer against a task's tests with Node.

The answer is untrusted code, so it runs in a fresh temporary directory, in its
own process, with a hard timeout and no inherited secrets in the environment.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass

FENCE = re.compile(r"```(?:js|javascript|ts|typescript|jsx)?[ \t]*\n(.*?)```", re.S | re.I)
SAFE_ENV_KEYS = ("PATH", "SYSTEMROOT", "TEMP", "TMP")


@dataclass
class Result:
    passed: bool
    reason: str


def extract_code(answer: str, name: str) -> str | None:
    """The code block that defines `name`, or the first code block, or bare code."""
    blocks = FENCE.findall(answer)
    for block in blocks:
        if re.search(rf"\b(?:function\s+{re.escape(name)}\b|(?:const|let|var)\s+{re.escape(name)}\s*=)", block):
            return block.strip()
    if blocks:
        return blocks[0].strip()
    if re.search(rf"\bfunction\s+{re.escape(name)}\b", answer):
        return answer.strip()
    return None


def node_binary() -> str | None:
    return shutil.which("node")


def run_tests(code: str, tests: list[str], timeout: float = 5.0) -> Result:
    node = node_binary()
    if node is None:
        return Result(False, "node not installed")
    program = 'const assert = require("node:assert");\n' + code + "\n;\n" + "\n".join(tests) + "\n"
    env = {key: os.environ[key] for key in SAFE_ENV_KEYS if key in os.environ}
    with tempfile.TemporaryDirectory(prefix="kiln-grade-") as tmp:
        path = os.path.join(tmp, "candidate.cjs")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(program)
        try:
            done = subprocess.run([node, path], cwd=tmp, env=env, capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            return Result(False, "timeout")
    if done.returncode == 0:
        return Result(True, "passed")
    first = next((line.strip() for line in done.stderr.splitlines() if re.match(r"^\w*Error\b", line.strip())),
                 done.stderr.strip()[:200])
    return Result(False, first[:300])


def grade(answer: str, name: str, tests: list[str], timeout: float = 5.0) -> Result:
    code = extract_code(answer, name)
    if code is None:
        return Result(False, "no code found")
    return run_tests(code, tests, timeout)
