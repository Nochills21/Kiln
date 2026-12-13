from __future__ import annotations

import json

from tokenizers import Tokenizer

from training.scratch.train_tokenizer import SPECIAL_TOKENS, train_tokenizer


def test_tokenizer_is_trained_from_local_training_split(tmp_path) -> None:
    source = tmp_path / "train.jsonl"
    rows = [
        {"text": "Kiln is an independent system. " * 20},
        {"text": "مرحبا بالعالم. هذا اختبار للغة العربية. " * 20},
        {"text": "const app = () => buildWebsite(); " * 20},
    ]
    source.write_text(
        "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows),
        encoding="utf-8",
    )

    output_dir = tmp_path / "tokenizer"
    manifest = train_tokenizer(
        source,
        output_dir,
        vocab_size=512,
        min_frequency=1,
        preset="smoke",
        block_size=512,
    )

    assert manifest["trained_from_scratch"] is True
    assert manifest["pretrained_tokenizer_used"] is False
    assert manifest["training_document_count"] == 3
    assert manifest["training_data_sha256"]
    assert manifest["tokenizer_sha256"]
    assert manifest["model_config_sha256"]

    tokenizer = Tokenizer.from_file(str(output_dir / "tokenizer.json"))
    for token in SPECIAL_TOKENS:
        token_id = tokenizer.token_to_id(token)
        assert token_id is not None
        assert tokenizer.encode(token, add_special_tokens=False).ids == [token_id]

    encoded = tokenizer.encode("Kiln website builder — مرحبا")
    assert encoded.ids
    assert tokenizer.decode(encoded.ids) == "Kiln website builder — مرحبا"

    config = json.loads((output_dir / "model_config.json").read_text(encoding="utf-8"))
    assert config["vocab_size"] == manifest["actual_vocab_size"]
    assert config["block_size"] == 512
