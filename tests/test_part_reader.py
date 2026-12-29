"""Reading a model in parts gives the same bytes as unpacking all of it, and falls back when it can't."""

import random
import zipfile

import pytest
from pbixray import core
from pbixray.loader import DataModelLoader, parser
from xpress9 import Xpress9

from app.connectors import part_reader
from app.connectors.part_reader import PartModel, _PartLoader, open_pbix

CHUNK = 5000


def _pbix(path, groups, one_stream, compression=zipfile.ZIP_STORED):
    """A file packed like a real one: `groups` groups of 40 chunks, each group packed on its own."""
    words = [bytes(random.Random(i).choices(b"abcdefgh", k=50)) for i in range(40)]
    text = "XPress9 compression." if one_stream else "multithreaded XPrs9."
    out = f"This backup was created using {text}".encode("utf-16le").ljust(102, b"\0")
    if not one_stream:
        out += b"".join(n.to_bytes(8, "little") for n in (40, 40, 1, groups - 1, CHUNK))
    plain = b""
    for g in range(groups):
        packer = Xpress9()
        for c in range(40):
            chunk = b"".join(random.Random(g * 100 + c).choices(words, k=CHUNK // 50))
            packed = packer.compress(chunk, 2 * CHUNK)
            out += len(chunk).to_bytes(4, "little") + len(packed).to_bytes(4, "little") + packed
            plain += chunk
    with zipfile.ZipFile(path, "w", compression) as z:
        z.writestr("DataModel", out)
    return plain


@pytest.fixture
def no_parsing(monkeypatch):
    monkeypatch.setattr(parser, "AbfParser", lambda model: None)  # the made-up content isn't a model


@pytest.mark.parametrize(("groups", "one_stream"), [(1, True), (4, False)])
def test_any_slice_equals_the_full_unpacking(tmp_path, no_parsing, groups, one_stream):
    path = tmp_path / "a.pbix"
    plain = _pbix(path, groups, one_stream)
    model = _PartLoader(str(path), on_disk=True).data_model.decompressed_data
    assert isinstance(model, PartModel), "pbixray renamed its unpackers: part_reader.py is not used any more"
    assert len(model) == len(plain) and model.unpacked == 0
    end = len(plain)
    assert model[end - 10 : end] == plain[-10:]
    assert model.unpacked == 40 * CHUNK  # only the last group
    for start, stop in [
        (end - 9000, end - 20),
        (72, 4096),
        (CHUNK - 1, CHUNK + 1),
        (end // 2 - 7, end // 2 + 7),
        (0, end),
        (5, 5),
    ]:
        assert model[start:stop] == plain[start:stop]
    model.close()
    path.unlink()  # nothing holds the user's file any more


def test_a_model_packed_again_by_the_zip_is_unpacked_in_full(tmp_path, no_parsing):
    path = tmp_path / "a.pbix"
    plain = _pbix(path, 2, False, zipfile.ZIP_DEFLATED)
    model = _PartLoader(str(path), on_disk=True).data_model.decompressed_data
    assert not isinstance(model, PartModel) and model[0 : len(plain)] == plain
    model.close()


def test_a_damaged_file_with_endless_empty_groups_ends(tmp_path, no_parsing):
    path = tmp_path / "a.pbix"
    head = "This backup was created using multithreaded XPrs9.".encode("utf-16le").ljust(102, b"\0")
    counts = b"".join(n.to_bytes(8, "little") for n in (0, 0, 2**40, 2**40, CHUNK))
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("DataModel", head + counts + b"x" * 100)
    model = _PartLoader(str(path), on_disk=True).data_model.decompressed_data
    assert len(model) == 0
    model.close()


def test_falls_back_to_the_full_unpacking(tmp_path, monkeypatch):
    used = []

    def pbixray(path, on_disk):
        used.append(core.DataModelLoader)
        if core.DataModelLoader is _PartLoader:
            raise ValueError("damaged")
        return "opened in full"

    monkeypatch.setattr(part_reader, "PBIXRay", pbixray)
    assert open_pbix(tmp_path / "a.pbix") == "opened in full"
    assert used == [_PartLoader, DataModelLoader] and core.DataModelLoader is DataModelLoader
