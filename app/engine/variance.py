"""Which members (a region, a product, a month) drive a difference, and by how much."""

from __future__ import annotations

from collections import defaultdict

from app.engine.values import normalize_key
from app.models.data_reconciliation import (
    DimensionDrivers,
    DriverMember,
    ResultRow,
)


def dimension_drivers(
    rows: list[ResultRow], key_labels: list[str], value_index: int, value_label: str, top_n: int = 10
) -> list[DimensionDrivers]:
    out = []
    for label in key_labels:
        totals: dict[str, float] = defaultdict(float)
        counts: dict[str, int] = defaultdict(int)
        shown: dict[str, str] = {}
        for r in rows:
            if r.status == "MATCH":
                continue
            raw = r.keys.get(label, "")
            member = normalize_key(raw)
            shown.setdefault(member, str(raw))
            totals[member] += r.cells[value_index].difference
            counts[member] += 1
        abs_total = sum(abs(v) for v in totals.values())
        if abs_total <= 1e-9:
            continue
        if len(totals) == 1 and len(key_labels) > 1:
            continue  # one member (e.g. a single month) explains nothing
        members = sorted(totals.items(), key=lambda kv: abs(kv[1]), reverse=True)[:top_n]
        out.append(
            DimensionDrivers(
                dimension=label,
                value_label=value_label,
                members=[
                    DriverMember(
                        member=shown[m] or "(blank)",
                        difference=d,
                        share_pct=round(100 * abs(d) / abs_total, 2),
                        rows=counts[m],
                    )
                    for m, d in members
                    if abs(d) > 1e-9
                ],
            )
        )
    return out
