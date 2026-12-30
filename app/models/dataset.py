"""A table to compare: one sheet of an Excel file, or a CSV export."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class DatasetColumn(BaseModel):
    name: str
    dtype: str = "text"  # number | text | date | bool


class Dataset(BaseModel):
    name: str
    columns: list[DatasetColumn] = Field(default_factory=list)
    rows: list[dict[str, Any]] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)

    def column_names(self) -> list[str]:
        return [c.name for c in self.columns]
