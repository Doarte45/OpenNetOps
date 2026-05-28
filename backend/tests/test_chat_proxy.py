"""Tests for the /v1/chat/completions LLM proxy.

The proxy exists so the renderer never holds the provider API key: it accepts
the sidecar bearer token (validated by `_auth`), then injects the real
OPENROUTER_API_KEY from the sidecar's own environment before forwarding
upstream. These tests stub the upstream httpx client so no network is touched.
"""

from __future__ import annotations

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
    FakeAsyncClient.captured = {}
    return TestClient(main.app)


def test_rejects_request_without_token(client, monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "real-key")
    resp = client.post("/v1/chat/completions", json={"model": "x", "messages": []})
    assert resp.status_code == 401


def test_503_when_provider_key_unset(client, monkeypatch):
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    resp = client.post(
        "/v1/chat/completions",
        json={"model": "x", "messages": []},
        headers={"Authorization": f"Bearer {TOKEN}"},
    )
    assert resp.status_code == 503


def test_injects_provider_key_and_streams_response(client, monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "real-key")
    monkeypatch.setattr(main.httpx, "AsyncClient", FakeAsyncClient)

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
