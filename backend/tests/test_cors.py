"""Tests for the sidecar CORS policy.

A packaged Electron renderer loads via loadFile, and Chromium sends
`Origin: null` (or bare `file://`) for file: pages. The CORS allowlist must
accept those alongside the dev localhost origins, while still rejecting
arbitrary web origins — the bearer token is the real gate, but the allowlist
is defense-in-depth for the loopback port.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from opennetops_backend import main


TOKEN = "test-sidecar-token"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    return TestClient(main.app)


def _preflight(client: TestClient, origin: str):
    return client.options(
        "/vendors",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization",
        },
    )


def test_preflight_null_origin_allowed(client):
    resp = _preflight(client, "null")
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == "null"


def test_preflight_file_origin_allowed(client):
    resp = _preflight(client, "file://")
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == "file://"


def test_actual_request_null_origin(client):
    resp = client.get(
        "/vendors",
        headers={"Origin": "null", "Authorization": f"Bearer {TOKEN}"},
    )
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == "null"


def test_preflight_dev_origin_still_allowed(client):
    resp = _preflight(client, "http://localhost:5173")
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == "http://localhost:5173"


def test_preflight_foreign_origin_rejected(client):
    resp = _preflight(client, "https://evil.example")
    assert resp.status_code != 200
    assert "access-control-allow-origin" not in resp.headers
