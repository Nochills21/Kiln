import pytest
import torch

from training.train.train_kacf import summarize_router_load


def test_router_load_summary_identifies_collapsed_experts():
    result = summarize_router_load([
        torch.tensor([8, 0, 0, 0]),
        torch.tensor([2, 2, 2, 2]),
    ])
    assert result[0]["dead_experts"] == 3
    assert result[0]["normalized_entropy"] == pytest.approx(0.0)
    assert result[0]["max_to_mean_load"] == pytest.approx(4.0)
    assert result[1]["dead_experts"] == 0
    assert result[1]["normalized_entropy"] == pytest.approx(1.0)
    assert result[1]["max_to_mean_load"] == pytest.approx(1.0)


def test_router_load_summary_handles_empty_assignments_without_nan():
    result = summarize_router_load([torch.zeros(4, dtype=torch.long)])
    assert result[0]["assignments"] == 0
    assert result[0]["dead_experts"] == 4
    assert result[0]["normalized_entropy"] == 0.0
    assert result[0]["max_to_mean_load"] == 0.0
    assert result[0]["load_coefficient_of_variation"] == 0.0


def test_router_load_summary_rejects_invalid_counts():
    with pytest.raises(ValueError, match="non-empty vector"):
        summarize_router_load([torch.empty(0)])
    with pytest.raises(ValueError, match="cannot be negative"):
        summarize_router_load([torch.tensor([1, -1])])


def test_training_checkpoint_restores_model_optimizer_and_rng(tmp_path):
    from training.kacf.model import KACFConfig, KACFModel
    from training.kacf.tokenizer import ByteTokenizer
    from training.train.train_kacf import (
        load_training_checkpoint,
        save_training_checkpoint,
    )

    torch.manual_seed(123)
    model = KACFModel(KACFConfig(
        vocab_size=260, max_seq_len=8, width=16, layers=2, heads=4, experts=2,
    ))
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-3)
    sample = torch.randint(0, 260, (2, 8))
    result = model(sample, labels=sample)
    result["loss"].backward()
    optimizer.step()
    tokenizer = ByteTokenizer()
    run_config = {"data_sha256": "test-corpus", "seed": 123}
    path = tmp_path / "resume.pt"
    save_training_checkpoint(
        path, model, optimizer, tokenizer, step=1, losses=[1.25],
        run_config=run_config, last_batch_router_load=[],
    )
    expected_random = torch.rand(4)
    expected_parameter = next(model.parameters()).detach().clone()

    with torch.no_grad():
        next(model.parameters()).add_(10)
    torch.manual_seed(999)
    restored_model = KACFModel(model.config)
    restored_optimizer = torch.optim.AdamW(restored_model.parameters(), lr=1e-3)
    step, losses, telemetry = load_training_checkpoint(
        path, restored_model, restored_optimizer, tokenizer,
        expected_run_config=run_config, device=torch.device("cpu"),
    )
    actual_random = torch.rand(4)

    assert step == 1
    assert losses == [1.25]
    assert telemetry == []
    assert torch.equal(next(restored_model.parameters()), expected_parameter)
    assert torch.equal(actual_random, expected_random)
    assert restored_optimizer.state_dict()["state"]


def test_resume_rejects_changed_training_configuration(tmp_path):
    from training.kacf.model import KACFConfig, KACFModel
    from training.kacf.tokenizer import ByteTokenizer
    from training.train.train_kacf import (
        load_training_checkpoint,
        save_training_checkpoint,
    )

    model = KACFModel(KACFConfig(
        vocab_size=260, max_seq_len=8, width=16, layers=2, heads=4, experts=2,
    ))
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-3)
    tokenizer = ByteTokenizer()
    path = tmp_path / "resume.pt"
    save_training_checkpoint(
        path, model, optimizer, tokenizer, step=0, losses=[],
        run_config={"data_sha256": "original"}, last_batch_router_load=[],
    )
    with pytest.raises(ValueError, match="settings or training data differ"):
        load_training_checkpoint(
            path, model, optimizer, tokenizer,
            expected_run_config={"data_sha256": "changed"},
            device=torch.device("cpu"),
        )


def test_training_checkpoint_save_is_atomic_and_removes_temporary_file(tmp_path):
    from training.kacf.model import KACFConfig, KACFModel
    from training.kacf.tokenizer import ByteTokenizer
    from training.train.train_kacf import save_training_checkpoint

    model = KACFModel(KACFConfig(
        vocab_size=260, max_seq_len=8, width=16, layers=2, heads=4, experts=2,
    ))
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-3)
    path = tmp_path / "atomic.pt"
    save_training_checkpoint(
        path, model, optimizer, ByteTokenizer(), step=0, losses=[],
        run_config={}, last_batch_router_load=[],
    )
    assert path.is_file()
    assert not (tmp_path / "atomic.pt.tmp").exists()



def test_resume_matches_uninterrupted_next_optimizer_step(tmp_path):
    import random
    from training.kacf.model import KACFConfig, KACFModel
    from training.kacf.tokenizer import ByteTokenizer
    from training.train.train_kacf import load_training_checkpoint, save_training_checkpoint

    torch.manual_seed(314)
    random.seed(271)
    config = KACFConfig(vocab_size=260, max_seq_len=8, width=16, layers=2, heads=4, experts=2)
    tokenizer = ByteTokenizer()
    run_config = {"data_sha256": "resume-equivalence", "seed": 314}
    windows = torch.arange(0, 64, dtype=torch.long).remainder(260).view(8, 8)

    def step(model, optimizer):
        indices = torch.randint(0, len(windows), (2,))
        batch = windows.index_select(0, indices)
        result = model(batch, labels=batch)
        total = result["loss"] + 0.01 * result["router_aux_loss"] + 0.001 * result["router_z_loss"]
        optimizer.zero_grad(set_to_none=True)
        total.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()
        return float(result["loss"].detach())

    uninterrupted = KACFModel(config)
    uninterrupted_optimizer = torch.optim.AdamW(uninterrupted.parameters(), lr=1e-3)
    first_loss = step(uninterrupted, uninterrupted_optimizer)
    checkpoint = tmp_path / "resume-equivalence.pt"
    save_training_checkpoint(checkpoint, uninterrupted, uninterrupted_optimizer, tokenizer,
        step=1, losses=[first_loss], run_config=run_config, last_batch_router_load=[])
    expected_second_loss = step(uninterrupted, uninterrupted_optimizer)
    expected_parameters = [parameter.detach().clone() for parameter in uninterrupted.parameters()]

    resumed = KACFModel(config)
    resumed_optimizer = torch.optim.AdamW(resumed.parameters(), lr=1e-3)
    step_index, losses, _ = load_training_checkpoint(checkpoint, resumed, resumed_optimizer,
        tokenizer, expected_run_config=run_config, device=torch.device("cpu"))
    actual_second_loss = step(resumed, resumed_optimizer)

    assert step_index == 1
    assert losses == [first_loss]
    assert actual_second_loss == pytest.approx(expected_second_loss, rel=0, abs=1e-7)
    for actual, expected in zip(resumed.parameters(), expected_parameters):
        assert torch.allclose(actual, expected, rtol=0, atol=1e-7)


def test_resume_rejects_checkpoint_with_missing_rng_state(tmp_path):
    from training.kacf.model import KACFConfig, KACFModel
    from training.kacf.tokenizer import ByteTokenizer
    from training.train.train_kacf import load_training_checkpoint

    model = KACFModel(KACFConfig(vocab_size=260, max_seq_len=8, width=16, layers=2, heads=4, experts=2))
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-3)
    path = tmp_path / "missing-rng.pt"
    torch.save({
        "format": "kiln-kacf-state-dict-v1",
        "model": model.state_dict(),
        "optimizer": optimizer.state_dict(),
        "config": model.architecture_manifest(),
        "tokenizer": ByteTokenizer().manifest(),
        "training": {"step": 0, "losses": [], "run_config": {}},
    }, path)
    with pytest.raises(ValueError, match="random-number-generator state"):
        load_training_checkpoint(path, model, optimizer, ByteTokenizer(),
            expected_run_config={}, device=torch.device("cpu"))
