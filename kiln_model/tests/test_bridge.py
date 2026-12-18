"""Tests for the Node runtime bridge (kiln_model.bridge)."""
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

from kiln_model import bridge

ROOT = Path(__file__).resolve().parents[2]
CHECKPOINT = ROOT / "kiln_model" / "artifacts" / "checkpoint.pt"
TOKENIZER = ROOT / "kiln_model" / "artifacts" / "tokenizer.json"


class BridgeTests(unittest.TestCase):
    def test_clean_completion_strips_prompt_and_special_tokens(self):
        text = bridge.clean_completion(
            "hello<|endoftext|><|user|>\nworld <|pad|>", "hello"
        )
        self.assertEqual(text, "world")
        text = bridge.clean_completion("prompt only <|assistant|> ", "prompt only")
        self.assertEqual(text, "")

    def test_empty_and_bad_requests_are_structured(self):
        payload, code = bridge.run_request({"prompt": "   "})
        self.assertEqual((payload["ok"], payload["reason"], code), (False, "empty_prompt", 3))
        payload, code = bridge.run_request({"prompt": "hi", "max_new_tokens": 0})
        self.assertEqual((payload["ok"], payload["reason"], code), (False, "bad_request", 3))
        payload, code = bridge.run_request({"prompt": "hi", "max_new_tokens": 1000})
        self.assertEqual((payload["ok"], payload["reason"], code), (False, "bad_request", 3))
        payload, code = bridge.run_request("not-an-object")
        self.assertEqual((payload["ok"], payload["reason"], code), (False, "bad_request", 3))

    def test_missing_checkpoint_and_tokenizer_are_reported(self):
        payload, code = bridge.run_request(
            {"prompt": "hi"},
            env={"KILN_MODEL_CHECKPOINT": str(ROOT / "kiln_model/artifacts/missing.pt")},
        )
        self.assertEqual((payload["ok"], payload["reason"], code), (False, "checkpoint_missing", 3))
        payload, code = bridge.run_request(
            {"prompt": "hi"},
            env={
                "KILN_MODEL_CHECKPOINT": str(CHECKPOINT),
                "KILN_MODEL_TOKENIZER": str(ROOT / "missing-tokenizer.json"),
            },
        )
        self.assertEqual((payload["ok"], payload["reason"], code), (False, "tokenizer_missing", 3))

    def test_real_local_generation_returns_text_and_stats(self):
        payload, code = bridge.run_request(
            {
                "prompt": "Explain how a heat pump heats a house, in plain English.",
                "max_new_tokens": 24,
                "temperature": 0.4,
                "top_k": 40,
                "seed": 7,
            },
            env={},
        )
        self.assertEqual(code, 0)
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["text"].strip())
        self.assertNotIn("<|", payload["text"])
        self.assertEqual(payload["model"], "kiln-local")
        self.assertEqual(payload["parameters"], 862180)
        self.assertEqual(payload["step"], 1500)
        self.assertGreater(payload["stats"]["tokens"], 0)
        self.assertGreater(payload["stats"]["depth_fraction"], 0)

    def test_cli_protocol_round_trips_json_over_stdio(self):
        env = dict(os.environ)
        env["KILN_MODEL_CHECKPOINT"] = str(ROOT / "kiln_model/artifacts/missing.pt")
        proc = subprocess.run(
            [sys.executable, "-X", "utf8", "-m", "kiln_model.bridge"],
            input=json.dumps({"prompt": "hi"}),
            text=True,
            capture_output=True,
            cwd=str(ROOT),
            env=env,
            timeout=30,
        )
        self.assertEqual(proc.returncode, 3)
        payload = json.loads(proc.stdout.strip().splitlines()[-1])
        self.assertEqual(payload["reason"], "checkpoint_missing")

        proc = subprocess.run(
            [sys.executable, "-X", "utf8", "-m", "kiln_model.bridge"],
            input="not-json",
            text=True,
            capture_output=True,
            cwd=str(ROOT),
            env=env,
            timeout=30,
        )
        self.assertEqual(proc.returncode, 3)
        payload = json.loads(proc.stdout.strip().splitlines()[-1])
        self.assertEqual(payload["reason"], "bad_request")


if __name__ == "__main__":
    unittest.main()
