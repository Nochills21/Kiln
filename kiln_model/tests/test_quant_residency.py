import tempfile
import unittest
from pathlib import Path

import torch
import torch.nn as nn
import torch.nn.functional as F

from kiln_model.model import KilnConfig, KilnModel
from kiln_model.quant import (
    QuantLinear,
    dequantize_int4_groupwise,
    dequantize_int8,
    model_weight_bytes,
    quantize_int4_groupwise,
    quantize_int8_per_row,
    quantize_model,
)
from kiln_model.residency import ResidentWeightStore


class QuantTests(unittest.TestCase):
    def test_int8_error_bounded(self):
        torch.manual_seed(0)
        w = torch.randn(16, 32)
        q, scale = quantize_int8_per_row(w)
        self.assertEqual(q.dtype, torch.int8)
        w_hat = dequantize_int8(q, scale)
        err = (w_hat - w).abs().max().item()
        self.assertLess(err, 0.02)
        self.assertLess(w_hat.shape, w.shape) if False else None

    def test_int4_round_trip_shapes_and_error(self):
        torch.manual_seed(1)
        w = torch.randn(8, 32)
        packed, scale, cols = quantize_int4_groupwise(w, group_size=8)
        self.assertEqual(cols, 32)
        self.assertEqual(packed.dtype, torch.uint8)
        w_hat = dequantize_int4_groupwise(packed, scale, cols, group_size=8)
        self.assertEqual(tuple(w_hat.shape), tuple(w.shape))
        self.assertLess((w_hat - w).abs().max().item(), 0.5)
        self.assertLess(packed.numel(), w.numel())

    def test_int4_padding_non_divisible(self):
        torch.manual_seed(2)
        w = torch.randn(4, 10)
        packed, scale, cols = quantize_int4_groupwise(w, group_size=8)
        w_hat = dequantize_int4_groupwise(packed, scale, cols, group_size=8)
        self.assertEqual(tuple(w_hat.shape), (4, 10))

    def test_quant_linear_forward_matches_dequant(self):
        torch.manual_seed(3)
        w = torch.randn(12, 24)
        lin = QuantLinear(w, mode="int8")
        x = torch.randn(5, 24)
        self.assertTrue(torch.allclose(lin(x), F.linear(x, lin.dequantize())))
        lin4 = QuantLinear(w, mode="int4", group_size=8)
        self.assertTrue(torch.allclose(lin4(x), F.linear(x, lin4.dequantize())))

    def test_quantize_model_reduces_bytes_and_keeps_quality(self):
        torch.manual_seed(4)
        cfg = KilnConfig(
            vocab_size=64, dim=32, n_layers=3, n_heads=4, ffn_dim=48,
            max_seq_len=16, n_experts=2, n_experts_active=1,
            moe_start_layer=1, min_layers=1,
        )
        model = KilnModel(cfg).eval()
        x = torch.randint(0, cfg.vocab_size, (2, 8))
        with torch.no_grad():
            base, _, _ = model(x, use_adaptive=False)
        fp32_bytes = model_weight_bytes(model)

        import copy

        q8 = copy.deepcopy(model)
        replaced = quantize_model(q8, mode="int8")
        self.assertGreater(replaced, 0)
        self.assertLess(model_weight_bytes(q8), fp32_bytes)
        q8.eval()
        with torch.no_grad():
            out8, _, _ = q8(x, use_adaptive=False)
        self.assertLess((out8 - base).abs().mean().item(), 0.05)

        q4 = copy.deepcopy(model)
        quantize_model(q4, mode="int4", group_size=8)
        q4.eval()
        self.assertLess(model_weight_bytes(q4), model_weight_bytes(q8))
        with torch.no_grad():
            out4, _, _ = q4(x, use_adaptive=False)
        self.assertTrue(torch.isfinite(out4).all())

    def test_quantize_skips_head_and_gate(self):
        cfg = KilnConfig(
            vocab_size=32, dim=16, n_layers=2, n_heads=2, ffn_dim=24,
            max_seq_len=8, n_experts=2, n_experts_active=1, moe_start_layer=1,
        )
        model = KilnModel(cfg)
        quantize_model(model, mode="int8")
        self.assertIsInstance(model.lm_head, nn.Linear)
        self.assertNotIsInstance(model.lm_head, QuantLinear)
        self.assertIsInstance(model.blocks[0].exit_gate, nn.Linear)
        self.assertIsInstance(model.blocks[0].attn.qkv, QuantLinear)


class ResidencyTests(unittest.TestCase):
    def test_budget_and_lru_eviction(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = ResidentWeightStore(Path(tmp) / "store", budget_bytes=9000)
            for i in range(4):
                store.put(f"w{i}", torch.full((1000,), float(i)))
            self.assertEqual(store.stats_snapshot()["total_weight_bytes"], 16000)
            for i in range(4):
                t = store.get(f"w{i}")
                self.assertEqual(float(t[0]), float(i))
                self.assertLessEqual(store.resident_bytes, store.budget)
            snap = store.stats_snapshot()
            self.assertGreaterEqual(snap["evictions"], 1)
            self.assertLessEqual(snap["peak_resident_bytes"], 9000)
            # w0 and w1 were evicted; w3 is cached.
            self.assertEqual(store.get("w3")[0].item(), 3.0)
            hits_before = store.stats["hits"]
            store.get("w3")
            self.assertEqual(store.stats["hits"], hits_before + 1)
            # reloading an evicted tensor is a miss
            misses_before = store.stats["misses"]
            store.get("w0")
            self.assertEqual(store.stats["misses"], misses_before + 1)

    def test_tensor_larger_than_budget_not_cached(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = ResidentWeightStore(Path(tmp) / "store", budget_bytes=100)
            store.put("big", torch.zeros(1000))
            t = store.get("big")
            self.assertEqual(t.numel(), 1000)
            self.assertEqual(store.resident_bytes, 0)

    def test_unknown_name_raises(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = ResidentWeightStore(Path(tmp) / "store", budget_bytes=1000)
            with self.assertRaises(KeyError):
                store.get("missing")

    def test_path_traversal_names_stay_inside_store(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "store"
            store = ResidentWeightStore(root, budget_bytes=10_000)
            store.put("../../evil", torch.ones(4))
            files = list(root.rglob("*"))
            self.assertEqual(len([f for f in files if f.is_file()]), 1)
            self.assertEqual(len(list(Path(tmp).glob("evil*"))), 0)
            self.assertEqual(store.get("../../evil").numel(), 4)

    def test_save_state_dict_round_trip(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = ResidentWeightStore(Path(tmp) / "store", budget_bytes=1_000_000)
            sd = {"a.weight": torch.randn(4, 4), "b.bias": torch.randn(4)}
            names = store.save_state_dict(sd)
            loaded = {n: store.get(n) for n in names}
            for k in sd:
                self.assertTrue(torch.equal(sd[k], loaded[k]))


if __name__ == "__main__":
    unittest.main()
