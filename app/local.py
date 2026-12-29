"""
The API runs on the person's own computer and reads files by path, so only
that person's own page may call it. Also Windows' file dialog, because a web
page is never told where a chosen file is.
"""

from __future__ import annotations

import string
import subprocess
import sys
from urllib.parse import urlsplit

from fastapi import HTTPException, Request

_LOOPBACK = ("127.0.0.1", "::1")
_DIALOG = """
import sys, tkinter
from tkinter import filedialog
sys.stdout.reconfigure(encoding="utf-8")
root = tkinter.Tk()
root.withdraw()
root.attributes("-topmost", True)
print(filedialog.askopenfilename(parent=root, title="Open a Power BI file",
                                 filetypes=[("Power BI files", "*.pbix *.pbit *.bim")]), end="")
"""


def is_local(request: Request) -> bool:
    """A caller on this machine, an address that says so (a website can point
    its own name at 127.0.0.1), and a page served from this machine (any website
    can send requests to localhost; browsers name the sending page in Origin, or
    for images and links only say that it is another site)."""
    origin = request.headers.get("origin")
    if origin is None and request.headers.get("sec-fetch-site") == "cross-site":
        return False
    return (
        request.client is not None
        and request.client.host in _LOOPBACK
        and request.url.hostname in ("localhost", *_LOOPBACK)
        and (origin is None or urlsplit(origin).hostname in ("localhost", *_LOOPBACK))
    )


def require_local(request: Request) -> None:
    if not is_local(request):
        raise HTTPException(403, "Measure Map only answers to its own page on this computer.")


def clean_path(path: str) -> str:
    """A pasted path without the quotes and spaces around it. Checking and opening must both use
    this one: a difference between them lets a path through that was never checked."""
    return path.strip('"' + string.whitespace)


def is_network_path(path: str) -> bool:
    """\\\\server\\share and the like: just looking at one sends that server the person's Windows sign-in."""
    return clean_path(path).replace("/", "\\").startswith("\\\\")


def pick_model_file() -> str | None:
    """Ask with a file dialog. In its own process: tkinter must run on a main thread."""
    done = subprocess.run([sys.executable, "-c", _DIALOG], capture_output=True, encoding="utf-8")
    if done.returncode:
        raise RuntimeError("The file dialog couldn't be opened. Drop the file on the page instead.")
    return done.stdout or None
