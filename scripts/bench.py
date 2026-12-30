"""Times what a person waits for: python scripts/bench.py [file.pbix ...] [--rows 50000] [--repeat 3] [--out folder]

Opens each Power BI file given (read only, with a temporary data folder) and compares a made-up CSV export with a made-up Excel workbook.
--out saves the results, so the output of two versions of the code can be compared as well as their speed.
"""

from __future__ import annotations

import argparse
import csv
import json
import random
import statistics
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1]))

from openpyxl import Workbook

from app.main import Api
from app.models.graph import NodeType

MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def make_tables(folder: Path, rows: int) -> dict[str, Path]:
    """A visual's export and a finance extract of the same sales, with different formatting and a few differences."""
    rnd = random.Random(1)
    regions = ["North", "South", "East", "West", "Central"]
    files = {"left": folder / "export.csv", "right": folder / "finance.xlsx"}
    book = Workbook(write_only=True)
    right = book.create_sheet("Ledger")
    with open(files["left"], "w", newline="", encoding="utf-8") as a:
        left = csv.writer(a)
        left.writerow(["Invoice Number", "Region", "Month", "Sales Amount", "Quantity"])
        right.append(["Invoice No", "Region", "Month", "Sales Amt", "Qty"])
        for i in range(rows):
            region, month, qty = rnd.choice(regions), rnd.choice(MONTHS), rnd.randint(1, 50)
            amount = round(rnd.uniform(10, 9000), 2)
            left.writerow([100000 + i, region, month, f"£{amount:,.2f}", qty])
            if rnd.random() > 0.01:
                other = amount + (rnd.random() < 0.02) * 5
                right.append([100000 + i, region.upper(), month, other, qty])
    book.save(files["right"])
    return files


def timed(label: str, repeat: int, run) -> object:
    times = []
    for _ in range(repeat):
        start = time.perf_counter()
        result = run()
        times.append(time.perf_counter() - start)
    print(f"{label:<44}{statistics.median(times) * 1000:>10.0f} ms   (fastest {min(times) * 1000:.0f} ms)", flush=True)
    return result


def main() -> None:
    args = argparse.ArgumentParser()
    args.add_argument("files", nargs="*", type=Path)
    args.add_argument("--rows", type=int, default=50_000)
    args.add_argument("--repeat", type=int, default=3)
    args.add_argument("--out", type=Path)
    given = args.parse_args()
    results: dict[str, object] = {}
    with tempfile.TemporaryDirectory() as tmp:
        api = Api(Path(tmp) / "data")
        for n, file in enumerate(given.files, 1):
            print(f"file {n}: {file.stat().st_size / 1e6:.0f} MB")
            results[f"open{n}"] = timed("  open, first time", given.repeat, lambda f=file: api._load(f, reread=True))
            timed("  open again", given.repeat, lambda f=file: api._load(f))
            ids = [i.id for i in api._graph.all_nodes() if i.type != NodeType.RELATIONSHIP]
            sample = random.Random(1).sample(sorted(ids), min(100, len(ids)))
            results[f"trace{n}"] = timed(
                f"  lineage of {len(sample)} objects", given.repeat, lambda s=sample: [api.trace(i) for i in s]
            )
        if given.rows:
            api._files = make_tables(Path(tmp), given.rows)
            sheets = {"left": None, "right": "Ledger"}
            results["compare"] = timed(f"compare 2 x {given.rows:,} rows", given.repeat, lambda: api.compare(sheets))
    if given.out:
        given.out.mkdir(parents=True, exist_ok=True)
        for name, result in results.items():
            (given.out / f"{name}.json").write_text(json.dumps(result, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
