"""Tests for storing images pasted from a browser."""

import os
import sys
import time
from pathlib import Path

import pytest

from porterminal.infrastructure.paste_store import AttachmentStore, detect_image_type

PNG = b"\x89PNG\r\n\x1a\n" + b"rest of the file"
JPEG = b"\xff\xd8\xff\xe0" + b"rest of the file"
GIF = b"GIF89a" + b"rest of the file"
WEBP = b"RIFF" + b"\x00\x00\x00\x00" + b"WEBP" + b"rest of the file"


@pytest.mark.parametrize(
    ("data", "mime", "suffix"),
    [
        (PNG, "image/png", ".png"),
        (JPEG, "image/jpeg", ".jpg"),
        (GIF, "image/gif", ".gif"),
        (WEBP, "image/webp", ".webp"),
    ],
)
def test_recognises_supported_images(data, mime, suffix):
    assert detect_image_type(data) == (mime, suffix)


@pytest.mark.parametrize(
    "data",
    [
        b"",
        b"just some text",
        b"#!/bin/sh\nrm -rf /\n",
        b"\x89PNG",  # truncated signature
        b"RIFF" + b"\x00\x00\x00\x00" + b"AVI ",  # RIFF, but not a WebP
    ],
)
def test_rejects_everything_else(data):
    """The client also sends a MIME type, but only the bytes are believed."""
    assert detect_image_type(data) is None


def test_save_writes_the_image_and_returns_its_path(tmp_path):
    store = AttachmentStore(tmp_path / "pastes")
    path = store.save(PNG)

    assert path.exists()
    assert path.read_bytes() == PNG
    assert path.suffix == ".png"
    assert path.parent == tmp_path / "pastes"


@pytest.mark.skipif(
    sys.platform == "win32",
    reason="POSIX permission bits do not exist on Windows",
)
def test_saved_images_are_owner_only(tmp_path):
    """A pasted screenshot is as sensitive as anything else on the clipboard."""
    store = AttachmentStore(tmp_path / "pastes")
    path = store.save(PNG)

    assert (path.stat().st_mode & 0o777) == 0o600
    assert ((tmp_path / "pastes").stat().st_mode & 0o777) == 0o700


def test_save_refuses_data_that_is_not_an_image(tmp_path):
    store = AttachmentStore(tmp_path / "pastes")

    with pytest.raises(ValueError):
        store.save(b"#!/bin/sh\necho not a picture\n")

    assert list((tmp_path / "pastes").glob("*")) == [] or not (tmp_path / "pastes").exists()


def test_names_are_generated_so_pastes_cannot_collide_or_escape(tmp_path):
    store = AttachmentStore(tmp_path / "pastes")
    first = store.save(PNG)
    second = store.save(PNG)

    assert first != second
    assert first.parent == second.parent == tmp_path / "pastes"


def test_prune_drops_images_past_the_age_limit(tmp_path):
    store = AttachmentStore(tmp_path / "pastes", max_age_seconds=60)
    fresh = store.save(PNG)
    stale = store.save(PNG)
    old = time.time() - 3600
    os.utime(stale, (old, old))

    store.prune()

    assert fresh.exists()
    assert not stale.exists()


def test_prune_keeps_only_the_newest_when_there_are_too_many(tmp_path):
    store = AttachmentStore(tmp_path / "pastes", max_files=3)
    saved = []
    for index in range(5):
        path = store.save(PNG)
        # Distinct timestamps so "oldest" is well defined; the filename's
        # one-second resolution is not enough on its own.
        stamp = time.time() - (100 - index)
        os.utime(path, (stamp, stamp))
        saved.append(path)

    store.prune()

    surviving = sorted(p.name for p in (tmp_path / "pastes").iterdir())
    assert len(surviving) == 3
    assert surviving == sorted(p.name for p in saved[2:])


def test_clear_removes_everything(tmp_path):
    store = AttachmentStore(tmp_path / "pastes")
    store.save(PNG)
    store.save(JPEG)

    store.clear()

    assert list((tmp_path / "pastes").iterdir()) == []


def test_pruning_an_absent_directory_is_harmless(tmp_path):
    store = AttachmentStore(tmp_path / "never-created")
    store.prune()
    store.clear()


def test_save_creates_the_directory_on_demand(tmp_path):
    nested = tmp_path / "a" / "b" / "pastes"
    store = AttachmentStore(nested)

    path = store.save(PNG)

    assert path.exists()
    assert Path(nested).is_dir()
