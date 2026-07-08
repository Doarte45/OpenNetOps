"""Tests for the /v1/chat/completions LLM proxy.

The proxy exists so the renderer never holds the provider API key: it accepts
the sidecar bearer token (validated by `_auth`), then injects the OpenRouter
key that the Electron main process pushed via POST /config/openrouter-key
before forwarding upstream. The key is held in memory only — it is NOT read
from the environment. These tests stub the upstream httpx client so no network
is touched.
"""

from __future__ import annotations

import httpx
import pytest
from fastapi.testclient import TestClient

from opennetops_backend import main


TOKEN = "test-sidecar-token"


class FakeUpstreamResponse:
    def __init__(self, status_code: int, headers: dict, chunks: list[bytes]):
        self.status_code = status_code
        self.headers = headers
        self._chunks = chunks

    async def aiter_bytes(self):
        for c in self._chunks:
            yield c

    async def aclose(self):
        pass


class FakeAsyncClient:
    """Captures the outbound request so tests can assert on injected headers."""

    captured: dict = {}

    def __init__(self, *args, **kwargs):
        pass

    def build_request(self, method, url, content=None, headers=None):
        FakeAsyncClient.captured = {
            "method": method,
            "url": url,
            "content": content,
            "headers": headers,
        }
        return object()

    async def send(self, request, stream=False):
        return FakeUpstreamResponse(
            200, {"content-type": "text/event-stream"}, [b"data: hi\n\n"]
        )

    async def aclose(self):
        pass


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    monkeypatch.setattr(main, "_OPENROUTER_KEY", None)
    FakeAsyncClient.captured = {}
    return TestClient(main.app)


def _push_key(client: TestClient, key: str | None) -> dict:
    resp = client.post(
        "/config/openrouter-key",
        json={"key": key},
        headers={"Authorization": f"Bearer {TOKEN}"},
    )
    assert resp.status_code == 200
    return resp.json()


def test_rejects_request_without_token(client):
    resp = client.post("/v1/chat/completions", json={"model": "x", "messages": []})
    assert resp.status_code == 401


def test_503_when_provider_key_unset(client):
    resp = client.post(
        "/v1/chat/completions",
        json={"model": "x", "messages": []},
        headers={"Authorization": f"Bearer {TOKEN}"},
    )
    assert resp.status_code == 503


def test_env_var_is_ignored(client, monkeypatch):
    # The key must come from /config/openrouter-key, never the environment.
    monkeypatch.setenv("OPENROUTER_API_KEY", "env-key-should-be-ignored")
    resp = client.post(
        "/v1/chat/completions",
        json={"model": "x", "messages": []},
        headers={"Authorization": f"Bearer {TOKEN}"},
    )
    assert resp.status_code == 503


def test_set_and_clear_key(client):
    assert _push_key(client, "real-key") == {"hasKey": True}
    assert _push_key(client, None) == {"hasKey": False}
    assert _push_key(client, "  ") == {"hasKey": False}


def test_502_when_upstream_unreachable(client, monkeypatch):
    closed = []

    class FailingAsyncClient(FakeAsyncClient):
        async def send(self, request, stream=False):
            raise httpx.ConnectError("connection refused")

        async def aclose(self):
            closed.append(True)

    monkeypatch.setattr(main.httpx, "AsyncClient", FailingAsyncClient)
    _push_key(client, "real-key")

    resp = client.post(
        "/v1/chat/completions",
        json={"model": "x", "messages": []},
        headers={"Authorization": f"Bearer {TOKEN}"},
    )

    assert resp.status_code == 502
    assert resp.json()["detail"] == (
        "Could not reach OpenRouter — check your network connection."
    )
    assert closed == [True]


def test_injects_provider_key_and_streams_response(client, monkeypatch):
    monkeypatch.setattr(main.httpx, "AsyncClient", FakeAsyncClient)
    _push_key(client, "real-key")

    resp = client.post(
        "/v1/chat/completions",
        json={"model": "x", "messages": []},
        headers={"Authorization": f"Bearer {TOKEN}"},
    )

    assert resp.status_code == 200
    assert resp.text == "data: hi\n\n"
    # The renderer's token must be replaced by the real provider key upstream.
    sent_headers = FakeAsyncClient.captured["headers"]
    assert sent_headers["Authorization"] == "Bearer real-key"
    assert FakeAsyncClient.captured["url"] == main.OPENROUTER_CHAT_URL
