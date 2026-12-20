from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from training.adapt.checkpoints import (  # noqa: E402
    approve_checkpoint,
    empty_registry,
    register_checkpoint,
    rollback,
)
from training.adapt.export_gguf import load_export_plan  # noqa: E402
from training.adapt.gates import gate_records  # noqa: E402
from training.adapt.merge_adapter import load_merge_plan  # noqa: E402
from training.adapt.prepare_dpo import prepare_dpo  # noqa: E402
from training.adapt.prepare_sft import prepare_sft  # noqa: E402
from training.adapt.train_sft import load_plan  # noqa: E402


def record(**updates):
    value = {
        "id": "r1",
        "domain": "conversation",
        "source_id": "unit-test",
        "licence": "Apache-2.0",
        "provenance": "human_authored",
        "split": "train",
        "messages": [
            {"role": "user", "content": "Say hello to a new user."},
            {"role": "assistant", "content": "Hello! What are you working on today?"},
        ],
    }
    value.update(updates)
    return value


class GateTests(unittest.TestCase):
    def test_accepts_clean_human_record(self):
        result = gate_records([record()])
        self.assertEqual(result["accepted"], 1)
        self.assertEqual(result["rejected"], 0)

    def test_rejects_unknown_licence_and_unreviewed_teacher(self):
        bad = record(id="r2", licence="Llama-3.1-Community", messages=[{"role": "user", "content": "x"}, {"role": "assistant", "content": "y"}])
        teacher = record(id="r3", domain="reasoning", provenance="reviewed_teacher", human_reviewed=False, messages=[{"role": "user", "content": "p"}, {"role": "assistant", "content": "q"}])
        result = gate_records([bad, teacher])
        self.assertEqual(result["accepted"], 0)
        reasons = {r["id"]: r["reasons"] for r in result["rejected_records"]}
        self.assertTrue(any(reason.startswith("licence_not_allowed") for reason in reasons["r2"]))
        self.assertIn("teacher_data_needs_human_review", reasons["r3"])

    def test_rejects_user_data_without_consent(self):
        result = gate_records([record(id="u1", provenance="user_opt_in", consent=False)])
        self.assertEqual(result["accepted"], 0)
        self.assertIn("user_data_needs_explicit_consent", result["rejected_records"][0]["reasons"])

    def test_rejects_duplicates_and_secrets(self):
        dup = record(id="d1")
        near = record(id="d2", messages=[{"role": "user", "content": "Say hello to a new user."}, {"role": "assistant", "content": "Hello! What are you working on today?"}])
        secret = record(id="s1", messages=[{"role": "user", "content": "my key sk-abcdefghijklmnopqrstuvwxyz123456"}, {"role": "assistant", "content": "ok"}])
        result = gate_records([dup, near, secret])
        reasons = {r["id"]: r["reasons"] for r in result["rejected_records"]}
        self.assertIn("duplicate_exact", reasons["d2"])
        self.assertIn("contains_secret", reasons["s1"])

    def test_rejects_eval_contamination(self):
        contaminated = record(id="c1", messages=[{"role": "user", "content": "What is 17 * 24? Explain the multiplication steps."}, {"role": "assistant", "content": "408"}])
        result = gate_records([contaminated], eval_prompts=["What is 17 * 24?"])
        self.assertEqual(result["accepted"], 1)  # 5-gram of the 4-word prompt does not trigger
        result = gate_records([contaminated], eval_prompts=["What is 17 * 24? Explain the multiplication"])
        self.assertEqual(result["accepted"], 0)
        self.assertIn("contaminated_with_eval_suite", result["rejected_records"][0]["reasons"])


class SftDpoTests(unittest.TestCase):
    def test_sft_marks_assistant_only_loss(self):
        result = prepare_sft([record()])
        self.assertEqual(result["accepted"], 1)
        self.assertEqual(result["records"][0]["train_on"], ["assistant"])

    def test_sft_rejects_last_turn_not_assistant(self):
        bad = record(id="b1", messages=[{"role": "assistant", "content": "hi"}, {"role": "user", "content": "bye"}])
        result = prepare_sft([bad])
        self.assertEqual(result["accepted"], 0)

    def test_dpo_requires_human_or_verified_test(self):
        base = {
            "id": "p1",
            "domain": "programming",
            "source_id": "unit",
            "licence": "Apache-2.0",
            "provenance": "human_authored",
            "prompt": "Return a fixed function",
            "chosen": "function f(){ return 1; }",
            "rejected": "function f(){ return 2; }",
        }
        auto = {**base, "id": "p2", "verification": {"type": "model_score", "verified": True, "evidence": "score 0.9"}}
        human = {**base, "verification": {"type": "human_preference", "verified": True, "evidence": "review-2026-12-20"}}
        verified = {
            **base,
            "id": "p3",
            "verification": {
                "type": "verified_test",
                "verified": True,
                "evidence": "vitest run",
                "outcome": {
                    "task": "fix add",
                    "repository_context": "node repo",
                    "patch": "diff",
                    "test_results": {"passed": True, "command": "npm test"},
                },
            },
        }
        result = prepare_dpo([auto, human, verified])
        self.assertEqual(result["accepted"], 2)
        self.assertEqual(result["rejected_records"][0]["id"], "p2")


class ConfigAndCheckpointTests(unittest.TestCase):
    def test_training_config_matches_pinned_manifest(self):
        manifest = json.loads((ROOT / "model" / "manifest.json").read_text(encoding="utf-8"))
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / "sft.jsonl"
            data.write_text("{}\n", encoding="utf-8")
            plan = load_plan(ROOT / "training/adapt/configs/qwen3-14b-lora.json", data, Path(tmp) / "out")
        self.assertEqual(plan["base"], manifest["base"]["id"])
        self.assertEqual(plan["revision"], manifest["base"]["revision"])
        self.assertTrue(plan["assistant_only_loss"])
        self.assertEqual(plan["safe_loading"], {"use_safetensors": True, "trust_remote_code": False})

    def test_checkpoint_approval_and_rollback(self):
        registry = empty_registry()
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "ckpt"
            folder.mkdir()
            (folder / "adapter_config.json").write_text("{}", encoding="utf-8")
            register_checkpoint(registry, "sft-1", folder, base_revision="a" * 40, stage="sft")
            with self.assertRaises(ValueError):
                approve_checkpoint(registry, "sft-1", {"status": "not_run"})
            with self.assertRaises(ValueError):
                approve_checkpoint(registry, "sft-1", {"status": "measured", "gate_passed": True, "overall": 0.5, "baseline_overall": 0.8})
            approve_checkpoint(registry, "sft-1", {"status": "measured", "gate_passed": True, "overall": 0.82, "baseline_overall": 0.8, "suite_sha256": "x"})
            self.assertEqual(registry["active"], "sft-1")
            register_checkpoint(registry, "sft-2", folder, base_revision="a" * 40, stage="sft")
            registry["checkpoints"][-1]["previous_active"] = "sft-1"
            registry["active"] = "sft-2"
            self.assertEqual(rollback(registry), "sft-1")

    def test_merge_and_export_plans_are_dry_run_safe(self):
        config = ROOT / "training/adapt/configs/qwen3-14b-lora.json"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            adapter = root / "adapter"
            adapter.mkdir()
            (adapter / "adapter_config.json").write_text("{}", encoding="utf-8")
            merge_plan = load_merge_plan(config, adapter, root / "merged")
            self.assertEqual(merge_plan["schema"], "kiln.adapt.merge-plan.v1")
            self.assertTrue(merge_plan["ready"])
            self.assertEqual(merge_plan["method"], "peft_merge_and_unload")
            self.assertTrue(merge_plan["safeSerialization"])
            self.assertFalse(merge_plan["trustRemoteCode"])

            merged = root / "merged"
            merged.mkdir(exist_ok=True)
            (merged / "config.json").write_text("{}", encoding="utf-8")
            (merged / "model.safetensors").write_bytes(b"stub")
            export_plan = load_export_plan(config, merged, root / "gguf", ["Q4_K_M", "Q5_K_M", "Q6_K"])
            self.assertTrue(export_plan["mergedPresent"])
            self.assertEqual(
                [q["quantization"] for q in export_plan["quants"]],
                ["Q4_K_M", "Q5_K_M", "Q6_K"],
            )
            self.assertEqual(export_plan["quants"][0]["file"], "kiln-v0.0.2-Q4_K_M.gguf")
            self.assertIn("convert_hf_to_gguf.py", " ".join(export_plan["commands"]["convert"]))
            self.assertEqual(export_plan["commands"]["quantize"][0][3], "Q4_K_M")

            self.assertFalse(load_merge_plan(config, root / "absent", root / "merged2")["ready"])
            self.assertFalse(load_export_plan(config, root / "absent", root / "gguf2")["mergedPresent"])
            with self.assertRaises(SystemExit):
                load_export_plan(config, merged, root / "gguf", ["Q2_NOT_REAL"])
            bad = json.loads(config.read_text(encoding="utf-8"))
            bad["base"]["revision"] = "0" * 40
            bad_path = root / "bad.json"
            bad_path.write_text(json.dumps(bad), encoding="utf-8")
            with self.assertRaises(SystemExit):
                load_merge_plan(bad_path, adapter, root / "merged3")


if __name__ == "__main__":
    unittest.main()
