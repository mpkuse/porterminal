"""Tests for readiness-driven PTY reads.

The read loop waits on the PTY descriptor instead of polling it every few
milliseconds. Every other test in the suite drives a PTY double with no
descriptor and therefore exercises the polling fallback, so without these the
readiness path — the one that took an idle session from ~20% of a core to
~1.5% — would ship untested.
"""

import asyncio
import os
import sys

import pytest

from porterminal.application.services import TerminalService
from porterminal.application.services.terminal_service import (
    _make_ready_waiter,
    _PTYReadyWaiter,
)

# Windows runs a Proactor loop, which cannot watch arbitrary descriptors — the
# code under test deliberately falls back to polling there, and the Windows PTY
# backend reports no descriptor in the first place. Tests that drive the waiter
# directly therefore only apply on a selector loop. The fallback behaviour is
# covered separately and does run everywhere, including Windows.
requires_selector_loop = pytest.mark.skipif(
    sys.platform == "win32",
    reason="Proactor event loop cannot watch arbitrary descriptors",
)


class PipePTY:
    """PTY double backed by a real pipe, so it has a watchable descriptor."""

    def __init__(self, dimensions):
        self._dimensions = dimensions
        self._read_fd, self._write_fd = os.pipe()
        os.set_blocking(self._read_fd, False)
        self._alive = True

    # -- the part under test -------------------------------------------------
    @property
    def readable_fd(self) -> int | None:
        return self._read_fd

    def read(self, size: int = 4096) -> bytes:
        try:
            return os.read(self._read_fd, size)
        except BlockingIOError:
            return b""

    # -- helpers -------------------------------------------------------------
    def feed(self, data: bytes) -> None:
        os.write(self._write_fd, data)

    def kill(self) -> None:
        self._alive = False

    def close(self) -> None:
        self._alive = False
        for fd in (self._read_fd, self._write_fd):
            try:
                os.close(fd)
            except OSError:
                pass

    # -- rest of the port ----------------------------------------------------
    def write(self, data: bytes) -> None:
        pass

    def resize(self, dimensions) -> None:
        self._dimensions = dimensions

    def is_alive(self) -> bool:
        return self._alive

    def is_echo_enabled(self) -> bool:
        return False

    def get_working_directory(self) -> str | None:
        return None

    @property
    def process_id(self) -> int | None:
        return 4321

    @property
    def dimensions(self):
        return self._dimensions


class FakeConnection:
    """Connection double that records terminal output.

    The shared MockConnection discards send_output, so it cannot show that the
    bytes actually reached a client.
    """

    def __init__(self) -> None:
        self.output: list[bytes] = []
        self.messages: list[dict] = []

    async def send_output(self, data: bytes) -> None:
        self.output.append(data)

    async def send_message(self, message: dict) -> None:
        self.messages.append(message)

    async def receive(self) -> dict | bytes:
        return {}

    async def close(self, code: int = 1000, reason: str = "") -> None:
        pass

    def is_connected(self) -> bool:
        return True


@requires_selector_loop
async def test_waiter_wakes_when_the_descriptor_becomes_readable(default_dimensions):
    """The whole point: sleep until there is data, then return promptly."""
    pty = PipePTY(default_dimensions)
    try:
        waiter = _PTYReadyWaiter(pty.readable_fd)
        loop = asyncio.get_running_loop()
        loop.call_later(0.02, pty.feed, b"hello")

        started = loop.time()
        await waiter.wait(2.0)
        elapsed = loop.time() - started

        assert elapsed < 1.0, "woke on the timeout rather than on the data"
        assert pty.read() == b"hello"
        waiter.close()
    finally:
        pty.close()


@requires_selector_loop
async def test_waiter_returns_on_timeout_when_nothing_arrives(default_dimensions):
    """An idle PTY must still hand control back, so a departed viewer is noticed."""
    pty = PipePTY(default_dimensions)
    try:
        waiter = _PTYReadyWaiter(pty.readable_fd)
        loop = asyncio.get_running_loop()

        started = loop.time()
        await waiter.wait(0.05)

        assert loop.time() - started >= 0.04
        waiter.close()
    finally:
        pty.close()


@requires_selector_loop
async def test_waiter_unregisters_the_reader_on_close(default_dimensions):
    """A reader left on a closed descriptor would fire forever."""
    pty = PipePTY(default_dimensions)
    try:
        waiter = _PTYReadyWaiter(pty.readable_fd)
        await waiter.wait(0.01)
        waiter.close()

        assert not asyncio.get_running_loop().remove_reader(pty.readable_fd), (
            "a reader was still registered after close()"
        )
    finally:
        pty.close()


async def test_read_loop_delivers_output_through_the_readiness_path(
    sample_session, default_dimensions
):
    """End to end: a PTY with a descriptor is served without polling it."""
    pty = PipePTY(default_dimensions)
    sample_session.pty_handle = pty
    service = TerminalService()
    connection = FakeConnection()
    session_id = str(sample_session.id)
    service._register_connection(session_id, connection)

    loop = asyncio.get_running_loop()
    loop.call_later(0.02, pty.feed, b"from the pipe")
    loop.call_later(0.30, pty.kill)

    try:
        await asyncio.wait_for(
            service._read_pty_broadcast_loop(sample_session, session_id), timeout=5.0
        )
    finally:
        pty.close()

    assert b"from the pipe" in b"".join(connection.output)


async def test_pty_without_a_descriptor_falls_back_to_polling(sample_session):
    """pywinpty and the test doubles expose no fd and must keep the poll path."""
    assert getattr(sample_session.pty_handle, "readable_fd", None) is None
    assert _make_ready_waiter(sample_session) is None


async def test_loop_that_cannot_watch_descriptors_falls_back_to_polling(
    sample_session, default_dimensions, monkeypatch
):
    """Regression: a Proactor loop raises from add_reader.

    The probe belongs in the waiter's constructor, where _make_ready_waiter can
    turn it into a fallback. Raised later, from wait(), the same error surfaces
    inside the read loop and kills the session instead.
    """
    pty = PipePTY(default_dimensions)
    sample_session.pty_handle = pty

    def unsupported(*args, **kwargs):
        raise NotImplementedError("this event loop cannot watch descriptors")

    monkeypatch.setattr(asyncio.get_running_loop(), "add_reader", unsupported)
    try:
        assert _make_ready_waiter(sample_session) is None
    finally:
        pty.close()
