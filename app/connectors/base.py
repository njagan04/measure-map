"""The parts of a Power BI model as read from a file, before they become a lineage graph."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class Measure(BaseModel):
    id: str
    model_id: str
    name: str
    dax_expression: str
    table_id: str
    depends_on_measure_ids: list[str] = Field(default_factory=list)
    depends_on_column_ids: list[str] = Field(default_factory=list)
    depends_on_table_ids: list[str] = Field(default_factory=list)  # e.g. COUNTROWS(Sales)
    display_folder: str | None = None
    description: str | None = None
    # How the dependencies were obtained — becomes the lineage edge's
    # confidence: "declared" (metadata said so) | "engine" (the model's own
    # dependency view, e.g. INFO.CALCDEPENDENCY) | "parsed" (read out of the
    # expression text by us).
    dependency_source: str = "declared"


class Table(BaseModel):
    id: str
    model_id: str
    name: str
    source_ref: str | None = None
    kind: str = "table"  # import | calculated | auto_date | measures | parameter | table
    hidden: bool = False
    expression: str | None = None  # Power Query M or calculated-table DAX
    source_detail: dict[str, Any] = Field(default_factory=dict)
    depends_on_table_ids: list[str] = Field(default_factory=list)  # other queries / tables it's built from
    depends_on_column_ids: list[str] = Field(default_factory=list)


class Column(BaseModel):
    id: str
    table_id: str
    name: str
    data_type: str = "string"
    hidden: bool = False
    expression: str | None = None  # calculated column DAX
    depends_on_column_ids: list[str] = Field(default_factory=list)
    depends_on_measure_ids: list[str] = Field(default_factory=list)


class Relationship(BaseModel):
    id: str
    model_id: str
    from_table_id: str  # the "many" side (or either side of a one-to-one)
    from_column_id: str
    to_table_id: str  # the "one" side
    to_column_id: str
    cross_filter_direction: str = "single"  # single | both
    is_active: bool = True
    cardinality: str | None = None  # many-to-one | one-to-one | many-to-many

    @property
    def from_column(self) -> str:
        return _column_part(self.from_column_id)

    @property
    def to_column(self) -> str:
        return _column_part(self.to_column_id)


def _column_part(column_id: str) -> str:
    return column_id[column_id.rindex("[") + 1 : -1] if column_id.endswith("]") and "[" in column_id else column_id


def _cardinality_word(value: Any, default: str) -> str:
    """'M' / 'Many' / 2 -> 'many'; '1' / 'One' / 1 -> 'one'."""
    if value is None or (isinstance(value, float) and value != value):
        return default
    text = str(value).strip().lower()
    if text in ("m", "many", "2", "*"):
        return "many"
    if text in ("1", "one", "none"):
        return "one"
    return default


def _truthy(value: Any, default: bool = True) -> bool:
    """IsActive arrives as bool, 0/1, numpy ints or 'true'/'false' strings
    depending on the file format — bool('false') would be True."""
    if value is None or (isinstance(value, float) and value != value):
        return default
    if isinstance(value, str):
        text = value.strip().lower()
        return default if not text else text in ("true", "1", "yes")
    return bool(value)


def make_relationship(
    rel_id: str,
    model_id: str,
    from_table: str,
    from_column: str,
    to_table: str,
    to_column: str,
    *,
    from_cardinality: Any = None,
    to_cardinality: Any = None,
    cardinality: Any = None,
    cross_filter: Any = None,
    is_active: Any = True,
) -> Relationship:
    """Build a Relationship in one canonical shape whatever the source
    (pbixray 'M:1', TMSL fromCardinality/toCardinality, TMDL, INFO.VIEW):
    the many side is always 'from', cardinality reads 'many-to-one' /
    'one-to-one' / 'many-to-many', direction is 'single' or 'both'."""
    if cardinality and ":" in str(cardinality):
        from_cardinality, to_cardinality = str(cardinality).split(":", 1)
    elif cardinality and "-to-" in str(cardinality):
        from_cardinality, to_cardinality = str(cardinality).split("-to-", 1)
    fc = _cardinality_word(from_cardinality, "many")
    tc = _cardinality_word(to_cardinality, "one")
    if fc == "one" and tc == "many":
        # stored the other way round: keep "from" as the many side
        from_table, from_column, to_table, to_column = to_table, to_column, from_table, from_column
        fc, tc = tc, fc
    cross = str(cross_filter if cross_filter is not None else "").lower()
    return Relationship(
        id=str(rel_id),
        model_id=model_id,
        from_table_id=from_table,
        from_column_id=f"{from_table}[{from_column}]",
        to_table_id=to_table,
        to_column_id=f"{to_table}[{to_column}]",
        cross_filter_direction="both" if "both" in cross or cross == "2" else "single",
        is_active=_truthy(is_active),
        cardinality=f"{fc}-to-{tc}",
    )
