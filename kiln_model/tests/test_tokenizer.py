import tempfile
import unittest
from pathlib import Path

from kiln_model.tokenizer import SPECIAL_TOKENS, KilnTokenizer

TEXTS = [
    "Explain how a heat pump heats a house, in plain English.",
    "A heat pump moves heat instead of making it. It uses electricity.",
    "Write a function that adds two numbers and returns the sum.",
    "The quick brown fox jumps over the lazy dog. 12345 times!",
    "Unicode text: café, naïve, 日本語, emoji 😀 must round-trip.",
    "def add(a, b):\n    return a + b\n",
]


class TokenizerTests(unittest.TestCase):
    def setUp(self):
        self.tok = KilnTokenizer.train(TEXTS, vocab_size=320, max_words=500)

    def test_vocab_size(self):
        self.assertLessEqual(self.tok.vocab_size, 320)
        self.assertGreaterEqual(self.tok.vocab_size, 260)
        self.assertEqual(len(self.tok.token_bytes), self.tok.vocab_size)
        self.assertEqual(self.tok.eos_id, 256)

    def test_round_trip(self):
        for text in TEXTS:
            ids = self.tok.encode(text)
            self.assertTrue(len(ids) > 0)
            self.assertEqual(self.tok.decode(ids), text)

    def test_empty_and_unknown_bytes(self):
        self.assertEqual(self.tok.encode(""), [])
        self.assertEqual(self.tok.decode([]), "")
        self.assertEqual(self.tok.decode(self.tok.encode("\x00\xff")), "\x00\xff")

    def test_special_tokens_round_trip(self):
        text = "<|user|>\nHi\n<|assistant|>\nHello<|endoftext|>"
        ids = self.tok.encode(text)
        self.assertIn(self.tok.eos_id, ids)
        self.assertIn(258, ids)  # <|user|>
        self.assertEqual(self.tok.decode(ids), text)

    def test_save_load(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tokenizer.json"
            self.tok.save(path)
            loaded = KilnTokenizer.load(path)
            self.assertEqual(loaded.vocab_size, self.tok.vocab_size)
            for text in TEXTS:
                self.assertEqual(loaded.encode(text), self.tok.encode(text))
                self.assertEqual(loaded.decode(loaded.encode(text)), text)

    def test_training_is_deterministic(self):
        again = KilnTokenizer.train(TEXTS, vocab_size=320, max_words=500)
        self.assertEqual(again.merges, self.tok.merges)
        self.assertEqual(again.vocab_size, self.tok.vocab_size)

    def test_compression_helps(self):
        text = TEXTS[0]
        self.assertLess(len(self.tok.encode(text)), len(text.encode("utf-8")))

    def test_specials_constant(self):
        self.assertEqual(len(SPECIAL_TOKENS), 4)


if __name__ == "__main__":
    unittest.main()
