"""Storage for images pasted from a browser.

The clipboard lives on the device running the browser; the shell runs here. A
pasted image therefore has to be carried across and written to a file before any
program on this machine can look at it. Tools such as Claude Code and codex
accept an image by path, so a path is all the terminal needs to be handed.

Files are written with owner-only permissions: a pasted screenshot is as
sensitive as anything else on the clipboard.
"""

from __future__ import annotations

import logging
import os
import secrets
import time
from pathlib import Path

logger = logging.getLogger(__name__)

# Formats worth accepting, keyed by the bytes that identify them. The client
# tells us a MIME type too, but it is not trusted — the file is whatever its
# leading bytes say it is.
_SIGNATURES: tuple[tuple[bytes, str, str], ...] = (
    (b"\x89PNG\r\n\x1a\n", "image/png", ".png"),
    (b"\xff\xd8\xff", "image/jpeg", ".jpg"),
    (b"GIF87a", "image/gif", ".gif"),
    (b"GIF89a", "image/gif", ".gif"),
)

DEFAULT_MAX_BYTES = 10 * 1024 * 1024
DEFAULT_MAX_FILES = 50
DEFAULT_MAX_AGE_SECONDS = 24 * 60 * 60


def detect_image_type(data: bytes) -> tuple[str, str] | None:
    """Identify an image from its leading bytes.

    Returns ``(mime, suffix)``, or ``None`` when the data is not an image this
    accepts. Deliberately ignores any client-supplied MIME type: believing that
    would let a caller write an arbitrary file and label it a picture.
    """
    for signature, mime, suffix in _SIGNATURES:
        if data.startswith(signature):
            return mime, suffix
    # WebP carries its marker after the RIFF chunk size rather than at offset 0.
    if len(data) >= 12 and data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp", ".webp"
    return None


def _safe_suffix(filename: str) -> str:
    """The extension of a client-supplied name, reduced to something harmless.

    Only the final extension is kept, and only if it is short and alphanumeric.
    Everything else — directories, dots, separators, anything exotic — is
    dropped rather than sanitised, because the file is being renamed anyway and
    the extension is a convenience for whatever opens it, not an identity.
    """
    tail = filename.replace("\\", "/").rsplit("/", 1)[-1]
    _, _, extension = tail.rpartition(".")
    if not extension or extension == tail:
        return ""
    if len(extension) > 10 or not extension.isalnum():
        return ""
    return "." + extension.lower()


class AttachmentStore:
    """Writes pasted images into a directory and keeps it from growing forever."""

    def __init__(
        self,
        directory: Path | str,
        max_files: int = DEFAULT_MAX_FILES,
        max_age_seconds: float = DEFAULT_MAX_AGE_SECONDS,
    ) -> None:
        self._directory = Path(directory)
        self._max_files = max_files
        self._max_age_seconds = max_age_seconds

    @property
    def directory(self) -> Path:
        return self._directory

    def save(self, data: bytes, filename: str | None = None) -> Path:
        """Write a file and return its path.

        With no ``filename`` the content must be a recognisable image, and the
        extension comes from its leading bytes. That is the case for a pasted
        image: nothing names it, so believing a claimed type would let a caller
        write an arbitrary file and label it a picture.

        With a ``filename`` the user picked this file deliberately through the
        system picker, so its type is not second-guessed — attaching a PDF or a
        log is the point. Only the extension is taken from the name, sanitised;
        the rest is discarded so nothing can escape the directory or overwrite
        an earlier attachment.

        Raises ``ValueError`` if unnamed data is not a supported image.
        """
        if filename is None:
            detected = detect_image_type(data)
            if detected is None:
                raise ValueError("not a supported image")
            _, suffix = detected
        else:
            suffix = _safe_suffix(filename)

        self._directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        name = f"{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(4)}{suffix}"
        path = self._directory / name
        # Create with owner-only permissions from the outset rather than
        # relaxing them afterwards, so the bytes are never briefly readable.
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with os.fdopen(descriptor, "wb") as handle:
                handle.write(data)
        except BaseException:
            path.unlink(missing_ok=True)
            raise

        self.prune()
        return path

    def prune(self) -> None:
        """Drop pastes that are too old, then the oldest of any excess."""
        try:
            files = [p for p in self._directory.iterdir() if p.is_file()]
        except OSError:
            return

        now = time.time()
        remaining: list[tuple[float, Path]] = []
        for path in files:
            try:
                modified = path.stat().st_mtime
            except OSError:
                continue
            if self._max_age_seconds and (now - modified) > self._max_age_seconds:
                self._remove(path)
            else:
                remaining.append((modified, path))

        excess = len(remaining) - self._max_files
        if excess > 0:
            remaining.sort()
            for _, path in remaining[:excess]:
                self._remove(path)

    def clear(self) -> None:
        """Remove every stored paste. Used when the server shuts down."""
        try:
            files = [p for p in self._directory.iterdir() if p.is_file()]
        except OSError:
            return
        for path in files:
            self._remove(path)

    @staticmethod
    def _remove(path: Path) -> None:
        try:
            path.unlink()
        except OSError:
            logger.debug("Could not remove pasted image %s", path)
