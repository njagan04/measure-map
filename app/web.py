"""Measure Map in the browser: python -m app.web [file.pbix]

A small server on this computer only, in front of the same `Api` the window uses.
Files are still picked in a Windows dialog and read where they are: nothing is uploaded.
"""

from __future__ import annotations

import hmac
import json
import secrets
import socket
import subprocess
import sys
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from app.main import UI, Api, data_folder, safe_name

PORT = 8321
METHODS = {
    *("start", "recent", "open", "open_recent", "forget", "refresh", "trace", "export_lineage"),
    *(
        "compare_pick",
        "compare",
        "export_compare",
        "pictures_pick",
        "pictures_open",
        "pictures_find",
        "page_picture",
        "image",
    ),
}
TYPES = {".html": "text/html", ".css": "text/css", ".js": "text/javascript"}
# The key comes in the address after #, which is never sent or logged; a reload finds it in this tab's storage
BRIDGE = """"use strict";
if (location.hash) { sessionStorage.setItem("key", location.hash.slice(1)); history.replaceState(null, "", "/"); }
window.pywebview = { api: new Proxy({}, { get: (_, method) => async (...args) => {
  const reply = await fetch("/api/" + method, { method: "POST", headers: { "X-Measure-Map": sessionStorage.getItem("key") || "" }, body: JSON.stringify(args) })
    .catch(() => { throw new Error("Measure Map has stopped. Start it again."); });
  const body = await reply.json();
  if (!reply.ok) throw new Error(body.error);
  return body;
} }) };
"""
# Runs in its own process: a dialog needs a main thread
DIALOG = """
import sys, tkinter
from tkinter import filedialog
root = tkinter.Tk(); root.withdraw(); root.attributes("-topmost", True)
mode, name, label, patterns = sys.argv[1:]
kinds = [(label, patterns.split())]
sys.stdout.reconfigure(encoding="utf-8")
if mode == "open":
    print(filedialog.askopenfilename(parent=root, filetypes=kinds), end="")
else:
    print(filedialog.asksaveasfilename(parent=root, filetypes=kinds, initialfile=name, defaultextension=".xlsx"), end="")
"""


class WebApi(Api):
    def _pick(self, label, extensions):
        return self._dialog("open", "", label, " ".join("*" + e for e in extensions))

    def _save_as(self, name):
        path = self._dialog("save", f"{safe_name(name)}.xlsx", "Excel file", "*.xlsx")
        return path.with_suffix(".xlsx") if path else None

    @staticmethod
    def _dialog(*args: str) -> Path | None:
        done = subprocess.run([sys.executable, "-c", DIALOG, *args], capture_output=True, encoding="utf-8", check=True)
        return Path(done.stdout) if done.stdout else None


class Server(ThreadingHTTPServer):
    """Has its port to itself: Windows otherwise lets another program listen on it too."""

    allow_reuse_address = sys.platform != "win32"

    def server_bind(self) -> None:
        if sys.platform == "win32":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def make_server(api: Api, key: str, port: int = PORT) -> ThreadingHTTPServer:
    """`key` is new on every start. Without it other programs and users on this computer get nothing."""

    class Handler(BaseHTTPRequestHandler):
        def _send(self, status: int, body: bytes, kind: str) -> None:
            self.send_response(status)
            self.send_header("Content-Type", f"{kind}; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header(
                "Content-Security-Policy", "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'"
            )
            self.end_headers()
            self.wfile.write(body)

        def _json(self, status: int, value) -> None:
            self._send(status, json.dumps(value).encode(), "application/json")

        def _ours(self) -> bool:
            """Another website must not reach this server through a name that points here."""
            return self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}"

        def do_GET(self) -> None:
            file = UI.parent / (self.path.strip("/") or UI.name)
            if not self._ours():
                self._json(403, {"error": "Not allowed."})
            elif self.path == "/bridge.js":
                self._send(200, BRIDGE.encode(), TYPES[".js"])
            elif file in UI.parent.iterdir() and file.suffix in TYPES:
                body = file.read_text(encoding="utf-8")
                if file == UI:
                    body = body.replace(
                        '<script src="sketch.js">', '<script src="bridge.js"></script>\n    <script src="sketch.js">'
                    )
                self._send(200, body.encode(), TYPES[file.suffix])
            else:
                self._json(404, {"error": "Not found."})

        def do_POST(self) -> None:
            args = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            method = self.path.removeprefix("/api/")
            given = self.headers.get("X-Measure-Map", "")
            if not self._ours() or not hmac.compare_digest(given.encode(), key.encode()) or method not in METHODS:
                return self._json(
                    403,
                    {
                        "error": "This address has no key. Start Measure Map again with the file “Measure Map” in its folder."
                    },
                )
            try:
                self._json(200, getattr(api, method)(*json.loads(args)))
            except Exception as e:  # shown to the person, as the window does
                self._json(400, {"error": str(e) or type(e).__name__})

        def log_message(self, *args) -> None:
            pass

    return Server(("127.0.0.1", port), Handler)


def main() -> None:
    key = secrets.token_urlsafe(32)
    api = WebApi(data_folder(), Path(sys.argv[1]) if len(sys.argv) > 1 else None)
    try:
        server = make_server(api, key)
    except OSError:  # already running, or another program has it: any free port will do
        server = make_server(api, key, port=0)
    url = f"http://127.0.0.1:{server.server_port}/#{key}"
    print(f"Measure Map is running at {url} (close this window to stop it)", flush=True)
    webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
