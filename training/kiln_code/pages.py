"""Page-building tasks for stage 3, graded by the desktop app's own checker.

Requests are composed from lists (what the page is for, who it's for, what it
must contain), so they are Kiln's own and endlessly varied. The checker is
desktop/builder.js checkPage(), called through Node, so training rewards
exactly what the app enforces: a complete document, mobile-ready, accessible,
and loading nothing from the internet.
"""

from __future__ import annotations

import json
import random
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CHECKER = ROOT / "desktop" / "scripts" / "check-pages.cjs"

KINDS = ["landing page", "one-page website", "portfolio page", "menu page", "pricing page", "event page",
         "sign-up page with a form", "contact page with a form", "product page", "about page", "FAQ page",
         "simple dashboard page", "booking page with a form", "blog home page"]
SUBJECTS = ["a bakery in Riyadh", "a dental clinic", "a freelance photographer", "a coffee roaster", "a coding bootcamp",
            "a yoga studio", "a used-car dealer", "a law firm", "a plant shop", "a mobile app for budgeting",
            "a football academy", "a wedding planner", "a math tutor", "a bike repair shop", "a perfume brand",
            "a co-working space", "an indie game", "a charity food drive", "a family restaurant", "a tech conference"]
EXTRAS = ["a dark colour theme", "a hero section with a call to action", "three feature cards", "a testimonials section",
          "opening hours", "a price table with three plans", "a newsletter sign-up", "a gallery made with CSS shapes",
          "a sticky header", "a mobile menu toggle in JavaScript", "an FAQ with expandable answers",
          "a contact form with name, email and message", "a countdown timer in JavaScript", "Arabic and English headings"]


def briefs(n: int, seed: int = 7) -> list[dict[str, str]]:
    rng = random.Random(seed)
    out, seen = [], set()
    while len(out) < n:
        kind, subject = rng.choice(KINDS), rng.choice(SUBJECTS)
        extras = rng.sample(EXTRAS, k=rng.choice([1, 2]))
        request = f"a {kind} for {subject}, with {' and '.join(extras)}"
        if request not in seen:
            seen.add(request)
            out.append({"id": f"page-{len(out)}", "request": request})
    return out


def _node() -> str:
    node = shutil.which("node")
    if not node:
        raise RuntimeError("node is required to check pages")
    return node


def prompts() -> dict[str, str]:
    """The app's own system prompts, so training matches what the app sends."""
    done = subprocess.run([_node(), str(CHECKER), "--system"], capture_output=True, text=True, check=True)
    return json.loads(done.stdout)


def check(htmls: list[str]) -> list[list[str]]:
    if not htmls:
        return []
    payload = "".join(json.dumps({"html": h}) + "\n" for h in htmls)
    done = subprocess.run([_node(), str(CHECKER)], input=payload, capture_output=True, text=True, check=True)
    return [json.loads(line)["issues"] for line in done.stdout.splitlines() if line.strip()]
