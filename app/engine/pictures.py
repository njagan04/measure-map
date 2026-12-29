"""The real pages of a report, from the PDF that Power BI exports (File > Export > Export to PDF).

The PDF stays where it is and is read a page at a time.
"""

from __future__ import annotations

import glob
import io
import os
import tempfile
import threading
from pathlib import Path

from app.connectors.look import data_url
from app.connectors.model_file import LoadedPage

LONGEST = 2400  # pixels on the longest side: sharp when one visual is shown larger, and never a huge picture
_lock = threading.Lock()  # pdfium does one thing at a time


def exported_since(moment: float, report: Path) -> list[Path]:
    """PDFs made after a moment where Power BI Desktop and people leave them, newest first.

    Power BI Desktop writes its export in its own temporary folder and opens it from there.
    """
    own = Path(tempfile.gettempdir()) / "Power BI Desktop"
    found = [p for depth in ("*.pdf", "*/*.pdf", "*/*/*.pdf") for p in own.glob(depth)]
    for folder in (report.parent, Path(os.path.expanduser("~")) / "Downloads"):
        found += folder.glob(f"{glob.escape(report.stem)}*.pdf")
    made = {}
    for p in found:
        try:
            made[p] = p.stat().st_mtime
        except OSError:  # gone again
            continue
    return sorted((p for p, at in made.items() if at >= moment), key=made.get, reverse=True)


def match_pages(pdf: Path, pages: list[LoadedPage]) -> list[str]:
    """The page ids, in the order of the PDF. Power BI leaves hidden pages out."""
    import pypdfium2

    with _lock:
        try:
            document = pypdfium2.PdfDocument(pdf)
        except (pypdfium2.PdfiumError, OSError) as e:
            raise ValueError(f"{pdf.name} could not be read as a PDF.") from e
        count = len(document)
        document.close()
    shown = [p.id for p in pages if not p.hidden]
    for ids in (shown, [p.id for p in pages]):
        if len(ids) == count:
            return ids
    raise ValueError(
        f"{pdf.name} has {count} pages, but this report has {len(shown)} that are not hidden. "
        "In Power BI Desktop choose File > Export > Export to PDF, and use that file."
    )


def render_page(pdf: Path, index: int, size: list[float]) -> str:
    """One page as a picture with the page's own proportions, without any margin the PDF adds."""
    import pypdfium2

    with _lock:
        document = pypdfium2.PdfDocument(pdf)
        try:
            page = document[index]
            picture = page.render(scale=LONGEST / max(*page.get_size(), 1)).to_pil().convert("RGB")
        finally:
            document.close()
    scale = min(picture.width / size[0], picture.height / size[1])
    left, top = (picture.width - size[0] * scale) / 2, (picture.height - size[1] * scale) / 2
    out = io.BytesIO()
    picture.crop((round(left), round(top), round(picture.width - left), round(picture.height - top))).save(
        out, "JPEG", quality=88
    )
    return data_url(out.getvalue(), "image/jpeg")
