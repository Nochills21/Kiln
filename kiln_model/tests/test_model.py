import unittest

import torch

from kiln_model.model import (
    KilnConfig,
    KilnModel,
    estimate_active_parameters,
    estimate_parameters,
    preset,
)


def small_cfg(**overrides):
    base = dict(
        vocab_size=64, dim=32, n_layers=3, n_heads=4, ffn_dim=48,
        max_seq_len=16, n_experts=2, n_experts_active=1, moe_start_layer=1,
        adaptive=True, exit_threshold=0.85, min_layers=1, tie_embeddings=True,
    )
    base.update(overrides)
    return KilnConfig(**base)


class ModelTests(unittest.TestCase):
    def test_parameter_estimate_matches_module(self):
        for cfg in (small_cfg(), small_cfg(tie_embeddings=False, n_layers=2),
                    preset("tiny")):
            model = KilnModel(cfg)
            self.assertEqual(model.num_parameters(), estimate_parameters(cfg))
            self.assertLessEqual(
                estimate_active_parameters(cfg), estimate_parameters(cfg)
            )

    def test_presets(self):
        tiny = preset("tiny")
        self.assertLess(estimate_parameters(tiny), 5_000_000)
        kb = preset("kiln-6b")
        params = estimate_parameters(kb)
        self.assertGreater(params, 5_500_000_000)
        self.assertLess(params, 6_500_000_000)
        active = estimate_active_parameters(kb)
        self.assertLess(active, params)

    def test_forward_shapes_and_loss(self):
        torch.manual_seed(0)
        cfg = small_cfg()
        model = KilnModel(cfg)
        x = torch.randint(0, cfg.vocab_size, (2, 8))
        y = torch.randint(0, cfg.vocab_size, (2, 8))
        logits, loss, stats = model(x, targets=y)
        self.assertEqual(tuple(logits.shape), (2, 8, cfg.vocab_size))
        self.assertIsNotNone(loss)
        self.assertTrue(torch.isfinite(loss))
        self.assertTrue(torch.isfinite(logits).all())
        for key in ("mean_layers_used", "depth_fraction", "moe_aux"):
            self.assertIn(key, stats)
        loss.backward()
        grads = [p.grad for p in model.parameters() if p.grad is not None]
        self.assertTrue(len(grads) > 0)

    def test_causality_no_future_leak(self):
        torch.manual_seed(1)
        cfg = small_cfg()
        model = KilnModel(cfg)
        model.eval()
        x = torch.randint(0, cfg.vocab_size, (1, 8))
        x2 = x.clone()
        x2[0, -1] = (x2[0, -1] + 1) % cfg.vocab_size
        with torch.no_grad():
            a, _, _ = model(x, use_adaptive=False)
            b, _, _ = model(x2, use_adaptive=False)
            c, _, _ = model(x, use_adaptive=True)
            d, _, _ = model(x2, use_adaptive=True)
        self.assertTrue(torch.allclose(a[:, :-1], b[:, :-1], atol=1e-5))
        self.assertFalse(torch.allclose(a[:, -1], b[:, -1], atol=1e-6))
        self.assertTrue(torch.allclose(c[:, :-1], d[:, :-1], atol=1e-5))

    def test_adaptive_depth_skips_layers(self):
        torch.manual_seed(2)
        cfg = small_cfg(exit_threshold=0.0, min_layers=1)
        model = KilnModel(cfg)
        x = torch.randint(0, cfg.vocab_size, (2, 8))
        _, _, on = model(x, use_adaptive=True)
        _, _, off = model(x, use_adaptive=False)
        self.assertEqual(off["mean_layers_used"], float(cfg.n_layers))
        self.assertAlmostEqual(on["mean_layers_used"], 1.0, places=5)
        self.assertLess(on["depth_fraction"], 1.0)

    def test_adaptive_depth_threshold_high_runs_all(self):
        torch.manual_seed(3)
        cfg = small_cfg(exit_threshold=100.0, min_layers=1)
        model = KilnModel(cfg)
        x = torch.randint(0, cfg.vocab_size, (2, 8))
        _, _, stats = model(x, use_adaptive=True)
        self.assertAlmostEqual(stats["mean_layers_used"], float(cfg.n_layers), places=5)

    def test_generate_shapes_and_determinism(self):
        torch.manual_seed(4)
        cfg = small_cfg()
        model = KilnModel(cfg)
        x = torch.randint(0, cfg.vocab_size, (1, 5))
        g1 = torch.Generator().manual_seed(42)
        g2 = torch.Generator().manual_seed(42)
        out1, st1 = model.generate(x, max_new_tokens=6, generator=g1,
                                   return_stats=True)
        out2 = model.generate(x, max_new_tokens=6, generator=g2)
        self.assertEqual(tuple(out1.shape), (1, 11))
        self.assertTrue(torch.equal(out1, out2))
        self.assertEqual(st1["tokens"], 6)
        self.assertLessEqual(st1["mean_layers_used"], cfg.n_layers)

    def test_generate_adaptive_skips_deeper_layers(self):
        torch.manual_seed(5)
        cfg = small_cfg(exit_threshold=0.0, min_layers=1)
        model = KilnModel(cfg)
        x = torch.randint(0, cfg.vocab_size, (1, 4))
        _, st = model.generate(x, max_new_tokens=4, use_adaptive=True,
                               generator=torch.Generator().manual_seed(1),
                               return_stats=True)
        self.assertAlmostEqual(st["mean_layers_used"], 1.0, places=5)
        _, st_off = model.generate(x, max_new_tokens=4, use_adaptive=False,
                                   generator=torch.Generator().manual_seed(1),
                                   return_stats=True)
        self.assertAlmostEqual(st_off["mean_layers_used"], float(cfg.n_layers), places=5)

    def test_sequence_too_long_raises(self):
        cfg = small_cfg(max_seq_len=8)
        model = KilnModel(cfg)
        x = torch.randint(0, cfg.vocab_size, (1, 9))
        with self.assertRaises(ValueError):
            model(x)


if __name__ == "__main__":
    unittest.main()
