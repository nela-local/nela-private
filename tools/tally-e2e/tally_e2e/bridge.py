from __future__ import annotations

import asyncio
import json
import threading
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs, urlparse


@dataclass
class BridgeState:
    app_ws: Any | None = None
    connected_event: asyncio.Event = field(default_factory=asyncio.Event)
    pending: dict[str, asyncio.Future] = field(default_factory=dict)
    req_counter: int = 0


def _ws_role(ws: Any) -> str:
    """
    Determine whether an incoming WebSocket is the Tauri desktop app (`app`)
    or an external RPC driver such as Playwright (`driver`).
    """
    raw_path = ""
    # websockets >=13 exposes `ws.request.path`; older versions expose `ws.path`.
    req = getattr(ws, "request", None)
    if req is not None and getattr(req, "path", None):
        raw_path = str(req.path)
    elif getattr(ws, "path", None):
        raw_path = str(ws.path)
    if raw_path:
        qs = parse_qs(urlparse(raw_path).query)
        roles = qs.get("role") or []
        if roles:
            return roles[0].strip().lower()
    return "app"


class E2EBridgeServer:
    """
    WebSocket control plane.
    - Desktop app connects with `?role=app` (default) and serves `window.__NELA_E2E__`.
    - External test drivers (e.g. Playwright) connect with `?role=driver`; their
      `{id, method, params}` requests are proxied to `app_ws` without clobbering it.
    """

    def __init__(self, host: str, port: int):
        self.host = host
        self.port = port
        self._loop: asyncio.AbstractEventLoop | None = None
        self._thread: threading.Thread | None = None
        self._state = BridgeState()
        self._server = None

    def start(self) -> None:
        ready = threading.Event()
        err: list[BaseException] = []

        def run() -> None:
            try:
                loop = asyncio.new_event_loop()
                asyncio.set_event_loop(loop)
                self._loop = loop
                loop.run_until_complete(self._serve())
                ready.set()
                loop.run_forever()
            except BaseException as e:
                err.append(e)
                ready.set()

        self._thread = threading.Thread(target=run, name="nela-e2e-bridge", daemon=True)
        self._thread.start()
        if not ready.wait(timeout=15):
            raise TimeoutError("E2E bridge failed to start")
        if err:
            raise err[0]

    async def _call_app(
        self,
        method: str,
        params: dict[str, Any] | None = None,
        timeout: float = 180.0,
    ) -> dict[str, Any]:
        params = params or {}
        if not self._state.app_ws:
            await asyncio.wait_for(self._state.connected_event.wait(), timeout)
        assert self._state.app_ws is not None
        self._state.req_counter += 1
        req_id = f"srv-{self._state.req_counter}"
        loop = asyncio.get_running_loop()
        fut: asyncio.Future = loop.create_future()
        self._state.pending[req_id] = fut
        payload = {"id": req_id, "method": method, "params": params}
        await self._state.app_ws.send(json.dumps(payload))
        try:
            resp = await asyncio.wait_for(fut, timeout)
        finally:
            self._state.pending.pop(req_id, None)
        if resp.get("ok") is False:
            raise RuntimeError(resp.get("error") or f"{method} failed")
        return resp.get("result") or {}

    async def _serve(self) -> None:
        from websockets.server import serve

        async def handle_app(ws: Any) -> None:
            self._state.app_ws = ws
            self._state.connected_event.set()
            try:
                async for raw in ws:
                    try:
                        msg = json.loads(raw)
                    except json.JSONDecodeError:
                        continue
                    req_id = msg.get("id")
                    if req_id is None:
                        continue
                    fut = self._state.pending.pop(str(req_id), None)
                    if fut and not fut.done():
                        fut.set_result(msg)
            finally:
                if self._state.app_ws is ws:
                    self._state.app_ws = None
                    self._state.connected_event = asyncio.Event()

        async def handle_driver(ws: Any) -> None:
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                drv_id = msg.get("id")
                method = msg.get("method")
                params = msg.get("params") or {}
                if drv_id is None or not method:
                    continue
                try:
                    result = await self._call_app(str(method), params, timeout=240.0)
                    await ws.send(json.dumps({"id": drv_id, "ok": True, "result": result}))
                except Exception as e:
                    await ws.send(
                        json.dumps({"id": drv_id, "ok": False, "error": str(e)})
                    )

        async def handler(ws: Any) -> None:
            if _ws_role(ws) == "driver":
                await handle_driver(ws)
            else:
                await handle_app(ws)

        self._server = await serve(handler, self.host, self.port)

    def stop(self) -> None:
        if self._loop and self._server:
            async def _close() -> None:
                self._server.close()
                await self._server.wait_closed()
                self._loop.stop()

            asyncio.run_coroutine_threadsafe(_close(), self._loop)
        if self._thread:
            self._thread.join(timeout=5)

    def wait_app(self, timeout: float = 180.0) -> None:
        assert self._loop
        fut = asyncio.run_coroutine_threadsafe(
            asyncio.wait_for(self._state.connected_event.wait(), timeout),
            self._loop,
        )
        fut.result()

    def call(
        self,
        method: str,
        params: dict[str, Any] | None = None,
        timeout: float = 180.0,
    ) -> dict[str, Any]:
        assert self._loop
        return asyncio.run_coroutine_threadsafe(
            self._call_app(method, params, timeout=timeout),
            self._loop,
        ).result(timeout=timeout + 5)

    def ping(self, timeout: float = 30.0) -> dict[str, Any]:
        return self.call("ping", timeout=timeout)
