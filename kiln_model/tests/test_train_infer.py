import json
import tempfile
import unittest
from pathlib import Path

import torch

from kiln_model.infer import generate_text
from kiln_model.tokenizer import KilnTokenizer
from kiln_model.train import (
    evaluate,
    format_example,
    load_checkpoint,
    prepare_data,
    train_model,
)

SAMPLE_ITEMS = [
    {"prompt": f"Question {i}: what does item {i} do?",
     "answer": f"Item {i} is a small tool that helps with task {i}. It works locally."}
    for i in range(30)
]


class TrainInferTests(unittest.TestCase):
    def test_format_example_has_specials(self):
        text = format_example({"prompt": "P", "answer": "A"})
        self.assertIn("<|user|>", text)
        self.assertIn("<|assistant|>", text)
        self.assertTrue(text.endswith("<|endoftext|>"))

    def test_prepare_data_is_deterministic(self):
        tok = KilnTokenizer.train([format_example(x) for x in SAMPLE_ITEMS],
                                  vocab_size=300)
        with tempfile.TemporaryDirectory() as tmp:
            corpus = Path(tmp) / "corpus.json"
            corpus.write_text(json.dumps(SAMPLE_ITEMS), encoding="utf-8")
            a = prepare_data(corpus, tok, seq_len=16, max_items=24, seed=5)
            b = prepare_data(corpus, tok, seq_len=16, max_items=24, seed=5)
            self.assertTrue(torch.equal(a["val_x"], b["val_x"]))
            self.assertTrue(torch.equal(a["train_x"], b["train_x"]))
            self.assertEqual(a["val_x"].shape[1], 16)
            self.assertTrue(torch.equal(a["train_x"][:, 1:], a["train_y"][:, :-1]))

    def test_train_save_load_generate(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            corpus = tmp / "corpus.json"
            corpus.write_text(json.dumps(SAMPLE_ITEMS), encoding="utf-8")
            tok_path = tmp / "tokenizer.json"
            tok = KilnTokenizer.train([format_example(x) for x in SAMPLE_ITEMS],
                                      vocab_size=300)
            tok.save(tok_path)

            out_dir = tmp / "artifacts"
            summary = train_model(
                corpus_path=corpus, tokenizer_path=tok_path, out_dir=out_dir,
                steps=4, batch_size=2, seq_len=16, lr=1e-2, max_items=24,
                seed=3, dim=32, n_layers=2, n_heads=4, ffn_dim=48,
                n_experts=2, n_experts_active=1, moe_start_layer=1,
                min_layers=1, eval_every=2, log_every=2,
            )
            ckpt = out_dir / "checkpoint.pt"
            self.assertTrue(ckpt.exists())
            self.assertIn("val_loss", summary["final"])
            log = [json.loads(line) for line in
                   (out_dir / "training_log.jsonl").read_text(encoding="utf-8").splitlines()]
            self.assertEqual(len(log), 4)
            self.assertIn("val_loss", log[-1])

            model, cfg, payload = load_checkpoint(ckpt)
            self.assertEqual(payload["format"], "kiln-checkpoint-v1")
            self.assertEqual(cfg.vocab_size, tok.vocab_size)
            self.assertEqual(cfg.dim, 32)

            text, stats = generate_text(
                model, tok, "Question 1: what does item 1 do?",
                max_new_tokens=4, seed=11,
            )
            self.assertIsInstance(text, str)
            self.assertIn("Question 1", text)
            self.assertEqual(stats["tokens"], 4)
            self.assertGreater(stats["mean_layers_used"], 0.0)

            text2, stats2 = generate_text(
                model, tok, "Question 1: what does item 1 do?",
                max_new_tokens=4, seed=11, use_adaptive=False,
            )
            self.assertAlmostEqual(stats2["mean_layers_used"], float(cfg.n_layers))

            # evaluation returns finite metrics
            data = prepare_data(corpus, tok, seq_len=16, max_items=24, seed=3)
            ev = evaluate(model, data["val_x"], data["val_y"], use_adaptive=True)
            self.assertTrue(ev["loss"] > 0 and ev["loss"] < 20)
            self.assertTrue(0.0 <= ev["token_accuracy"] <= 1.0)


if __name__ == "__main__":
    unittest.main()
