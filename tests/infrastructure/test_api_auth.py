"""Tests for the token that guards the HTTP API.

The password protected the WebSockets and nothing else, so every /api route was
open to anyone who could reach the port — including the ones that plant a
toolbar button, disable the password requirement, or stop the server.
"""

import bcrypt
import pytest

from porterminal.infrastructure.api_auth import ApiTokenStore, path_requires_token

PASSWORD = "correct horse battery staple"


@pytest.fixture
def store():
    return ApiTokenStore(bcrypt.hashpw(PASSWORD.encode(), bcrypt.gensalt()))


@pytest.mark.parametrize(
    "path",
    [
        "/api/config",
        "/api/tabs",
        "/api/settings",
        "/api/buttons",
        "/api/buttons/some-label",
        "/api/password",
        "/api/password/require",
        "/api/config/reload",
        "/api/shutdown",
    ],
)
def test_api_routes_are_behind_the_token(path):
    assert path_requires_token(path)


@pytest.mark.parametrize(
    "path",
    [
        "/",              # the page has to load before anyone can log in
        "/health",        # probes must not need a credential
        "/api/auth",      # this is where the token comes from
        "/static/assets/app.js",
        "/favicon.ico",
    ],
)
def test_these_stay_open(path):
    assert not path_requires_token(path)


async def test_the_right_password_yields_a_working_token(store):
    token = await store.issue(PASSWORD)

    assert token
    assert len(token) >= 32
    assert store.accepts(token)


async def test_a_wrong_password_yields_nothing(store):
    assert await store.issue("wrong") is None


async def test_nothing_is_accepted_without_a_token(store):
    assert not store.accepts(None)
    assert not store.accepts("")


async def test_a_token_that_was_never_issued_is_refused(store):
    await store.issue(PASSWORD)

    assert not store.accepts("a" * 43)


async def test_a_near_miss_is_refused(store):
    """Guards against a comparison that stops at the first wrong character."""
    token = await store.issue(PASSWORD)

    assert not store.accepts(token[:-1])
    assert not store.accepts(token + "x")
    assert not store.accepts(token[:-1] + ("y" if token[-1] != "y" else "z"))


async def test_several_clients_can_hold_their_own_tokens(store):
    first = await store.issue(PASSWORD)
    second = await store.issue(PASSWORD)

    assert first != second
    assert store.accepts(first)
    assert store.accepts(second)


async def test_revoking_invalidates_everything(store):
    token = await store.issue(PASSWORD)

    store.revoke_all()

    assert not store.accepts(token)


async def test_an_instance_with_no_password_stays_open():
    """Running without a password is a legitimate local setup, not a mistake."""
    store = ApiTokenStore(None)

    assert not store.required
    assert store.accepts(None)
    assert store.accepts("anything at all")
    assert await store.issue("anything") is None
