from __future__ import annotations

import json
import shutil
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from training.kaggle.kiln_kaggle_common import (  # noqa: E402
    IM_END,
    adapter_files_ok,
    build_dpo_rows,
    build_sft_dataset,
    chatml_prompt,
    encode_sft_example,
    find_data_root,
    find_latest_checkpoint,
    get_tier,
    load_jsonl,
    load_tiers,
)
import training.kaggle.merge_and_export_local as export_mod  # noqa: E402
from training.kaggle.merge_and_export_local import build_plan  # noqa: E402
from training.kaggle.prepare_kaggle_data import build_dataset  # noqa: E402


class FakeTokenizer:
    def encode(self, text: str, add_special_tokens: bool = False) -> list[int]:
        assert add_special_tokens is False
        return [ord(char) for char in text]


def decode(ids: list[int]) -> str:
    return "".join(chr(i) for i in ids)


class DataFormattingTests(unittest.TestCase):
    def test_encode_sft_trains_only_on_assistant_and_closing_token(self):
        messages = [
            {"role": "user", "content": "hi"},
            {"role": "assistant", "content": "ok"},
        ]
        encoded = encode_sft_example(messages, FakeTokenizer(), max_length=512)
        self.assertIsNotNone(encoded)
        text = decode(encoded["input_ids"])
        self.assertIn("<|im_start|>user\nhi<|im_end|>\n", text)
        self.assertIn("<|im_start|>assistant\nok<|im_end|>\n", text)
        kept = decode([value for value in encoded["labels"] if value != -100])
        self.assertEqual(kept, f"ok{IM_END}\n")
        self.assertEqual(len(encoded["labels"]), len(encoded["input_ids"]))

    def test_encode_returns_none_when_truncation_removes_all_assistant_tokens(self):
        messages = [
            {"role": "user", "content": "a long question"},
            {"role": "assistant", "content": "an answer"},
        ]
        self.assertIsNone(encode_sft_example(messages, FakeTokenizer(), max_length=10))

    def test_build_sft_dataset_keeps_split_metadata(self):
        records = [
            {"id": "t1", "messages": [{"role": "user", "content": "u"}, {"role": "assistant", "content": "a"}], "metadata": {"split": "train"}},
            {"id": "v1", "messages": [{"role": "user", "content": "u2"}, {"role": "assistant", "content": "b"}], "metadata": {"split": "val"}},
        ]
        examples, skipped = build_sft_dataset(records, FakeTokenizer(), 512)
        self.assertEqual(skipped, [])
        self.assertEqual([e["split"] for e in examples], ["train", "val"])

    def test_dpo_rows_use_chatml_prompt_and_closing_token(self):
        rows = build_dpo_rows([{"id": "p1", "prompt": "q", "chosen": "good", "rejected": "bad"}])
        self.assertEqual(rows[0]["prompt"], chatml_prompt("q"))
        self.assertTrue(rows[0]["prompt"].endswith("<|im_start|>assistant\n"))
        self.assertEqual(rows[0]["chosen"], f"good{IM_END}\n")
        self.assertEqual(rows[0]["rejected"], f"bad{IM_END}\n")


class TierAndDatasetTests(unittest.TestCase):
    def test_tiers_are_pinned_and_match_main_manifest(self):
        tiers = load_tiers()["tiers"]
        self.assertEqual(set(tiers), {"main-14b", "small-1.7b", "minimal-0.6b"})
        manifest = json.loads((ROOT / "model" / "manifest.json").read_text(encoding="utf-8"))
        main = get_tier("main-14b")
        self.assertEqual(main["base"]["id"], manifest["base"]["id"])
        self.assertEqual(main["base"]["revision"], manifest["base"]["revision"])
        self.assertTrue(main["base"]["manifestPinned"])
        for key in ("main-14b", "small-1.7b", "minimal-0.6b"):
            tier = get_tier(key)
            self.assertEqual(tier["base"]["license"], "Apache-2.0")
            self.assertRegex(tier["base"]["revision"], r"^[0-9a-f]{40}$")
            for stage in ("sft", "dpo"):
                cfg = tier[stage]
                self.assertLessEqual(cfg["maxSeqLength"], 512)
                self.assertGreaterEqual(cfg["perDeviceBatchSize"], 2)
                self.assertLessEqual(cfg["perDeviceBatchSize"], 4)
                self.assertEqual(cfg["perDeviceBatchSize"] * cfg["gradientAccumulationSteps"], 16)
            self.assertLessEqual(tier["dpo"]["maxPromptLength"], 256)
        self.assertEqual(main["sft"]["maxSeqLength"], 512)
        self.assertEqual(main["dpo"]["maxSeqLength"], 512)
        with self.assertRaises(KeyError):
            get_tier("no-such-tier")

    def test_notebook_compiles_and_enforces_t4_memory_settings(self):
        notebook = json.loads((ROOT / "training/kaggle/kiln_sft_dpo.ipynb").read_text(encoding="utf-8"))
        code = ["".join(cell.get("source", [])) for cell in notebook["cells"] if cell["cell_type"] == "code"]
        for index, source in enumerate(code):
            lines = [line for line in source.splitlines() if not line.lstrip().startswith("%")]
            compile("\n".join(lines), f"kiln_sft_dpo_cell_{index}", "exec")
        joined = "\n".join(code)
        for required in (
            "load_in_4bit=True",
            'bnb_4bit_quant_type="nf4"',
            "bnb_4bit_use_double_quant=True",
            "bnb_4bit_compute_dtype=torch.float16",
            'optim="paged_adamw_8bit"',
            "fp16=True",
            "bf16=False",
            "gradient_checkpointing=True",
            'gradient_checkpointing_kwargs={"use_reentrant": False}',
            "enable_input_require_grads()",
            "MEMORY_LIMIT_GB = 13.0",
            "SFT_MAX_SEQ = 512",
            "DPO_MAX_SEQ = 512",
            "TARGET_EFFECTIVE_BATCH = 16",
            "before_model_load",
            "after_model_load",
            "after_first_step",
            "module.to(dtype=torch.float16)",
            "Memory probe",
            "OutOfMemoryError",
            "def on_log",
            'torch.autocast("cuda", dtype=torch.float16)',
            "Smoke generation failed",
            "smokeError",
        ):
            self.assertIn(required, joined)

    def test_identity_data_targets_measured_weaknesses(self):
        sft = load_jsonl(ROOT / "training/adapt/data/identity/kiln_identity_sft.jsonl")
        dpo = load_jsonl(ROOT / "training/adapt/data/identity/kiln_identity_dpo.jsonl")
        self.assertGreaterEqual(len(sft), 50)
        self.assertGreaterEqual(len(dpo), 28)
        new_sft = {r["id"]: r for r in sft if r["id"] in {f"id-sft-{i:03d}" for i in range(41, 51)}}
        new_dpo = {r["id"]: r for r in dpo if r["id"] in {f"id-dpo-{i:03d}" for i in range(21, 29)}}
        self.assertEqual(len(new_sft), 10)
        self.assertEqual(len(new_dpo), 8)
        # Builder honesty, repetition control, Arabic identity and language consistency.
        self.assertIn("have not run", json.dumps(new_sft["id-sft-041"], ensure_ascii=False).lower())
        self.assertIn("54.", new_sft["id-sft-043"]["messages"][-1]["content"])
        self.assertIn("كيلن", new_sft["id-sft-045"]["messages"][-1]["content"])
        self.assertIn("لا أستطيع", new_sft["id-sft-047"]["messages"][-1]["content"])
        self.assertIn("not run", new_dpo["id-dpo-021"]["chosen"].lower())
        self.assertIn("طبيب", new_dpo["id-dpo-025"]["rejected"])
        self.assertIn("لا أستطيع", new_dpo["id-dpo-027"]["chosen"])
        for record in [*new_sft.values(), *new_dpo.values()]:
            self.assertEqual(record["licence"], "Kiln-Owned-1.0")
            self.assertEqual(record["provenance"], "human_authored")

    def test_find_data_root_uses_contents_not_folder_name(self):
        with tempfile.TemporaryDirectory() as tmp:
            input_root = Path(tmp) / "input"
            dataset = input_root / "kiln-dataset" / "nested" / "kiln-v004-data"
            (dataset / "training/kaggle").mkdir(parents=True)
            (dataset / "model").mkdir(parents=True)
            (dataset / "training/kaggle/tiers.json").write_text("{}", encoding="utf-8")
            (dataset / "model/manifest.json").write_text("{}", encoding="utf-8")
            self.assertEqual(find_data_root(input_root=input_root, env_root=""), dataset)

            other = Path(tmp) / "env-data"
            self.assertFalse(other.exists())
            self.assertEqual(find_data_root(input_root=Path(tmp) / "no-input", env_root=str(dataset)), dataset)

            empty_input = Path(tmp) / "empty-input"
            (empty_input / "kiln-dataset").mkdir(parents=True)
            (empty_input / "kiln-dataset" / "notes.txt").write_text("x", encoding="utf-8")
            with self.assertRaises(FileNotFoundError) as caught:
                find_data_root(input_root=empty_input, env_root=str(other))
            message = str(caught.exception)
            self.assertIn("kiln-dataset/notes.txt", message)
            self.assertIn("KILN_DATA_ROOT", message)

    def test_prepare_kaggle_data_builds_text_only_dataset(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "ds"
            summary = build_dataset(ROOT, out, "tester")
            self.assertGreater(summary["files"], 20)
            metadata = json.loads((out / "dataset-metadata.json").read_text(encoding="utf-8"))
            self.assertEqual(metadata["id"], "tester/kiln-v004-data")
            self.assertTrue((out / "training/kaggle/kiln_sft_dpo.ipynb").is_file())
            self.assertTrue((out / "training/adapt/data/identity/kiln_identity_sft.jsonl").is_file())
            self.assertTrue((out / "model/manifest.json").is_file())
            self.assertTrue((out / "data-index.json").is_file())
            zip_path = out.with_suffix(".zip")
            self.assertTrue(zip_path.is_file())
            self.assertGreater(zip_path.stat().st_size, 1000)
            with zipfile.ZipFile(zip_path) as archive:
                names = set(archive.namelist())
                self.assertIn("training/kaggle/kiln_sft_dpo.ipynb", names)
                self.assertIn("training/kaggle/KAGGLE_SETUP.md", names)
                self.assertIn("dataset-metadata.json", names)
                self.assertIn("data-index.json", names)
                for name in names:
                    self.assertNotIn(Path(name).suffix.lower(), {".gguf", ".safetensors", ".bin", ".pt", ".pth", ".pkl"}, name)
            for path in out.rglob("*"):
                if path.is_file():
                    self.assertNotIn(path.suffix.lower(), {".gguf", ".safetensors", ".bin", ".pt", ".pth", ".pkl"}, str(path))


class ExportPlanTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.llama_dir = self.root / "llama"
        # Tests must not depend on tools installed in the user's ~/.kiln folder or PATH.
        self.enterContext(mock.patch.object(export_mod, "_llama_dirs", lambda llama_dir=None: [self.llama_dir]))
        self.enterContext(mock.patch.object(shutil, "which", return_value=None))

    def tearDown(self):
        self.tmp.cleanup()

    def fake_adapter(self) -> Path:
        adapter = self.root / "adapter"
        adapter.mkdir()
        (adapter / "adapter_config.json").write_text('{"r":16,"lora_alpha":32}', encoding="utf-8")
        (adapter / "adapter_model.safetensors").write_bytes(b"fake")
        return adapter

    def test_adapter_validation_refuses_pickle_files(self):
        adapter = self.root / "pickle"
        adapter.mkdir()
        (adapter / "adapter_model.bin").write_bytes(b"pickle")
        problems = adapter_files_ok(adapter)
        self.assertTrue(any("pickle" in p for p in problems))
        self.assertTrue(any("safetensors" in p for p in problems))
        self.assertEqual(adapter_files_ok(self.fake_adapter()), [])

    def test_main_plan_lists_blockers_without_adapter(self):
        plan = build_plan(
            "main-14b",
            adapter_dir=self.root / "missing-adapter",
            output_dir=self.root / "out-main",
            method="gguf-lora",
            gguf_dir=self.root / "base-gguf",
            llama_dir=str(self.root / "llama"),
            repo_root=ROOT,
        )
        self.assertEqual(plan["schema"], "kiln.kaggle-export-plan.v1")
        self.assertEqual(plan["tier"], "main-14b")
        self.assertEqual(plan["base"]["revision"], "0b0bd3732e2c374d483664439ea334928b65f304")
        self.assertFalse(plan["plan"]["adapterPresent"])
        self.assertFalse(plan["ready"])
        joined = "\n".join(plan["blockers"])
        self.assertIn("adapter", joined)
        self.assertIn("convert_lora_to_gguf.py", joined)
        self.assertIn("llama-export-lora", joined)
        self.assertIn("llama-quantize", joined)
        self.assertIn("base GGUF missing", joined)
        outputs = [q["output"] for q in plan["plan"]["quants"]]
        self.assertEqual(
            [Path(p).name for p in outputs],
            ["kiln-v0.0.4-Q4_K_M.gguf", "kiln-v0.0.4-Q5_K_M.gguf", "kiln-v0.0.4-Q6_K.gguf"],
        )
        commands = plan["plan"]["commands"]
        self.assertIn("exportLora", commands)
        self.assertIn("quantize", commands)
        self.assertEqual(len(commands["quantize"]), 3)
        self.assertIn("-merged-F16.gguf", commands["exportLora"][commands["exportLora"].index("-o") + 1])

    def test_main_plan_needs_only_one_present_base_gguf(self):
        adapter = self.fake_adapter()
        gguf_dir = self.root / "gguf"
        gguf_dir.mkdir()
        (gguf_dir / "Qwen3-14B-Base.Q4_K_M.gguf").write_bytes(b"base-q4")
        llama_dir = self.root / "llama"
        llama_dir.mkdir()
        for name in ("convert_lora_to_gguf.py", "llama-export-lora.exe", "llama-quantize.exe"):
            (llama_dir / name).write_bytes(b"x")
        plan = build_plan(
            "main-14b",
            adapter_dir=adapter,
            output_dir=self.root / "out-main",
            method="gguf-lora",
            gguf_dir=gguf_dir,
            llama_dir=str(llama_dir),
            repo_root=ROOT,
        )
        self.assertTrue(plan["ready"], plan["blockers"])
        self.assertEqual(plan["blockers"], [])
        quants = plan["plan"]["quants"]
        self.assertTrue(all(q["baseGguf"].endswith("Qwen3-14B-Base.Q4_K_M.gguf") for q in quants))
        export = plan["plan"]["commands"]["exportLora"]
        self.assertEqual(export[export.index("-m") + 1], str(gguf_dir / "Qwen3-14B-Base.Q4_K_M.gguf"))
        quantize = plan["plan"]["commands"]["quantize"]
        self.assertEqual([q[-1] for q in quantize], ["Q4_K_M", "Q5_K_M", "Q6_K"])
        for q in quantize:
            self.assertIn("--allow-requantize", q)
            self.assertTrue(any(part.endswith("kiln-v0.0.4-merged-F16.gguf") for part in q))

    def test_plan_refuses_output_inside_repository(self):
        with self.assertRaises(SystemExit):
            build_plan("main-14b", adapter_dir=self.root / "a", output_dir=ROOT / "kiln-out", method="gguf-lora")

    def test_small_tier_plan_uses_its_own_pinned_base(self):
        adapter = self.fake_adapter()
        plan = build_plan(
            "small-1.7b",
            adapter_dir=adapter,
            output_dir=self.root / "out-small",
            method="hf-merge",
            llama_dir=str(self.root / "llama"),
            repo_root=ROOT,
        )
        self.assertEqual(plan["base"]["id"], "Qwen/Qwen3-1.7B-Base")
        self.assertEqual(plan["base"]["revision"], "ea980cb0a6c2ae4b936e82123acc929f1cec04c1")
        self.assertFalse(plan["baseMatchesManifest"])
        self.assertEqual(plan["selectedMethod"], "hf-merge")
        self.assertTrue(plan["plan"]["adapterPresent"])
        self.assertIn("convert_hf_to_gguf.py", "\n".join(plan["blockers"]))
        self.assertEqual(
            [Path(q["output"]).name for q in plan["plan"]["quants"]],
            ["kiln-small-v0.0.4-Q4_K_M.gguf", "kiln-small-v0.0.4-Q5_K_M.gguf", "kiln-small-v0.0.4-Q6_K.gguf"],
        )
        minimal = build_plan("minimal-0.6b", adapter_dir=adapter, output_dir=self.root / "out-min", method="hf-merge", repo_root=ROOT)
        self.assertEqual(minimal["base"]["revision"], "da87bfb608c14b7cf20ba1ce41287e8de496c0cd")

    def test_find_latest_checkpoint_picks_highest_number(self):
        sft = self.root / "sft"
        for name in ("checkpoint-2", "checkpoint-10", "checkpoint-9", "not-a-checkpoint"):
            (sft / name).mkdir(parents=True)
        self.assertTrue(find_latest_checkpoint(sft).endswith("checkpoint-10"))
        self.assertIsNone(find_latest_checkpoint(self.root / "missing"))


if __name__ == "__main__":
    unittest.main()
