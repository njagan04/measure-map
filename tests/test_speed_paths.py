"""The quick ways in values.py and files.py must answer exactly as the long ways do."""

import time
import zipfile

import pytest

from app.engine.dax import tokenize
from app.engine.values import _PLAIN, _parse_text, parse_number
from app.sources.files import _NO_SAVED_VALUE, formula_cells_without_values


@pytest.mark.parametrize(
    "text", ["0", "-0", "007", "12.50", "-3.25", "1,234", "1,234,567.89", "£1,234.50", "-$5", "9" * 400]
)
def test_plain_numbers_read_as_the_long_way(text):
    assert _PLAIN.fullmatch(text)
    assert parse_number(text) == _parse_text(text)


@pytest.mark.parametrize("text", ["0,234", "1.234,56", "1.234.567", "(1,200)", "12%", "3k", "1,234 CR", "5."])
def test_ambiguous_numbers_take_the_long_way(text):
    assert not _PLAIN.fullmatch(text)
    assert parse_number(text) is not None


@pytest.mark.parametrize(
    ("cell", "missing"),
    [
        ('<c r="A1"><f>1+1</f><v>2</v></c>', 0),
        ('<c r="A1" t="str"><f>B1</f><v xml:space="preserve"> x</v></c>', 0),
        ('<c r="A1"><v>2</v></c>', 0),
        ('<c r="A1"><f>1+1</f></c>', 1),
        ('<c r="A1"><f>1+1</f><v/></c>', 1),
        ('<c r="A1"><f>1+1</f><v></v></c>', 1),
        ('<c r="A1"><f t="shared" si="0"/></c>', 1),
    ],
)
def test_formulas_without_a_saved_value_are_still_counted(tmp_path, cell, missing):
    from openpyxl import Workbook

    empty, path = tmp_path / "empty.xlsx", tmp_path / "book.xlsx"
    Workbook().save(empty)
    with zipfile.ZipFile(empty) as old, zipfile.ZipFile(path, "w") as new:
        for name in old.namelist():
            data = old.read(name)
            if name == "xl/worksheets/sheet1.xml":
                data = data.replace(
                    b"<sheetData></sheetData>", f'<sheetData><row r="1">{cell}</row></sheetData>'.encode()
                )
                assert cell.encode() in data
            new.writestr(name, data)
    assert formula_cells_without_values(path, None) == missing


@pytest.mark.parametrize("tag", [b"<f ", b"</f><v "])
def test_a_file_made_to_be_slow_is_searched_quickly(tag):
    start = time.perf_counter()
    assert not _NO_SAVED_VALUE.search(tag * 100_000)
    assert time.perf_counter() - start < 2


@pytest.mark.parametrize(("read", "text"), [(parse_number, "1" + " " * 30_000 + "1"), (tokenize, "[" * 30_000)])
def test_text_made_to_be_slow_is_read_quickly(read, text):
    start = time.perf_counter()
    read(text)
    assert time.perf_counter() - start < 2
