"""Train Kiln's first-party byte-pair tokenizer from local JSONL text."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from training.kacf.bpe_tokenizer import BytePairTokenizer


def load_text(path: Path) -> list[str]:
    rows: list[str] = []
    with path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError as error:
                raise ValueError(f"invalid JSON on line {line_number}: {error}") from error
            text = record.get("text") if isinstance(record, dict) else None
            if not isinstance(text, str) or not text.strip():
                raise ValueError(f"line {line_number} must contain non-empty text")
            rows.append(text)
    if not rows:
        raise ValueError("training file contains no text records")
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True, help="local JSONL file with text fields")
    parser.add_argument("--output", type=Path, default=Path("artifacts/kiln-bpe-tokenizer.json"))
    parser.add_argument("--vocab-size", type=int, default=2048)
    parser.add_argument("--min-frequency", type=int, default=2)
    args = parser.parse_args()
    if args.vocab_size < 259 or args.min_frequency < 2:
        parser.error("--vocab-size must be >= 259 and --min-frequency >= 2")

    tokenizer = BytePairTokenizer.train(
        load_text(args.data),
        vocab_size=args.vocab_size,
        min_frequency=args.min_frequency,
    )
    tokenizer.save(args.output)
    sample = "Kiln — يلا 🔥\nconst answer = 42;"
    encoded = tokenizer.encode(sample)
    print(json.dumps({
        "saved": str(args.output),
        **tokenizer.manifest(),
        "sample_utf8_bytes": len(sample.encode("utf-8")),
        "sample_tokens": len(encoded),
        "sample_round_trip": tokenizer.decode(encoded) == sample,
    }, sort_keys=True))


if __name__ == "__main__":
    main()
