"""Open a .pbix without unpacking the parts nobody reads.

The model inside a .pbix is packed in chunks, and most of them hold the rows
of the tables. pbixray unpacks them all to a temporary file. Here only the
chunks that are read get unpacked. Large models come in separate groups, so
whole groups are skipped; chunks of one group build on each other, so inside a
group everything before the wanted chunk is unpacked too.
"""

from __future__ import annotations

import logging
from collections import deque
from collections.abc import Iterable
from itertools import chain, repeat
from pathlib import Path

from pbixray import PBIXRay, core
from pbixray.abf.mapped_buffer import MappedBuffer, MappedFileWindow
from pbixray.loader import DataModelLoader
from xpress9 import Xpress9

_SIGNATURE = 102  # bytes before the first chunk
_KEEP = 32  # chunks (about 64 MB) kept from before the wanted one: the next read is usually there


class PartModel(MappedBuffer):
    """The unpacked model as pbixray slices it, unpacked where it is sliced."""

    def __init__(self, file: MappedFileWindow, group_sizes: Iterable[int | None]):
        """`file` stands at the first chunk; a size of None means all that is left."""
        self._file, self._size, self._kept = file, 0, {}
        self._groups: list[list[tuple[int, int, int, int]]] = []  # start, size, place in the file, packed size
        self.unpacked = 0
        for wanted in group_sizes:
            group: list[tuple[int, int, int, int]] = []
            while file.tell() < len(file) and (wanted is None or len(group) < wanted):
                size, packed = self._number(4), self._number(4)
                group.append((self._size, size, file.tell(), packed))
                file.seek(packed, 1)
                self._size += size
            self._groups.append(group)
            if file.tell() >= len(file):
                break

    def _number(self, size: int) -> int:
        return int.from_bytes(self._file.read(size), "little")

    def __len__(self) -> int:
        return self._size

    def __getitem__(self, item: slice) -> bytes:
        start, stop, _ = item.indices(self._size)
        parts = []
        for group in self._groups:
            wanted = [(at, size) for at, size, _, _ in group if at < stop and at + size > start]
            if any(at not in self._kept for at, _ in wanted):
                self._unpack(group, start, stop)
            parts += [self._kept[at][max(0, start - at) : stop - at] for at, _ in wanted]
        return b"".join(parts)

    def _unpack(self, group: list[tuple[int, int, int, int]], start: int, stop: int) -> None:
        unpacker, before = Xpress9(), deque(maxlen=_KEEP)
        for at, size, place, packed in group:
            if at >= stop:
                break
            self._file.seek(place)
            chunk = unpacker.decompress(self._file.read(packed), size)
            if len(chunk) != size:
                raise ValueError("a part of the model has the wrong size")
            self.unpacked += size
            if at + size > start:
                self._kept[at] = chunk
            else:
                before.append((at, chunk))
        self._kept.update(before)

    def close(self) -> None:
        self._kept.clear()
        self._file.close()


class _PartLoader(DataModelLoader):
    """Overrides pbixray's two unpackers (their names are private, hence the fixed version in requirements.txt)."""

    def _own_window(self, file: MappedFileWindow) -> MappedFileWindow:
        window = MappedFileWindow(self.file_path, file._offset, len(file))  # pbixray closes its own
        window.seek(_SIGNATURE)
        return window

    def _DataModelLoader__process_single_threaded(self, file) -> None:
        if not isinstance(file, MappedFileWindow):  # packed once more by the zip: it can't be read in parts
            return super()._DataModelLoader__process_single_threaded(file)
        self._data_model.decompressed_data = PartModel(self._own_window(file), [None])

    def _DataModelLoader__process_multi_threaded(self, file) -> None:
        if not isinstance(file, MappedFileWindow):
            return super()._DataModelLoader__process_multi_threaded(file)
        window = self._own_window(file)
        chunks, first_chunks, first_groups, groups, _ = (int.from_bytes(window.read(8), "little") for _ in range(5))
        # an empty group reads nothing, so a damaged file with billions of them would never end
        sizes = chain(
            repeat(first_chunks, first_groups if first_chunks else 0), repeat(chunks, groups if chunks else 0)
        )
        self._data_model.decompressed_data = PartModel(window, sizes)


def open_pbix(path: Path) -> PBIXRay:
    """The model of a .pbix, read in parts; if that fails for any reason, unpacked in full as pbixray does it."""
    # ponytail: swaps a module global, fine while Api opens one file at a time behind its lock
    core.DataModelLoader = _PartLoader
    try:
        return PBIXRay(str(path), on_disk=True)
    except Exception:  # noqa: BLE001 - whatever went wrong, the full way decides
        logging.getLogger(__name__).info("Reading the model in parts failed, unpacking all of it", exc_info=True)
    finally:
        core.DataModelLoader = DataModelLoader
    # on_disk: the unpacked model goes to a temporary file, not to memory
    return PBIXRay(str(path), on_disk=True)
