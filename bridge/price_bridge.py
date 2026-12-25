#!/usr/bin/env python3
"""
Lightweight local Bridge API for Honar Rangi Branch 2 Dasht Price Checker PWA.
- Zero external frameworks required (stdlib http.server).
- Binds to 127.0.0.1:8787 by default (intended to run behind Cloudflare Tunnel or LAN proxy).
- Fail-closed defaults: READ_ONLY=true, requires X-Bridge-Token for writes (and reads by default).
- NEVER runs blind SQL UPDATE statements: requires explicit DASHT_LOOKUP_SQL / DASHT_UPDATE_SQL
  configured after inspecting real schema with discover_dasht_schema.ps1 + taking a DB backup.
- All price edits are recorded in AUDIT_LOG_PATH (JSONL, without secrets/tokens).
"""

from __future__ import annotations

import datetime as dt
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

HOST = os.environ.get("BRIDGE_HOST", "127.0.0.1")
PORT = int(os.environ.get("BRIDGE_PORT", "8787"))
ALLOWED_ORIGIN = os.environ.get("BRIDGE_ALLOWED_ORIGIN", "https://price.shoottshoot.com")
BRIDGE_TOKEN = os.environ.get("BRIDGE_TOKEN", "")
REQUIRE_TOKEN_FOR_READ = os.environ.get("REQUIRE_TOKEN_FOR_READ", "true").lower() in ("1", "true", "yes")
READ_ONLY = os.environ.get("READ_ONLY", "true").lower() in ("1", "true", "yes")
AUDIT_LOG_PATH = Path(os.environ.get("AUDIT_LOG_PATH", "./price_audit.jsonl"))

DASHT_SQL_SERVER = os.environ.get("DASHT_SQL_SERVER", "localhost,49900")
DASHT_SQL_DB = os.environ.get("DASHT_SQL_DB", "")
DASHT_LOOKUP_SQL = os.environ.get("DASHT_LOOKUP_SQL", "")
DASHT_UPDATE_SQL = os.environ.get("DASHT_UPDATE_SQL", "")


def _sql_connect():
    import pyodbc  # Lazy import so /health works before pyodbc setup

    if not DASHT_SQL_DB:
        raise RuntimeError("DASHT_SQL_DB is not configured")
    conn_str = (
        f"DRIVER={{ODBC Driver 17 for SQL Server}};"
        f"SERVER={DASHT_SQL_SERVER};"
        f"DATABASE={DASHT_SQL_DB};"
        f"Trusted_Connection=yes;"
        f"TrustServerCertificate=yes;"
    )
    return pyodbc.connect(conn_str, timeout=8)


def _append_audit(entry: dict[str, Any]) -> None:
    AUDIT_LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    record = {
        "ts": dt.datetime.now(dt.timezone.utc).isoformat(),
        **entry,
    }
    with AUDIT_LOG_PATH.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(record, ensure_ascii=False) + "\n")


def _token_ok(supplied: str) -> bool:
    if not BRIDGE_TOKEN:
        return False
    return hmac.compare_digest(supplied.encode("utf-8"), BRIDGE_TOKEN.encode("utf-8"))


class BridgeHandler(BaseHTTPRequestHandler):
    server_version = "HonarRangiPriceBridge/1.0"

    def _cors_headers(self) -> None:
        origin = self.headers.get("Origin", "")
        allow = ALLOWED_ORIGIN if origin == ALLOWED_ORIGIN or ALLOWED_ORIGIN == "*" else ALLOWED_ORIGIN
        self.send_header("Access-Control-Allow-Origin", allow)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Bridge-Token")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors_headers()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self._cors_headers()
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)

        if parsed.path == "/health":
            self._send_json(
                200,
                {
                    "ok": True,
                    "read_only": READ_ONLY,
                    "db_configured": bool(DASHT_SQL_DB),
                    "lookup_ready": bool(DASHT_SQL_DB and DASHT_LOOKUP_SQL),
                    "update_ready": bool(DASHT_SQL_DB and DASHT_UPDATE_SQL and not READ_ONLY),
                    "time": dt.datetime.now(dt.timezone.utc).isoformat(),
                },
            )
            return

        if parsed.path == "/api/item":
            if REQUIRE_TOKEN_FOR_READ and not _token_ok(self.headers.get("X-Bridge-Token", "")):
                self._send_json(401, {"ok": False, "error": "unauthorized"})
                return

            qs = parse_qs(parsed.query)
            code = (qs.get("code") or [""])[0].strip()
            if not code or len(code) > 64:
                self._send_json(400, {"ok": False, "error": "invalid_code"})
                return

            if not (DASHT_SQL_DB and DASHT_LOOKUP_SQL):
                self._send_json(
                    501,
                    {
                        "ok": False,
                        "error": "schema_not_configured",
                        "message": "Run bridge/discover_dasht_schema.ps1 and configure DASHT_SQL_DB + DASHT_LOOKUP_SQL.",
                    },
                )
                return

            try:
                with _sql_connect() as conn:
                    cur = conn.cursor()
                    cur.execute(DASHT_LOOKUP_SQL, (code, code))
                    row = cur.fetchone()
                    if not row:
                        self._send_json(404, {"ok": False, "error": "not_found"})
                        return
                    cols = [c[0] for c in cur.description]
                    item = dict(zip(cols, row))
                self._send_json(200, {"ok": True, "item": item})
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": "db_error", "detail": str(exc)[:200]})
            return

        self._send_json(404, {"ok": False, "error": "not_found"})

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path != "/api/price":
            self._send_json(404, {"ok": False, "error": "not_found"})
            return

        if not _token_ok(self.headers.get("X-Bridge-Token", "")):
            self._send_json(401, {"ok": False, "error": "unauthorized"})
            return

        if READ_ONLY:
            self._send_json(403, {"ok": False, "error": "read_only_mode"})
            return

        if not (DASHT_SQL_DB and DASHT_LOOKUP_SQL and DASHT_UPDATE_SQL):
            self._send_json(
                501,
                {
                    "ok": False,
                    "error": "schema_not_configured",
                    "message": "Configure DASHT_SQL_DB, DASHT_LOOKUP_SQL, and verified DASHT_UPDATE_SQL after DB backup.",
                },
            )
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(min(length, 16384))
            data = json.loads(raw.decode("utf-8"))
        except Exception:
            self._send_json(400, {"ok": False, "error": "invalid_json"})
            return

        code = str(data.get("code", "")).strip()
        barcode = str(data.get("barcode", "")).strip()
        reason = str(data.get("reason", "")).strip()[:240]
        try:
            new_price = int(round(float(data.get("new_price_toman", -1))))
        except Exception:
            new_price = -1

        if not code or new_price < 0:
            self._send_json(400, {"ok": False, "error": "invalid_input"})
            return

        try:
            with _sql_connect() as conn:
                cur = conn.cursor()
                cur.execute(DASHT_LOOKUP_SQL, (code, barcode or code))
                row = cur.fetchone()
                if not row:
                    self._send_json(404, {"ok": False, "error": "not_found"})
                    return
                cols = [c[0] for c in cur.description]
                old_item = dict(zip(cols, row))
                old_price = old_item.get("price_toman")

                # Parameterized UPDATE defined by operator after inspecting triggers/schema
                cur.execute(DASHT_UPDATE_SQL, (new_price, code))
                if cur.rowcount != 1:
                    conn.rollback()
                    self._send_json(409, {"ok": False, "error": "unexpected_rowcount", "rowcount": cur.rowcount})
                    return
                conn.commit()

            now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
            _append_audit(
                {
                    "client_ip": self.client_address[0],
                    "action": "price_update",
                    "code": code,
                    "barcode": barcode,
                    "old_price_toman": old_price,
                    "new_price_toman": new_price,
                    "reason": reason,
                }
            )
            self._send_json(200, {"ok": True, "updated_at": now_iso})
        except Exception as exc:
            self._send_json(500, {"ok": False, "error": "db_error", "detail": str(exc)[:200]})

    def log_message(self, fmt: str, *args: Any) -> None:
        # Suppress token/header leakage; log concise request line
        print(f"[{dt.datetime.now().isoformat(timespec='seconds')}] {self.client_address[0]} - {fmt % args}")


def main() -> None:
    if not BRIDGE_TOKEN:
        print("WARNING: BRIDGE_TOKEN is empty; all protected endpoints will deny requests (fail-closed).")
    print(
        f"Starting HonarRangi Price Bridge on http://{HOST}:{PORT} "
        f"(READ_ONLY={READ_ONLY}, REQUIRE_TOKEN_FOR_READ={REQUIRE_TOKEN_FOR_READ}, ORIGIN={ALLOWED_ORIGIN})"
    )
    server = ThreadingHTTPServer((HOST, PORT), BridgeHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")


if __name__ == "__main__":
    main()
