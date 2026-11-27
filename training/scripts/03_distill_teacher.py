#!/usr/bin/env python3
"""Generate synthetic Kiln trajectories with an OpenAI-compatible teacher.

The teacher receives Kiln's exact system prompt loaded from
agent/adapters/models.mjs and must return the same surface the runtime expects:
a <kiln_blueprint> block for planner seeds, or Kiln action tags for
builder/debugger seeds. Invalid generations are retried fresh and then dropped;
they are never silently repaired into a different format.

This is a build-time tool. It does not touch the browser QA service or the
runtime agent.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import random
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[2]
TRAINING = Path(__file__).resolve().parents[1]
if str(TRAINING) not in sys.path:
    sys.path.insert(0, str(TRAINING))

from schemas.trajectory import (  # noqa: E402
    ChatMessage,
    Diagnostic,
    SFTRecord,
    load_kiln_prompts,
    parse_blueprint,
    parse_kiln_actions,
    scrub_text,
    utc_now,
)

PROMPT_KEYS = {
    ("planner", "strong"): "NEMOTRON_PLANNER_PROMPT",
    ("planner", "fast"): "DEEPSEEK_PLANNER_PROMPT",
    ("builder", "strong"): "NEMOTRON_BUILDER_PROMPT",
    ("builder", "fast"): "DEEPSEEK_BUILDER_PROMPT",
    ("debugger", "strong"): "NEMOTRON_DEBUGGER_PROMPT",
    ("debugger", "fast"): "DEEPSEEK_DEBUGGER_PROMPT",
}

TASK_BANK = [
    {
        "id": "task-next-dashboard",
        "task_kind": "planner",
        "brief": "Build a responsive analytics dashboard in Next.js App Router with a summary row, a sortable table, and a dark mode toggle. Use Tailwind and no chart dependency.",
        "repo_map": "app/\n  layout.tsx\n  page.tsx\ncomponents/\nlib/",
    },
    {
        "id": "task-react-form",
        "task_kind": "builder",
        "brief": "Create components/SignupForm.tsx with accessible labels, inline validation, and a submit handler prop. TypeScript + Tailwind.",
        "blueprint": {
            "goal": "Create an accessible signup form component.",
            "acceptance": ["Form renders four labelled fields", "Submit calls onSubmit", "Invalid email shows an inline error"],
            "files": [{"path": "components/SignupForm.tsx", "action": "create", "why": "new UI"}],
            "contracts": [],
            "dependencies": {"add": [], "remove": []},
        },
        "existing_files": {"package.json": '{"name":"app","dependencies":{"react":"^19.0.0"}}'},
    },
    {
        "id": "task-debug-import",
        "task_kind": "debugger",
        "brief": "The build fails because a client component imports a server-only module.",
        "diagnostics": [
            {
                "stage": "build",
                "file": "components/Chart.tsx",
                "line": 3,
                "column": 1,
                "code": "NEXT_CLIENT_SERVER_IMPORT",
                "message": "You're importing a component that needs next/headers. That only works in a Server Component.",
            }
        ],
        "existing_files": {
            "components/Chart.tsx": 'import { cookies } from "next/headers";\n\nexport function Chart() {\n  return <div />;\n}\n'
        },
        "blueprint": {
            "goal": "Remove the server-only import from the client chart.",
            "acceptance": ["Build passes", "Chart still renders"],
            "files": [{"path": "components/Chart.tsx", "action": "modify", "why": "remove invalid import"}],
            "contracts": [],
            "dependencies": {"add": [], "remove": []},
        },
    },
]


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def load_tasks(path: Path | None, kind: str | None) -> list[dict[str, Any]]:
    tasks: list[dict[str, Any]] = []
    if path:
        with path.open("r", encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                value = json.loads(line)
                if isinstance(value, dict):
                    tasks.append(value)
    else:
        tasks = [dict(item) for item in TASK_BANK]
    if kind:
        tasks = [task for task in tasks if task.get("task_kind") == kind]
    return tasks


def file_block(files: dict[str, Any] | None) -> str:
    if not files:
        return ""
    blocks = []
    for path, content in sorted(files.items()):
        blocks.append(f'<file path="{scrub_text(str(path))}">\n{scrub_text(str(content))}\n</file>')
    return "\n\n".join(blocks)


def planner_user(task: dict[str, Any]) -> str:
    return (
        f"BRIEF:\n{scrub_text(str(task.get('brief', '')))}\n\n"
        f"REPOSITORY MAP:\n{scrub_text(str(task.get('repo_map', '')))}\n\n"
        f"EXISTING FILES:\n{file_block(task.get('existing_files')) or '(none)'}\n\n"
        "Return only the <kiln_blueprint> block."
    )


def builder_user(task: dict[str, Any]) -> str:
    blueprint = task.get("blueprint")
    blueprint_text = (
        json.dumps(blueprint, indent=2) if isinstance(blueprint, dict) else str(blueprint or "(no blueprint)")
    )
    return (
        f"BRIEF:\n{scrub_text(str(task.get('brief', '')))}\n\n"
        f"BLUEPRINT:\n{scrub_text(blueprint_text)}\n\n"
        f"EXISTING FILES:\n{file_block(task.get('existing_files')) or '(none)'}\n\n"
        "Emit the smallest complete Kiln action stream. No prose outside action tags."
    )


def debugger_user(task: dict[str, Any]) -> str:
    diagnostics = task.get("diagnostics") or []
    lines = []
    for item in diagnostics:
        try:
            diagnostic = Diagnostic.model_validate(item)
        except Exception:
            continue
        lines.append(
            f"[{diagnostic.stage}] {diagnostic.file}:{diagnostic.line}:{diagnostic.column} "
            f"{diagnostic.code}: {diagnostic.message}"
        )
    return (
        f"BRIEF:\n{scrub_text(str(task.get('brief', '')))}\n\n"
        f"DIAGNOSTICS:\n" + ("\n".join(lines) or "(none)") + "\n\n"
        f"EXISTING FILES:\n{file_block(task.get('existing_files')) or '(none)'}\n\n"
        "Return only the minimal repair action stream."
    )


def compose(task: dict[str, Any]) -> tuple[str, str, str]:
    kind = str(task.get("task_kind") or "planner").lower()
    if kind == "builder":
        return kind, builder_user(task), str(task.get("brief", ""))
    if kind == "debugger":
        return kind, debugger_user(task), str(task.get("brief", ""))
    return "planner", planner_user(task), str(task.get("brief", ""))


async def call_teacher(
    client: httpx.AsyncClient,
    *,
    url: str,
    api_key: str,
    model: str,
    system: str,
    user: str,
    temperature: float,
    max_tokens: int,
    retries: int,
) -> tuple[str, dict[str, Any]]:
    delay = 1.0
    last_error = ""
    for attempt in range(retries + 1):
        try:
            response = await client.post(
                url,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json={
                    "model": model,
                    "messages": [
                        {"role": "system", "content": system},
                        {"role": "user", "content": user},
                    ],
                    "temperature": temperature,
                    "max_tokens": max_tokens,
                    "stream": False,
                },
            )
            if response.status_code in {408, 409, 429} or response.status_code >= 500:
                last_error = f"HTTP {response.status_code}: {response.text[:500]}"
                await asyncio.sleep(delay + random.random() * 0.5)
                delay = min(delay * 2, 30)
                continue
            response.raise_for_status()
            payload = response.json()
            content = payload["choices"][0]["message"]["content"]
            if not isinstance(content, str) or not content.strip():
                last_error = "empty completion"
                continue
            return content, {"usage": payload.get("usage"), "id": payload.get("id")}
        except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError) as error:
            last_error = f"{type(error).__name__}: {error}"
            await asyncio.sleep(delay + random.random() * 0.5)
            delay = min(delay * 2, 30)
    raise RuntimeError(last_error or "teacher request failed")


def validate_completion(kind: str, completion: str):
    if kind == "planner":
        blueprint = parse_blueprint(completion)
        return [], blueprint
    actions = parse_kiln_actions(completion)
    if not actions:
        raise ValueError("no Kiln action tags")
    return actions, None


async def generate_task(
    task: dict[str, Any],
    *,
    client: httpx.AsyncClient,
    url: str,
    api_key: str,
    model: str,
    prompts: dict[str, str],
    tier: str,
    temperature: float,
    max_tokens: int,
    retries: int,
    semaphore: asyncio.Semaphore,
    scrub: bool,
) -> tuple[SFTRecord | None, dict[str, Any]]:
    kind, user, brief = compose(task)
    system = prompts[PROMPT_KEYS[(kind, tier)]]
    if scrub:
        system, user = scrub_text(system), scrub_text(user)
    task_id = str(task.get("id") or hashlib.sha256(user.encode()).hexdigest()[:12])
    attempts = 0
    last_error = ""
    for attempt in range(retries + 1):
        attempts += 1
        try:
            async with semaphore:
                completion, extra = await call_teacher(
                    client,
                    url=url,
                    api_key=api_key,
                    model=model,
                    system=system,
                    user=user,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    retries=1,
                )
            actions, blueprint = validate_completion(kind, completion)
            metadata = {
                "synthetic": True,
                "teacher_model": model,
                "teacher_tier": tier,
                "task_id": task_id,
                "brief": brief[:2_000],
                "generated_at": now(),
                "attempt": attempt + 1,
                "usage": extra.get("usage"),
                "provider_response_id": extra.get("id"),
            }
            record = SFTRecord(
                id=f"teacher:{kind}:{task_id}:{hashlib.sha256((user + completion).encode()).hexdigest()[:10]}",
                source="teacher",
                task=kind,
                messages=[
                    ChatMessage(role="system", content=system),
                    ChatMessage(role="user", content=user),
                    ChatMessage(role="assistant", content=completion, actions=actions),
                ],
                actions=actions,
                blueprint=blueprint,
                metadata=metadata,
            )
            return record, {"task_id": task_id, "kind": kind, "ok": True, "attempts": attempts}
        except Exception as error:
            last_error = f"{type(error).__name__}: {error}"
            await asyncio.sleep(min(2**attempt, 8))
    return None, {"task_id": task_id, "kind": kind, "ok": False, "attempts": attempts, "error": last_error}


async def run(args: argparse.Namespace) -> int:
    prompts = load_kiln_prompts(ROOT)
    tasks = load_tasks(args.tasks, args.kind)
    if args.limit:
        tasks = tasks[: args.limit]
    if not tasks:
        raise SystemExit("no teacher tasks selected")
    api_key = os.environ.get(args.api_key_env, "")
    if not api_key:
        raise SystemExit(f"set {args.api_key_env} (never put the key in a config file)")
    url = args.base_url.rstrip("/") + "/chat/completions"
    semaphore = asyncio.Semaphore(args.concurrency)
    timeout = httpx.Timeout(args.timeout, connect=20.0)
    limits = httpx.Limits(max_connections=args.concurrency * 2)
    records: list[SFTRecord] = []
    reports: list[dict[str, Any]] = []
    async with httpx.AsyncClient(timeout=timeout, limits=limits) as client:
        pending = [
            generate_task(
                task,
                client=client,
                url=url,
                api_key=api_key,
                model=args.model,
                prompts=prompts,
                tier=args.tier,
                temperature=args.temperature,
                max_tokens=args.max_tokens,
                retries=args.retries,
                semaphore=semaphore,
                scrub=args.scrub,
            )
            for task in tasks
        ]
        for record, report in await asyncio.gather(*pending):
            reports.append(report)
            if record is not None:
                records.append(record)
            print(
                f"{report.get('task_id')}: {'ok' if report.get('ok') else 'dropped'} "
                f"({report.get('kind')}, {report.get('attempts')} attempt(s))",
                file=sys.stderr,
            )

    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf-8", newline="\n") as handle:
        for record in records:
            handle.write(json.dumps(record.model_dump(mode="json"), ensure_ascii=False, sort_keys=True) + "\n")
    manifest = {
        "created_at": utc_now(),
        "teacher": {"model": args.model, "base_url": args.base_url, "tier": args.tier},
        "tasks": len(tasks),
        "generated": len(records),
        "dropped": len(tasks) - len(records),
        "reports": reports,
        "output": str(args.out),
    }
    args.manifest.parent.mkdir(parents=True, exist_ok=True)
    args.manifest.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps({"generated": len(records), "dropped": len(tasks) - len(records)}, indent=2))
    return 0 if records else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tasks", type=Path, help="JSONL seed tasks; defaults to the built-in web task bank")
    parser.add_argument("--kind", choices=["planner", "builder", "debugger"], default=None)
    parser.add_argument("--out", type=Path, default=Path("data/teacher/sft.jsonl"))
    parser.add_argument("--manifest", type=Path, default=Path("data/teacher/manifest.json"))
    parser.add_argument("--base-url", default=os.environ.get("KILN_TEACHER_BASE_URL", "https://api.openai.com/v1"))
    parser.add_argument("--model", default=os.environ.get("KILN_TEACHER_MODEL", "gpt-5.2"))
    parser.add_argument("--api-key-env", default="KILN_TEACHER_API_KEY")
    parser.add_argument("--tier", choices=["strong", "fast"], default="strong")
    parser.add_argument("--temperature", type=float, default=0.2)
    parser.add_argument("--max-tokens", type=int, default=8_192)
    parser.add_argument("--retries", type=int, default=2)
    parser.add_argument("--timeout", type=float, default=180.0)
    parser.add_argument("--concurrency", type=int, default=4)
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--no-scrub", action="store_true", help="keep secrets/emails in the generated JSONL")
    args = parser.parse_args()
    args.scrub = not args.no_scrub
    return asyncio.run(run(args))


if __name__ == "__main__":
    raise SystemExit(main())
