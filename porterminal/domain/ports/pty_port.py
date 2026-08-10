"""PTY port - interface for PTY operations."""

from abc import ABC, abstractmethod

from ..values.terminal_dimensions import TerminalDimensions


class PTYPort(ABC):
    """Abstract interface for PTY operations.

    Infrastructure provides platform-specific implementations.
    """

    @abstractmethod
    def spawn(self) -> None:
        """Spawn the PTY process."""
        ...

    @abstractmethod
    def read(self, size: int = 4096) -> bytes:
        """Read from PTY (non-blocking).

        Returns empty bytes if no data available.
        """
        ...

    @abstractmethod
    def write(self, data: bytes) -> None:
        """Write to PTY."""
        ...

    @abstractmethod
    def resize(self, dimensions: TerminalDimensions) -> None:
        """Resize PTY to new dimensions."""
        ...

    @abstractmethod
    def is_alive(self) -> bool:
        """Check if PTY process is still running."""
        ...

    @abstractmethod
    def is_echo_enabled(self) -> bool:
        """Check if terminal echo is enabled."""
        ...

    @abstractmethod
    def get_working_directory(self) -> str | None:
        """Return the PTY shell's current working directory when available."""
        ...

    @property
    @abstractmethod
    def process_id(self) -> int | None:
        """Return the PTY shell process ID when available."""
        ...

    @property
    def readable_fd(self) -> int | None:
        """File descriptor that becomes readable when output is waiting.

        Optional capability. When present, the caller can wait on the descriptor
        instead of polling :meth:`read`. Implementations that cannot expose one
        (pywinpty on Windows, test fakes) return ``None`` and are polled as
        before.
        """
        return None

    @abstractmethod
    def close(self) -> None:
        """Close PTY and cleanup resources."""
        ...

    @property
    @abstractmethod
    def dimensions(self) -> TerminalDimensions:
        """Get current terminal dimensions."""
        ...
