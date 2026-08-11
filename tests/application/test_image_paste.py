"""Receiving a pasted image over the data-plane WebSocket.

Terminal input is capped at a few kilobytes, so an image arrives in chunks and
is reassembled here. That makes this a place where a client can ask the server
to hold data and write a file, so most of these tests are about the limits
rather than the happy path.
"""

import base64
import threading

import pytest

from porterminal.application.services import TerminalService
from porterminal.application.services.terminal_service import MAX_PASTED_IMAGE_BYTES
from porterminal.infrastructure.paste_store import PasteImageStore

PNG = b"\x89PNG\r\n\x1a\n" + b"pretend this is pixel data"


class RecordingConnection:
    """Connection double that keeps what the server said back."""

    def __init__(self) -> None:
        self.messages: list[dict] = []
        self.output: list[bytes] = []

    async def send_message(self, message: dict) -> None:
        self.messages.append(message)

    async def send_output(self, data: bytes) -> None:
        self.output.append(data)

    async def receive(self) -> dict | bytes:
        return {}

    async def close(self, code: int = 1000, reason: str = "") -> None:
        pass

    def is_connected(self) -> bool:
        return True

    def replies(self, kind: str) -> list[dict]:
        return [m for m in self.messages if m.get("type") == kind]


@pytest.fixture
def service(tmp_path):
    return TerminalService(paste_image_store=PasteImageStore(tmp_path / "pastes"))


def chunks_of(data: bytes, size: int = 8) -> list[str]:
    return [
        base64.b64encode(data[i : i + size]).decode() for i in range(0, len(data), size)
    ]


async def upload(service, session, connection, data: bytes, upload_id: str = "u1"):
    """Drive a whole paste through the protocol."""
    await service._handle_json_message(
        session,
        {"type": "paste_image_begin", "id": upload_id, "size": len(data)},
        connection,
    )
    for piece in chunks_of(data):
        await service._handle_json_message(
            session,
            {"type": "paste_image_chunk", "id": upload_id, "data": piece},
            connection,
        )
    await service._handle_json_message(
        session, {"type": "paste_image_end", "id": upload_id}, connection
    )


async def test_a_pasted_image_is_stored_and_its_path_returned(service, sample_session, tmp_path):
    connection = RecordingConnection()

    await upload(service, sample_session, connection, PNG)

    saved = connection.replies("paste_image_saved")
    assert len(saved) == 1
    path = tmp_path / "pastes" / saved[0]["path"].rsplit("/", 1)[-1]
    assert path.read_bytes() == PNG


async def test_data_that_is_not_an_image_is_refused(service, sample_session, tmp_path):
    """Otherwise this is a way to write an arbitrary file to the machine."""
    connection = RecordingConnection()

    await upload(service, sample_session, connection, b"#!/bin/sh\nrm -rf /\n")

    assert connection.replies("paste_image_saved") == []
    assert connection.replies("paste_image_failed")
    assert not any((tmp_path / "pastes").glob("*")) if (tmp_path / "pastes").exists() else True


async def test_more_data_than_declared_is_refused(service, sample_session):
    connection = RecordingConnection()
    await service._handle_json_message(
        sample_session,
        {"type": "paste_image_begin", "id": "u1", "size": 8},
        connection,
    )

    await service._handle_json_message(
        sample_session,
        {"type": "paste_image_chunk", "id": "u1", "data": base64.b64encode(b"x" * 64).decode()},
        connection,
    )

    assert connection.replies("paste_image_failed")


async def test_an_oversized_declaration_never_starts(service, sample_session):
    connection = RecordingConnection()

    await service._handle_json_message(
        sample_session,
        {"type": "paste_image_begin", "id": "u1", "size": MAX_PASTED_IMAGE_BYTES + 1},
        connection,
    )
    await service._handle_json_message(
        sample_session,
        {"type": "paste_image_chunk", "id": "u1", "data": base64.b64encode(PNG).decode()},
        connection,
    )
    await service._handle_json_message(
        sample_session, {"type": "paste_image_end", "id": "u1"}, connection
    )

    assert connection.replies("paste_image_saved") == []


async def test_chunks_that_are_not_base64_are_refused(service, sample_session):
    connection = RecordingConnection()
    await service._handle_json_message(
        sample_session, {"type": "paste_image_begin", "id": "u1", "size": 32}, connection
    )

    await service._handle_json_message(
        sample_session,
        {"type": "paste_image_chunk", "id": "u1", "data": "not base64 !!!"},
        connection,
    )

    assert connection.replies("paste_image_failed")


async def test_chunks_from_a_different_upload_are_ignored(service, sample_session):
    """Stale chunks from an abandoned paste must not contaminate the next one."""
    connection = RecordingConnection()
    await service._handle_json_message(
        sample_session, {"type": "paste_image_begin", "id": "current", "size": len(PNG)}, connection
    )

    for piece in chunks_of(PNG):
        await service._handle_json_message(
            sample_session,
            {"type": "paste_image_chunk", "id": "current", "data": piece},
            connection,
        )
    await service._handle_json_message(
        sample_session,
        {"type": "paste_image_chunk", "id": "stale", "data": base64.b64encode(b"XXXX").decode()},
        connection,
    )
    await service._handle_json_message(
        sample_session, {"type": "paste_image_end", "id": "current"}, connection
    )

    saved = connection.replies("paste_image_saved")
    assert len(saved) == 1
    assert open(saved[0]["path"], "rb").read() == PNG


async def test_finishing_an_upload_that_never_began_does_nothing(service, sample_session):
    connection = RecordingConnection()

    await service._handle_json_message(
        sample_session, {"type": "paste_image_end", "id": "u1"}, connection
    )

    assert connection.replies("paste_image_saved") == []


async def test_a_disconnect_drops_a_half_received_image(service, sample_session):
    """An abandoned paste must not keep its bytes until the process exits."""
    connection = RecordingConnection()
    session_id = str(sample_session.id)
    service._register_connection(session_id, connection)
    await service._handle_json_message(
        sample_session, {"type": "paste_image_begin", "id": "u1", "size": len(PNG)}, connection
    )
    await service._handle_json_message(
        sample_session,
        {"type": "paste_image_chunk", "id": "u1", "data": chunks_of(PNG)[0]},
        connection,
    )
    assert connection in service._image_uploads

    service._unregister_connection(session_id, connection)

    assert connection not in service._image_uploads


async def test_a_second_paste_replaces_an_unfinished_one(service, sample_session):
    connection = RecordingConnection()
    await service._handle_json_message(
        sample_session, {"type": "paste_image_begin", "id": "first", "size": 999}, connection
    )
    await service._handle_json_message(
        sample_session,
        {"type": "paste_image_chunk", "id": "first", "data": base64.b64encode(b"junk").decode()},
        connection,
    )

    await upload(service, sample_session, connection, PNG, upload_id="second")

    saved = connection.replies("paste_image_saved")
    assert len(saved) == 1
    assert open(saved[0]["path"], "rb").read() == PNG


async def test_paste_is_inert_when_no_store_is_configured(sample_session):
    """Nothing should blow up if the feature is not wired in."""
    service = TerminalService()
    connection = RecordingConnection()

    await upload(service, sample_session, connection, PNG)

    assert connection.replies("paste_image_saved") == []


async def test_the_file_write_happens_off_the_event_loop(service, sample_session):
    """Writing a multi-megabyte paste must not stall terminal I/O.

    Asserts where the write runs rather than timing the loop: a timing test here
    measured this driver pushing chunks in a tight synchronous loop, which is
    not how a real client arrives, and reported a stall that does not exist.
    """
    loop_thread = threading.get_ident()
    write_thread: list[int] = []
    store = service._paste_image_store
    original_save = store.save

    def spy(data: bytes):
        write_thread.append(threading.get_ident())
        return original_save(data)

    store.save = spy
    connection = RecordingConnection()

    await upload(service, sample_session, connection, PNG)

    assert connection.replies("paste_image_saved")
    assert write_thread and write_thread[0] != loop_thread
