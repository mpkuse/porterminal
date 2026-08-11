"""Integration tests for the PATH-installable localhost launcher."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import bcrypt
import pytest
import yaml

PROJECT_ROOT = Path(__file__).resolve().parents[2]
LAUNCHER = PROJECT_ROOT / "run_on_localhost.sh"


@pytest.mark.skipif(
    sys.platform == "win32",
    reason="the launcher is a shell script, which Windows cannot execute",
)
def test_symlink_launcher_supports_managed_config_and_password_stdin(tmp_path: Path) -> None:
    command = tmp_path / "porterminal"
    command.symlink_to(LAUNCHER)
    config_path = tmp_path / "managed" / "porterminal.yaml"
    capture_path = tmp_path / "launch.txt"
    fake_uv = tmp_path / "uv"
    fake_uv.write_text(
        "#!/bin/sh\n"
        'if [ "$1" = "run" ] && [ "$2" = "python" ] && [ "$3" = "-" ]; then\n'
        "  shift 2\n"
        '  exec "$PORTERMINAL_TEST_PYTHON" "$@"\n'
        "fi\n"
        'if [ "${PORTERMINAL_LOCALHOST_PASSWORD+x}" = "x" ]; then\n'
        "  password_state=set\n"
        "else\n"
        "  password_state=unset\n"
        "fi\n"
        'printf "password_env=%s\\nargs=%s\\n" "$password_state" "$*" '
        '  > "$PORTERMINAL_TEST_CAPTURE"\n',
        encoding="utf-8",
    )
    fake_uv.chmod(0o755)

    environment = {
        **os.environ,
        "PORTERMINAL_CONFIG_PATH": str(config_path),
        "PORTERMINAL_UV_BIN": str(fake_uv),
        "PORTERMINAL_TEST_CAPTURE": str(capture_path),
        "PORTERMINAL_TEST_PYTHON": sys.executable,
    }
    completed = subprocess.run(
        [
            str(command),
            "--host",
            "127.0.0.1",
            "--port",
            "4555",
            "--password-stdin",
        ],
        input="managed-secret\n",
        check=False,
        capture_output=True,
        text=True,
        timeout=10,
        env=environment,
    )

    assert completed.returncode == 0, completed.stderr
    config = yaml.safe_load(config_path.read_text(encoding="utf-8"))
    assert config["server"] == {"host": "127.0.0.1", "port": 4555}
    assert config["security"]["require_password"] is True
    assert bcrypt.checkpw(
        b"managed-secret",
        config["security"]["password_hash"].encode(),
    )
    capture = capture_path.read_text(encoding="utf-8")
    assert "password_env=unset" in capture
    assert "args=run python -m porterminal --no-tunnel" in capture
