"""Tests for Zellij client detection: session, grid, liveness and detach."""

import signal
import socket
import sys
from pathlib import Path

import pytest

from porterminal.domain import TerminalDimensions
from porterminal.infrastructure.zellij import NativeZellijClientDetector

# The detector reads procfs and Unix socket state and deliberately answers
# "nothing found" anywhere else — see the guards in zellij.py. Tests that assert
# it *finds* something therefore only mean anything on Linux; run elsewhere they
# fail for the one reason the code is explicitly designed to produce.
requires_linux = pytest.mark.skipif(
    not sys.platform.startswith("linux"),
    reason="Zellij client detection is implemented for Linux only",
)


def _add_process(
    proc_root: Path,
    pid: int,
    parent_pid: int,
    arguments: list[str],
) -> None:
    process_dir = proc_root / str(pid)
    process_dir.mkdir()
    (process_dir / "cmdline").write_bytes(b"\0".join(arg.encode() for arg in arguments) + b"\0")
    (process_dir / "stat").write_text(f"{pid} ({Path(arguments[0]).name}) S {parent_pid} 0 0 0 0\n")


SESSION_SOCKET = "/run/user/1000/zellij/contract_version_1/work"


def _socket_dir(tmp_path: Path, *session_names: str) -> Path:
    """A stand-in for Zellij's runtime directory, one real socket per session.

    `refresh()` uses this directory to decide whether any Zellij session exists
    at all, so tests must supply their own rather than reading the host's.

    Where a Unix socket cannot be created — Windows has no `AF_UNIX`, and macOS
    caps the path at ~104 characters, which a pytest tmp_path can exceed — point
    at a directory that does not exist. The detector then reports "cannot tell"
    and performs the full scan, which is the behaviour these tests assert on
    anyway, so they stay meaningful on every platform.
    """
    if not hasattr(socket, "AF_UNIX"):
        return tmp_path / "undiscoverable"

    base = tmp_path / "sockets" / "contract_version_1"
    base.mkdir(parents=True)
    for name in session_names:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            sock.bind(str(base / name))
        except OSError:
            return tmp_path / "undiscoverable"
        finally:
            sock.close()
    return base.parent


def _socket_pair(
    session_path: str,
    client_pid: int,
    server_pid: int,
    server_cookie: str,
    client_cookie: str,
) -> list[tuple[str, str, str, set[int]]]:
    """The two `ss -xp` rows one connected Zellij client produces.

    The server side carries the session socket path; the client holds an unnamed
    socket peered to it. Matching those peers is how a client is attributed to a
    session.
    """
    return [
        (session_path, server_cookie, client_cookie, {server_pid}),
        ("*", client_cookie, server_cookie, {client_pid}),
    ]


@requires_linux
def test_native_client_sizes_exclude_porterminal_owned_clients(tmp_path, monkeypatch):
    """Only clients we do not own may cap the shared grid.

    Our own tab's winsize is whatever we last pinned it to, so counting it would
    let the browser cap itself and never grow again.
    """
    proc_root = tmp_path / "proc"
    proc_root.mkdir()
    _add_process(proc_root, 100, 1, ["python", "-m", "porterminal"])
    _add_process(proc_root, 200, 100, ["bash"])
    _add_process(proc_root, 201, 200, ["zellij", "attach", "work"])  # ours
    _add_process(proc_root, 300, 1, ["bash"])
    _add_process(proc_root, 301, 300, ["zellij", "attach", "work"])  # a real terminal
    _add_process(proc_root, 400, 1, ["zellij", "--server", SESSION_SOCKET])

    rows = _socket_pair(SESSION_SOCKET, 201, 400, "10", "11") + _socket_pair(
        SESSION_SOCKET, 301, 400, "20", "21"
    )
    detector = NativeZellijClientDetector(proc_root=proc_root, server_pid=100)
    monkeypatch.setattr(detector, "_scan_ss_unix", lambda: rows)
    monkeypatch.setattr(
        detector,
        "_read_terminal_dimensions",
        {
            201: TerminalDimensions(cols=70, rows=20),
            301: TerminalDimensions(cols=140, rows=50),
        }.get,
    )

    assert detector.native_client_sizes("work") == [TerminalDimensions(cols=140, rows=50)]
    # Scoped by socket, so a client on another session never leaks in.
    assert detector.native_client_sizes("other") == []
    # The session a PTY joined is resolved from its client's socket, not from the
    # command that was typed - prefixes and indirect launches resolve alike.
    assert detector.zellij_session_under_pty(300) == "work"
    assert detector.zellij_session_under_pty(999) is None
    assert detector.has_descendant_client(200)
    assert not detector.has_descendant_client(999)


def test_no_native_client_leaves_sizing_to_the_browser(tmp_path, monkeypatch):
    """With only our own client attached there is nothing to cap the grid."""
    proc_root = tmp_path / "proc"
    proc_root.mkdir()
    _add_process(proc_root, 100, 1, ["python", "-m", "porterminal"])
    _add_process(proc_root, 200, 100, ["bash"])
    _add_process(proc_root, 201, 200, ["zellij", "attach", "work"])
    _add_process(proc_root, 400, 1, ["zellij", "--server", SESSION_SOCKET])

    detector = NativeZellijClientDetector(proc_root=proc_root, server_pid=100)
    monkeypatch.setattr(
        detector,
        "_scan_ss_unix",
        lambda: _socket_pair(SESSION_SOCKET, 201, 400, "10", "11"),
    )
    monkeypatch.setattr(
        detector,
        "_read_terminal_dimensions",
        lambda _pid: TerminalDimensions(cols=155, rows=42),
    )

    assert detector.native_client_sizes("work") == []


@requires_linux
def test_detach_signals_only_the_client_under_that_pty(tmp_path, monkeypatch):
    proc_root = tmp_path / "proc"
    proc_root.mkdir()
    _add_process(proc_root, 300, 1, ["bash"])
    _add_process(proc_root, 301, 300, ["zellij", "attach", "work"])
    _add_process(proc_root, 400, 1, ["zellij", "--server", SESSION_SOCKET])

    detector = NativeZellijClientDetector(proc_root=proc_root, server_pid=100)
    signalled: list[tuple[int, int]] = []
    monkeypatch.setattr(
        "porterminal.infrastructure.zellij.os.kill",
        lambda pid, sig: signalled.append((pid, sig)),
    )

    assert detector.detach_client(300) is True
    # The client, never the server - the session and its panes must survive.
    assert signalled == [(301, signal.SIGTERM)]

    signalled.clear()
    assert detector.detach_client(999) is False
    assert signalled == []


def _count_process_scans(detector, monkeypatch) -> list[int]:
    """Record every real /proc walk the detector performs."""
    scans: list[int] = []
    original = detector._scan_processes

    def counting_scan():
        scans.append(1)
        return original()

    monkeypatch.setattr(detector, "_scan_processes", counting_scan)
    return scans


def test_one_refresh_serves_every_query_in_the_snapshot_window(tmp_path, monkeypatch):
    """A reconciliation pass asks many overlapping questions about one moment.

    Each answer used to re-walk /proc (and re-run ``ss``), so cost scaled with the
    number of attached tabs. After ``refresh()`` they must all read one snapshot.
    """
    proc_root = tmp_path / "proc"
    proc_root.mkdir()
    _add_process(proc_root, 300, 1, ["bash"])
    _add_process(proc_root, 301, 300, ["zellij", "attach", "work"])

    detector = NativeZellijClientDetector(
        proc_root=proc_root,
        server_pid=100,
        socket_dirs=[_socket_dir(tmp_path, "work")],
    )
    scans = _count_process_scans(detector, monkeypatch)
    monkeypatch.setattr(detector, "_scan_ss_unix", lambda: [])

    detector.refresh()
    for _ in range(5):
        detector.has_descendant_client(300)
        detector.pty_zellij_client_pid(300)

    assert scans == [1]


@requires_linux
def test_zero_ttl_disables_the_snapshot_cache(tmp_path, monkeypatch):
    """Tests that mutate /proc between queries need the cache out of the way."""
    proc_root = tmp_path / "proc"
    proc_root.mkdir()
    _add_process(proc_root, 300, 1, ["bash"])

    detector = NativeZellijClientDetector(proc_root=proc_root, server_pid=100, snapshot_ttl=0)
    scans = _count_process_scans(detector, monkeypatch)

    for _ in range(3):
        detector.has_descendant_client(300)

    assert len(scans) == 3


def test_refresh_skips_the_socket_scan_when_no_zellij_client_is_running(
    tmp_path,
    monkeypatch,
):
    """`ss -xp` is the expensive half; it cannot change any answer with no client."""
    proc_root = tmp_path / "proc"
    proc_root.mkdir()
    _add_process(proc_root, 300, 1, ["bash"])

    detector = NativeZellijClientDetector(
        proc_root=proc_root,
        server_pid=100,
        socket_dirs=[_socket_dir(tmp_path, "work")],
    )
    ss_scans: list[int] = []
    monkeypatch.setattr(detector, "_scan_ss_unix", lambda: ss_scans.append(1) or [])

    detector.refresh()
    assert ss_scans == []

    _add_process(proc_root, 301, 300, ["zellij", "attach", "work"])
    detector._process_cache = None  # force a re-scan; the client now exists
    detector.refresh()
    assert ss_scans == [1]


def test_refresh_skips_every_scan_when_no_zellij_session_exists(tmp_path, monkeypatch):
    """The attach sweep runs for as long as a tab is open, so a machine with no
    Zellij session at all must not pay for a /proc walk every tick."""
    proc_root = tmp_path / "proc"
    proc_root.mkdir()
    _add_process(proc_root, 300, 1, ["bash"])

    empty = tmp_path / "sockets"
    empty.mkdir()
    detector = NativeZellijClientDetector(proc_root=proc_root, server_pid=100, socket_dirs=[empty])
    scans = _count_process_scans(detector, monkeypatch)

    detector.refresh()

    assert scans == []
    assert detector.pty_zellij_client_pid(300) is None


def test_refresh_still_scans_when_the_socket_directory_is_unknown(tmp_path, monkeypatch):
    """An undiscoverable runtime directory must fail OPEN.

    Treating "cannot tell" as "no Zellij" would silently disable attach
    detection; the only cost of guessing the other way is the scan itself.
    """
    proc_root = tmp_path / "proc"
    proc_root.mkdir()
    _add_process(proc_root, 300, 1, ["bash"])

    detector = NativeZellijClientDetector(
        proc_root=proc_root,
        server_pid=100,
        socket_dirs=[tmp_path / "does-not-exist"],
    )
    scans = _count_process_scans(detector, monkeypatch)

    detector.refresh()

    assert scans == [1]
