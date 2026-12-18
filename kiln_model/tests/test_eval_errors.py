import tempfile
import unittest
from pathlib import Path

import torch

from kiln_model.eval import load_eval_set, run_eval
from kiln_model.infer import generate_text
from kiln_model.tokenizer import KilnTokenizer
from kiln_model.train import load_checkpoint

ROOT = Path(__file__).resolve().parents[2]
CKPT = ROOT / "kiln_model" / "artifacts" / "checkpoint.pt"
TOK = ROOT / "kiln_model" / "artifacts" / "tokenizer.json"
EVAL_SET = ROOT / "kiln_model" / "eval_set.json"


class EvalSetTests(unittest.TestCase):
    def test_eval_set_format(self):
        items = load_eval_set(EVAL_SET)
        self.assertEqual(len(items), 60)
        self.assertIn("prompt", items[0])
        self.assertIn("answer", items[0])

    def test_eval_set_rejects_bad_format(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "bad.json"
            p.write_text('{"format":"other","items":[]}', encoding="utf-8")
            with self.assertRaises(ValueError):
                load_eval_set(p)

    @unittest.skipUnless(CKPT.exists() and TOK.exists(),
                         "trained artifacts not present")
    def test_real_checkpoint_passes_eval_bar(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "report.json"
            report = run_eval(CKPT, TOK, EVAL_SET, out_path=out)
            self.assertTrue(out.exists())
            self.assertEqual(report["format"], "kiln-eval-report-v1")
            self.assertTrue(report["passed"], report["checks"])
            self.assertLessEqual(report["adaptive_on"]["loss"], 3.0)
            self.assertGreaterEqual(report["adaptive_on"]["token_accuracy"], 0.30)
            self.assertLessEqual(
                report["adaptive_on"]["loss"],
                report["adaptive_off"]["loss"] + 0.10,
            )
            # eval set is reproducible: same numbers on a second run
            again = run_eval(CKPT, TOK, EVAL_SET)
            self.assertEqual(again["adaptive_on"], report["adaptive_on"])

    def test_eval_missing_checkpoint_is_clear_error(self):
        with self.assertRaises(FileNotFoundError):
            run_eval("kiln_model/artifacts/does-not-exist.pt", TOK, EVAL_SET)


class InputErrorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not (CKPT.exists() and TOK.exists()):
            raise unittest.SkipTest("trained artifacts not present")
        cls.model, cls.cfg, _ = load_checkpoint(CKPT)
        cls.tok = KilnTokenizer.load(TOK)

    def test_empty_prompt_rejected(self):
        with self.assertRaises(ValueError):
            generate_text(self.model, self.tok, "", max_new_tokens=4)
        with self.assertRaises(ValueError):
            generate_text(self.model, self.tok, "   ", max_new_tokens=4)

    def test_bad_generation_args_rejected(self):
        with self.assertRaises(ValueError):
            generate_text(self.model, self.tok, "hello", max_new_tokens=0)
        with self.assertRaises(ValueError):
            generate_text(self.model, self.tok, "hello", max_new_tokens=-1)
        with self.assertRaises(ValueError):
            generate_text(self.model, self.tok, "hello", temperature=0)
        with self.assertRaises(ValueError):
            generate_text(self.model, self.tok, "hello", top_k=-1)

    def test_prompt_too_long_rejected(self):
        text = "word " * (self.cfg.max_seq_len + 5)
        with self.assertRaises(ValueError):
            generate_text(self.model, self.tok, text, max_new_tokens=4)

    def test_bad_checkpoint_format_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "bad.pt"
            torch.save({"format": "not-kiln", "model": {}}, p)
            with self.assertRaises(ValueError):
                load_checkpoint(p)

    def test_missing_checkpoint_raises(self):
        with self.assertRaises(FileNotFoundError):
            load_checkpoint("kiln_model/artifacts/missing.pt")

    def test_oversized_checkpoint_config_rejected(self):
        from kiln_model.model import KilnConfig
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "huge.pt"
            cfg = KilnConfig(vocab_size=64, dim=10**9, n_layers=2, n_heads=4,
                             ffn_dim=64, max_seq_len=8)
            torch.save({"format": "kiln-checkpoint-v1", "config": cfg.to_dict(),
                        "model": {}, "step": 0}, p)
            with self.assertRaises(ValueError):
                load_checkpoint(p)


if __name__ == "__main__":
    unittest.main()
