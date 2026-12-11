"""Output buffer entity for session reconnection."""

import re
from collections import deque
from dataclasses import dataclass, field

OUTPUT_BUFFER_MAX_BYTES = 1_000_000
CLEAR_SCREEN_SEQUENCE = b"\x1b[2J"
ALT_SCREEN_MODES = (b"47", b"1047", b"1049")
ALT_SCREEN_ENTER = tuple(b"\x1b[?" + mode + b"h" for mode in ALT_SCREEN_MODES)
ALT_SCREEN_EXIT = tuple(b"\x1b[?" + mode + b"l" for mode in ALT_SCREEN_MODES)
MOUSE_PROTOCOLS = (b"9", b"1000", b"1002", b"1003")
MOUSE_ENCODINGS = (b"1006", b"1016")
REPLAY_MODES = frozenset(ALT_SCREEN_MODES + MOUSE_PROTOCOLS + MOUSE_ENCODINGS)

# A PTY read can end midway through a control. Retain an incomplete suffix so
# the next read can finish it, with a bound independent of session output size.
REPLAY_CONTROL = re.compile(
    rb"\x1b(?:\[\?([\d;]{1,128})([hl])|\[2J|c|(?P<partial>(?:\[(?:2|\?[\d;]{0,128})?)?)\Z)"
)


@dataclass
class OutputBuffer:
    """Bounded screen history plus the input modes needed to replay it."""

    max_bytes: int = OUTPUT_BUFFER_MAX_BYTES
    _buffer: deque[bytes] = field(default_factory=deque)
    _size: int = 0
    _normal_snapshot: tuple[deque[bytes], int] | None = None
    _screen_mode: bytes = b""
    _mouse_protocol: bytes = b""
    _mouse_encoding: bytes = b""
    _reset: bytes = b""
    _partial: bytes = b""

    @property
    def size(self) -> int:
        return self._size

    @property
    def is_empty(self) -> bool:
        """Whether the screen history contains any bytes."""
        return self._size == 0

    @property
    def in_alt_screen(self) -> bool:
        return self._normal_snapshot is not None

    def _append(self, data: bytes) -> None:
        if not data:
            return
        self._buffer.append(data)
        self._size += len(data)
        while self._size > self.max_bytes and self._buffer:
            removed = self._buffer.popleft()
            self._size -= len(removed)

    def _set_mode(self, mode: bytes, action: bytes) -> None:
        sequence = b"\x1b[?" + mode + action
        if mode in MOUSE_PROTOCOLS:
            self._mouse_protocol = sequence
        elif mode in MOUSE_ENCODINGS:
            self._mouse_encoding = sequence
        elif mode in ALT_SCREEN_MODES:
            if action == b"h" and self._normal_snapshot is None:
                self._normal_snapshot = (self._buffer, self._size)
                self._buffer, self._size = deque(), 0
            elif action == b"l" and self._normal_snapshot is not None:
                self._buffer, self._size = self._normal_snapshot
                self._normal_snapshot = None
            self._screen_mode = sequence
        else:
            # Preserve other parameters in a combined DECSET/DECRST.
            self._append(sequence)

    def add(self, data: bytes) -> None:
        """Keep screen changes in wire order, even across PTY read boundaries."""
        if self._partial:
            data = self._partial + data
            self._partial = b""
        start = 0
        for match in REPLAY_CONTROL.finditer(data):
            params, action, partial = match.groups()
            modes = params.split(b";") if params is not None else []
            if modes and REPLAY_MODES.isdisjoint(modes):
                continue  # Keep unrelated controls verbatim with the surrounding text.
            self._append(data[start : match.start()])
            start = match.end()
            if partial is not None:
                self._partial = match[0]
            elif modes:
                for mode in modes:
                    self._set_mode(mode, action)
            elif match[0] == CLEAR_SCREEN_SEQUENCE:
                self._buffer.clear()
                self._size = 0
            else:  # RIS resets both screens and mouse reporting.
                self.clear()
                self._reset = match[0]
        self._append(data[start:])

    def get_all(self) -> bytes:
        """Restore terminal modes before drawing the retained screen."""
        return b"".join(
            (
                self._reset,
                self._screen_mode,
                self._mouse_protocol,
                self._mouse_encoding,
                *self._buffer,
                self._partial,
            )
        )

    def clear(self) -> None:
        self._buffer.clear()
        self._size = 0
        self._normal_snapshot = None
        self._screen_mode = self._mouse_protocol = self._mouse_encoding = b""
        self._partial = self._reset = b""
