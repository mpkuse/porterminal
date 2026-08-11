"""Password protection for the HTTP API.

The password used to guard the WebSockets protected nothing over HTTP, so every
`/api` route was reachable by anyone who could open the port. On a machine
published to a tailnet that meant any device on it could read the config, plant
a toolbar button — which runs a shell command when tapped — turn the password
requirement off, or shut the server down.

Clients exchange the password for a token once and then present the token. Two
reasons for a token rather than the password on every call: the password
crosses the wire a single time, and bcrypt is deliberately slow, so verifying
it per request would make the API sluggish.

The token travels in a custom header. That choice also settles CSRF: a page on
another origin cannot set a custom header on a cross-site request without a
preflight this server never approves, whereas a cookie would have been attached
automatically and needed separate defences.
"""

from __future__ import annotations

import asyncio
import logging
import secrets

import bcrypt

logger = logging.getLogger(__name__)

TOKEN_HEADER = "x-porterminal-token"

# Paths that must stay reachable without a token: the page itself and its
# assets, the health probe, and the exchange that hands out tokens.
_OPEN_PREFIXES = ("/static/", "/assets/")
_OPEN_PATHS = frozenset({"/", "/health", "/api/auth", "/favicon.ico"})

# A wrong password costs a moment, so guessing over the network is slow. The
# WebSocket path shuts the server down after repeated failures; that is too
# blunt here, where an unauthenticated caller could use it to force the very
# denial of service this is meant to prevent.
_FAILED_ATTEMPT_DELAY_SECONDS = 1.0


class ApiTokenStore:
    """Tokens handed out in exchange for the password.

    Held in memory only: a restart invalidates every token, which is the
    behaviour you want from something protecting a shell.
    """

    def __init__(self, password_hash: bytes | None) -> None:
        self._password_hash = password_hash
        self._tokens: set[str] = set()

    @property
    def required(self) -> bool:
        """Whether callers have to present a token at all."""
        return self._password_hash is not None

    async def issue(self, password: str) -> str | None:
        """Exchange a password for a token, or None if it is wrong."""
        if self._password_hash is None:
            return None
        # bcrypt is CPU-bound by design; keep it off the event loop.
        ok = await asyncio.to_thread(
            bcrypt.checkpw, password.encode(), self._password_hash
        )
        if not ok:
            await asyncio.sleep(_FAILED_ATTEMPT_DELAY_SECONDS)
            return None
        token = secrets.token_urlsafe(32)
        self._tokens.add(token)
        return token

    def accepts(self, token: str | None) -> bool:
        if not self.required:
            return True
        if not token:
            return False
        # Constant-time comparison against each live token, so a caller cannot
        # learn a valid one a character at a time.
        return any(secrets.compare_digest(token, known) for known in self._tokens)

    def revoke_all(self) -> None:
        self._tokens.clear()


def path_requires_token(path: str) -> bool:
    """Whether a request path is behind the token."""
    if path in _OPEN_PATHS or path.startswith(_OPEN_PREFIXES):
        return False
    return path.startswith("/api/")
