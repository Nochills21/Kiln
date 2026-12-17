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
