"""Regression tests: number parsing, file reading, reconciliation edge cases
and Excel export safety."""

from __future__ import annotations

from pathlib import Path

import pytest
from openpyxl import Workbook, load_workbook

from app.engine.data_reconciliation import reconcile_datasets
from app.engine.excel_export import export_data_reconciliation
from app.engine.mapping import suggest_mapping
from app.engine.values import normalize_key, parse_number
from app.models.data_reconciliation import ColumnPair, ReconciliationConfig, ValueComparison
from app.models.graph import Confidence
from app.sources.files import make_dataset, parse_table, read_table

ROOT = Path(__file__).resolve().parent.parent
SAMPLES = ROOT / "samples"


def _ds(name, columns, rows):
    return make_dataset(name, columns, [dict(zip(columns, r)) for r in rows])


# ------------------------------------------------------------------ values
@pytest.mark.parametrize(
    "raw, expected",
    [
        ("1.234,56", 1234.56),
        ("€ 1.234,56", 1234.56),
        ("1,5", 1.5),
        ("1 234,56", 1234.56),
        ("1\u202f234", 1234),
        ("£(1,234)", -1234),
        ("-(1,000)", -1000),
        ("\u22121,234", -1234),
        ("1,234 CR", -1234),
        ("1,234 DR", 1234),
        ("1,234", 1234),
        ("1.234.567", 1234567),
        ("1,23,456", 123456),
        ("3,6M", 3.6e6),
        ("12.5%", 0.125),
        ("1e309", None),
        ("1e99999999", None),
        ("9" * 400, None),
        ("n/a", None),
        ("–", None),
    ],
)
def test_number_formats(raw, expected):
    got = parse_number(raw)
    assert (got is None and expected is None) or got == pytest.approx(expected)


def test_decimal_keys_meet_ints():
    from decimal import Decimal

    assert normalize_key(Decimal("2025.0")) == normalize_key(2025) == "2025"


# ------------------------------------------------------------------- files
def test_cp1252_csv_with_even_byte_count_is_not_read_as_utf16(tmp_path):
    for extra in ("", "x"):
        path = tmp_path / f"f{extra}.csv"
        path.write_bytes(f'Product,Amount\nPump,"£1,234"\nValve{extra},£500\n'.encode("cp1252"))
        t = read_table(path)
        assert t.columns == ["Product", "Amount"] and len(t.rows) == 2


def test_merged_title_vertical_merge_and_two_level_header(tmp_path):
    wb = Workbook()
    ws = wb.active
    ws.append(["Stock Report - March 2026", None, None])
    ws.merge_cells("A1:C1")
    ws.append([])
    ws.append(["Region", "Product", "Budget"])
    ws.append(["North", "Pump", 900])
    ws.append([None, "Valve", None])
    ws.merge_cells("A4:A5")  # label merged down: filled
    ws.merge_cells("C4:C5")  # number merged down: counted once
    wb.save(tmp_path / "m.xlsx")
    t = read_table(tmp_path / "m.xlsx")
    assert t.header_row == 2 and t.columns == ["Region", "Product", "Budget"]
    assert [r["Region"] for r in t.rows] == ["North", "North"] and sum(r["Budget"] or 0 for r in t.rows) == 900

    wb = Workbook()
    ws = wb.active
    ws.append(["Product", "Sales", None])
    ws.append([None, 2024, 2025])
    ws.merge_cells("B1:C1")
    ws.append(["Pump", 100, 120])
    wb.save(tmp_path / "two.xlsx")
    t = read_table(tmp_path / "two.xlsx")
    assert t.columns == ["Product", "Sales 2024", "Sales 2025"] and t.rows == [
        {"Product": "Pump", "Sales 2024": 100, "Sales 2025": 120}
    ]


def test_total_rows_anywhere_but_not_company_names():
    grid = [
        ["Region", "Product", "Value"],
        ["North", "A", 100],
        ["North Total", None, 100],
        ["Total SA", "C", 5],
        ["Grand Total", None, 105],
        ["South", "Total", 1],
        [
            "A",
            "B",
            3,
        ],
        ["Result", None, 9],
    ]
    t = parse_table(grid)
    assert [r["Region"] for r in t.rows] == ["North", "Total SA", "A"]
    assert "'North Total'" in t.warnings[-1]


def test_duplicate_headers_never_collide():
    t = parse_table([["A", "A", "A (2)"], [1, 2, 3]])
    assert t.columns == ["A", "A (2)", "A (2) (2)"] and t.rows == [{"A": 1, "A (2)": 2, "A (2) (2)": 3}]


# ---------------------------------------------------------- reconciliation
def _cfg(key=True, tol=0.0):
    return ReconciliationConfig(
        key_columns=[ColumnPair(left="K", right="K")] if key else [],
        value_columns=[ValueComparison(left="V", right="V", tolerance_abs=tol)],
    )


def test_nothing_compared_is_not_agreement():
    rec = reconcile_datasets(_ds("L", ["K", "V"], []), _ds("R", ["K", "V"], []), _cfg())
    assert rec.status == "DIFFERENCES_FOUND" and rec.confidence == Confidence.UNAVAILABLE
    assert not any(h.title == "Sources agree" for h in rec.hypotheses)


def test_float_drift_is_not_a_mismatch():
    left = _ds("L", ["K", "V"], [["a", 0.1] for _ in range(2000)])
    right = _ds("R", ["K", "V"], [["a", round(0.1 * 2000, 2)]])
    assert reconcile_datasets(left, right, _cfg()).status == "MATCHED"


def test_excel_style_rounding_and_numeric_period_order():
    rec = reconcile_datasets(
        _ds("L", ["K", "V"], [["a", 2.5], ["b", 1234.5]]), _ds("R", ["K", "V"], [["a", 3], ["b", 1235]]), _cfg()
    )
    assert any(h.category == "rounding" for h in rec.hypotheses)
    months = [[m, 10] for m in range(1, 13)]
    rec = reconcile_datasets(
        _ds("L", ["Month", "V"], months),
        _ds("R", ["Month", "V"], [r for r in months if r[0] != 9]),
        ReconciliationConfig(
            key_columns=[ColumnPair(left="Month", right="Month")], value_columns=[ValueComparison(left="V", right="V")]
        ),
        "R2",
    )
    assert not any(h.category == "timing" for h in rec.hypotheses)  # month 9 isn't the latest


def test_key_format_amount_has_the_same_sign_as_the_variance():
    rec = reconcile_datasets(
        _ds("L", ["K", "V"], [["00123", 100], ["x", 5]]), _ds("R", ["K", "V"], [["123", 90], ["x", 5]]), _cfg()
    )
    kf = next(h for h in rec.hypotheses if h.category == "key_format")
    assert kf.affected_amount == pytest.approx(rec.value_summaries[0].difference) == pytest.approx(-10)
    assert not any(h.category == "reclassification" for h in rec.hypotheses)


def test_value_like_names_are_values_and_unique_ids_are_keys():
    left = _ds("L", ["Region", "Customer Count", "Account Balance"], [["N", 10, 500], ["S", 12, 700]])
    m = suggest_mapping(left, left)
    assert [k.left for k in m.key_columns] == ["Region"] and {v.left for v in m.value_columns} == {
        "Customer Count",
        "Account Balance",
    }
    ids = _ds("L", ["Invoice", "Amount"], [[10001 + i, 5.5 * i] for i in range(30)])
    m = suggest_mapping(ids, ids)
    assert [k.left for k in m.key_columns] == ["Invoice"] and [v.left for v in m.value_columns] == ["Amount"]


def test_export_survives_control_characters_and_never_writes_formulas(tmp_path):
    rec = reconcile_datasets(
        _ds("L", ["K", "V"], [["bad\x07key", 1], ["=1+1", 2]]),
        _ds("R", ["K", "V"], [["bad\x07key", 2], ["=1+1", 2]]),
        _cfg(),
    )
    path = tmp_path / "x.xlsx"
    export_data_reconciliation(rec, str(path))
    cells = [c for ws in load_workbook(path).worksheets for row in ws.iter_rows() for c in row]
    assert not any(c.data_type == "f" for c in cells)
    assert any(c.value == "=1+1" for c in cells)


# ------------------------------------------------------------ storage / API


# --------------------------------------------------- interactive lineage
