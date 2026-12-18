import json
import random
import tempfile
import unittest
from pathlib import Path

import torch

from kiln_model import eval as eval_mod
from kiln_model import infer as infer_mod
from kiln_model.model import KilnConfig, KilnModel
from kiln_model.tokenizer import KilnTokenizer
from kiln_model.train import prepare_data, train_model

ROOT = Path(__file__).resolve().parents[2]
CKPT = ROOT / "kiln_model" / "artifacts" / "checkpoint.pt"
TOK = ROOT / "kiln_model" / "artifacts" / "tokenizer.json"


class TokenizerRobustnessTests(unittest.TestCase):
    def test_random_unicode_round_trip(self):
        rng = random.Random(11)
        alphabet = "abcXYZ 0123 .,!?\n\t\u00e9\u65e5\u672c\U0001f600"
        tok = KilnTokenizer.train(
            ["The quick brown fox jumps over the lazy dog. " * 5],
            vocab_size=280, max_words=200,
        )
        for _ in range(40):
            text = "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 80)))
            self.assertEqual(tok.decode(tok.encode(text)), text)

    def test_long_text_round_trip(self):
        tok = KilnTokenizer.train(
            ["The quick brown fox jumps over the lazy dog. " * 5],
            vocab_size=280, max_words=200,
        )
        text = "The quick brown fox jumps over the lazy dog. " * 2000
        ids = tok.encode(text)
        self.assertGreater(len(ids), 0)
        self.assertEqual(tok.decode(ids), text)

    def test_decode_ignores_out_of_range_ids(self):
        tok = KilnTokenizer.train(["Hello world. " * 3], vocab_size=270)
        self.assertEqual(tok.decode([-5, 10**6, 0, 65]), "\x00A")


class GenerationRobustnessTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not (CKPT.exists() and TOK.exists()):
            raise unittest.SkipTest("trained artifacts not present")
        from kiln_model.train import load_checkpoint

        cls.model, cls.cfg, _ = load_checkpoint(CKPT)
        cls.tok = KilnTokenizer.load(TOK)

    def test_zero_new_tokens_returns_prompt(self):
        x = torch.randint(0, self.cfg.vocab_size, (1, 4))
        out, stats = self.model.generate(
            x, max_new_tokens=0, generator=torch.Generator().manual_seed(1),
            return_stats=True,
        )
        self.assertTrue(torch.equal(out, x))
        self.assertEqual(stats["tokens"], 0)
        self.assertEqual(stats["steps"], 0)

    def test_batched_generation(self):
        x = torch.randint(0, self.cfg.vocab_size, (2, 4))
        g = torch.Generator().manual_seed(5)
        out, stats = self.model.generate(
            x, max_new_tokens=3, use_adaptive=True, generator=g,
            return_stats=True,
        )
        self.assertEqual(tuple(out.shape), (2, 7))
        self.assertEqual(stats["tokens"], 6)
        self.assertLessEqual(stats["mean_layers_used"], self.cfg.n_layers)

    def test_cli_infer_error_exit_code(self):
        code = infer_mod.main(["--prompt", "", "--max-new-tokens", "2"])
        self.assertEqual(code, 2)

    def test_cli_eval_missing_checkpoint_exit_code(self):
        code = eval_mod.main([
            "--checkpoint", "kiln_model/artifacts/missing.pt",
            "--tokenizer", str(TOK),
        ])
        self.assertEqual(code, 2)


class TrainingRobustnessTests(unittest.TestCase):
    def test_too_short_corpus_raises(self):
        tok = KilnTokenizer.train(["Hello world."], vocab_size=270)
        with tempfile.TemporaryDirectory() as tmp:
            corpus = Path(tmp) / "c.json"
            corpus.write_text(json.dumps([{"prompt": "hi", "answer": "ok"}]),
                              encoding="utf-8")
            with self.assertRaises(ValueError):
                prepare_data(corpus, tok, seq_len=64, max_items=4, seed=1)

    def test_training_is_deterministic_for_seed(self):
        items = [
            {"prompt": f"Q{i}: what is item {i}?", "answer": f"Item {i} helps with task {i}."}
            for i in range(24)
        ]
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            corpus = tmp / "corpus.json"
            corpus.write_text(json.dumps(items), encoding="utf-8")
            tok_path = tmp / "tok.json"
            KilnTokenizer.train(
                [f"{it['prompt']} {it['answer']}" for it in items], vocab_size=280
            ).save(tok_path)
            kwargs = dict(
                corpus_path=corpus, tokenizer_path=tok_path,
                steps=3, batch_size=2, seq_len=16, max_items=20, seed=9,
                dim=32, n_layers=2, n_heads=4, ffn_dim=48, n_experts=2,
                n_experts_active=1, moe_start_layer=1, min_layers=1,
                eval_every=3, log_every=3,
            )
            a = train_model(out_dir=tmp / "a", **kwargs)
            b = train_model(out_dir=tmp / "b", **kwargs)
            self.assertEqual(a["final"]["val_loss"], b["final"]["val_loss"])
            self.assertEqual(a["parameters"], b["parameters"])


class ConfigGuardTests(unittest.TestCase):
    def test_invalid_configs_rejected(self):
        with self.assertRaises(ValueError):
            KilnModel(KilnConfig(vocab_size=64, dim=33, n_heads=4, n_layers=2,
                                 ffn_dim=32, max_seq_len=8))
        with self.assertRaises(ValueError):
            KilnModel(KilnConfig(vocab_size=64, dim=32, n_heads=4, n_layers=2,
                                 ffn_dim=32, max_seq_len=8, min_layers=5))
        with self.assertRaises(ValueError):
            KilnModel(KilnConfig(vocab_size=64, dim=32, n_heads=4, n_layers=2,
                                 ffn_dim=32, max_seq_len=8, exit_threshold=-0.1))


if __name__ == "__main__":
    unittest.main()
