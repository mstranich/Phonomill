"""Keep every test away from the real per-user data directories."""

import pytest

from phonomill import projects


@pytest.fixture(autouse=True)
def isolated_data_dirs(tmp_path, monkeypatch):
    """Point the queue and project fallback state at a temporary folder."""
    monkeypatch.setenv("PHONOMILL_BATCH_DIR", str(tmp_path / "batch"))
    monkeypatch.setattr(projects, "data_dir", lambda: tmp_path / "projects")
    yield
