import pytest

from .fakes import FakeSheet


@pytest.fixture
def sheet() -> FakeSheet:
    return FakeSheet()


@pytest.fixture(autouse=True)
def _no_ambient_photos_dir(monkeypatch: pytest.MonkeyPatch) -> None:
    """features.progressPhotos follows SHAPE_PHOTOS_DIR: a developer's own value must not leak in."""
    monkeypatch.delenv("SHAPE_PHOTOS_DIR", raising=False)
