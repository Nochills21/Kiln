"""GGUF export wrapper."""

from __future__ import annotations

import sys
from pathlib import Path

TRAINING = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TRAINING / "export"))

import to_gguf  # noqa: E402


def test_converter_is_pinned_and_small() -> None:
    assert len(to_gguf.LLAMA_CPP_COMMIT) == 40
    assert "/convert_hf_to_gguf.py" in to_gguf.CONVERTER_FILES and "/LICENSE" in to_gguf.CONVERTER_FILES


def test_command_uses_q8_by_default(tmp_path: Path) -> None:
    cmd = to_gguf.converter_command(tmp_path / "llama", tmp_path / "model", tmp_path / "k.gguf", "q8_0")
    assert cmd[1].endswith("convert_hf_to_gguf.py") and cmd[cmd.index("--outtype") + 1] == "q8_0"
    assert cmd[cmd.index("--outfile") + 1].endswith("k.gguf")


def test_refuses_a_folder_that_is_not_a_model(tmp_path: Path, capsys) -> None:
    assert to_gguf.main([str(tmp_path), "--out", str(tmp_path / "x.gguf")]) == 1
    assert "not a Hugging Face model folder" in capsys.readouterr().err
