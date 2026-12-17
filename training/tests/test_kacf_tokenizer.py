import pytest

from training.kacf.tokenizer import ByteTokenizer


def test_byte_tokenizer_round_trips_unicode_and_has_stable_special_ids():
    tokenizer = ByteTokenizer()
    text = "Kiln — يلا 🔥"
    ids = tokenizer.encode(text, add_bos=True, add_eos=True)
    assert ids[0] == tokenizer.bos_id
    assert ids[-1] == tokenizer.eos_id
    assert tokenizer.decode(ids) == text
    assert tokenizer.manifest()["vocab_size"] == 260


def test_byte_tokenizer_rejects_bad_inputs():
    tokenizer = ByteTokenizer()
    with pytest.raises(TypeError):
        tokenizer.encode(123)
    with pytest.raises(ValueError):
        tokenizer.decode([260])


def test_bpe_tokenizer_learns_merges_and_round_trips_unicode_and_code(tmp_path):
    from training.kacf.bpe_tokenizer import BytePairTokenizer

    corpus = [
        "def build_widget(): return widget",
        "def build_widget(): return widget",
        "const widget = build_widget();",
        "const widget = build_widget();",
        "يلا نبدأ Kiln 🔥",
        "يلا نبدأ Kiln 🔥",
    ]
    tokenizer = BytePairTokenizer.train(corpus, vocab_size=320, min_frequency=2)
    sample = "def build_widget(): return widget\nيلا نبدأ Kiln 🔥"
    encoded = tokenizer.encode(sample, add_bos=True, add_eos=True)

    assert tokenizer.decode(encoded) == sample
    assert encoded[0] == tokenizer.bos_id
    assert encoded[-1] == tokenizer.eos_id
    assert len(tokenizer.encode("widget widget widget")) < len("widget widget widget".encode("utf-8"))

    path = tmp_path / "kiln-tokenizer.json"
    tokenizer.save(path)
    restored = BytePairTokenizer.load(path)
    assert restored.manifest() == tokenizer.manifest()
    assert restored.encode(sample, add_bos=True, add_eos=True) == encoded


def test_bpe_training_is_deterministic_and_rejects_invalid_artifacts():
    from training.kacf.bpe_tokenizer import BytePairTokenizer

    corpus = ["alpha beta alpha beta", "alpha beta alpha beta"]
    first = BytePairTokenizer.train(corpus, vocab_size=280)
    second = BytePairTokenizer.train(corpus, vocab_size=280)
    assert first.to_dict() == second.to_dict()

    bad = first.to_dict()
    bad["merges"] = [[9999, 9999]]
    with pytest.raises(ValueError):
        BytePairTokenizer.from_dict(bad)

    with pytest.raises(ValueError):
        BytePairTokenizer.train(["only once"], vocab_size=258)


def test_bpe_tokenizer_trainer_integrates_with_first_party_model_checkpoint(tmp_path):
    import json
    import subprocess
    import sys
    import torch

    data = tmp_path / "text.jsonl"
    data.write_text(
        "".join(json.dumps({"text": "def build_widget(): return widget"}) + "\\n" for _ in range(4)),
        encoding="utf-8",
    )
    tokenizer_path = tmp_path / "tokenizer.json"
    checkpoint_path = tmp_path / "kacf.pt"

    subprocess.run([
        sys.executable, "-m", "training.train.train_kacf_tokenizer",
        "--data", str(data), "--output", str(tokenizer_path),
        "--vocab-size", "270",
    ], check=True, capture_output=True, text=True)
    subprocess.run([
        sys.executable, "-m", "training.train.train_kacf",
        "--data", str(data), "--tokenizer", str(tokenizer_path),
        "--output", str(checkpoint_path), "--steps", "1",
        "--batch-size", "1", "--sequence-length", "8",
        "--width", "8", "--layers", "1", "--heads", "1", "--experts", "2",
        "--device", "cpu",
    ], check=True, capture_output=True, text=True)

    checkpoint = torch.load(checkpoint_path, map_location="cpu", weights_only=True)
    assert checkpoint["tokenizer"]["kind"] == "utf8-byte-bpe"
    assert checkpoint["config"]["config"]["vocab_size"] == checkpoint["tokenizer"]["vocab_size"]
    assert checkpoint["tokenizer_artifact"]["format"] == "kiln-kacf-bpe-tokenizer-v1"
