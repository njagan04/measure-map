"""
Power BI Project (PBIP) reader and offline connector — Section 34's
"PBIP / TMDL" extraction mode.

A PBIP folder (File > Save as > Power BI project in Desktop, or a Fabric
git integration checkout) contains everything the REST API won't give you:

  <Name>.Report/definition/pages/<page>/page.json
  <Name>.Report/definition/pages/<page>/visuals/<visual>/visual.json   (PBIR)
  <Name>.SemanticModel/definition/tables/*.tmdl                       (TMDL)
  <Name>.SemanticModel/definition/relationships.tmdl

So with only files — no tenant, no sign-in — this gives full
visual -> measure -> column -> table -> source lineage and impact analysis.
It can't return *data* (nothing is computed offline): pair it with
exported files, or with the live PowerBIConnector, which uses this reader
for visual bindings.
"""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from app.connectors.base import (
    Relationship,
    make_relationship,
)
from app.connectors.look import look_of

_NAME = r"'(?:[^']|'')+'|[^\s=]+(?:\s+[^\s=]+)*?"
_OBJECT = re.compile(
    rf"^(table|measure|column|partition|calculationGroup|calculationItem|hierarchy)\s+({_NAME})\s*(=\s*(.*))?$"
)
_PROP = re.compile(r"^([A-Za-z][\w]*)\s*:\s*(.*)$")
_M_SOURCE = re.compile(
    r"(Sql\.Databases?\s*\([^)]*\)|Snowflake\.Databases\s*\([^)]*\)|Excel\.Workbook\s*\(\s*File\.Contents\s*\([^)]*\)"
    r"|Csv\.Document\s*\(\s*File\.Contents\s*\([^)]*\)|Web\.Contents\s*\([^)]*\)|SharePoint\.\w+\s*\([^)]*\)"
    r"|Odbc\.\w+\s*\([^)]*\)|Oracle\.Database\s*\([^)]*\)|PostgreSQL\.Database\s*\([^)]*\)"
    r"|GoogleBigQuery\.Database\s*\([^)]*\)|Databricks\.\w+\s*\([^)]*\)|AzureStorage\.\w+\s*\([^)]*\))"
)
# Power BI's QueryAggregateFunction enum -> the DAX function it stands for.
_AGG_FUNCTIONS = {
    0: "SUM",
    1: "AVERAGE",
    2: "DISTINCTCOUNT",
    3: "MIN",
    4: "MAX",
    5: "COUNTA",
    6: "MEDIAN",
    7: "STDEV.P",
    8: "VAR.P",
}
_AGG_LABELS = {
    "SUM": "Sum",
    "AVERAGE": "Average",
    "DISTINCTCOUNT": "Count",
    "MIN": "Min",
    "MAX": "Max",
    "COUNTA": "Count",
    "MEDIAN": "Median",
    "STDEV.P": "Standard deviation",
    "VAR.P": "Variance",
}
# QueryComparisonKind
_COMPARISONS = {0: "=", 1: ">", 2: ">=", 3: "<", 4: "<="}


def _unquote(name: str) -> str:
    name = name.strip()
    if name.startswith("'") and name.endswith("'"):
        return name[1:-1].replace("''", "'")
    return name


def _indent(line: str) -> int:
    raw = line[: len(line) - len(line.lstrip())]
    return raw.count("\t") + raw.count(" ") // 4


# ------------------------------------------------------------------- TMDL
@dataclass
class TmdlColumn:
    name: str
    data_type: str = "string"
    expression: str | None = None  # calculated column


@dataclass
class TmdlMeasure:
    name: str
    expression: str


@dataclass
class TmdlTable:
    name: str
    columns: list[TmdlColumn] = field(default_factory=list)
    measures: list[TmdlMeasure] = field(default_factory=list)
    source: str | None = None


@dataclass
class TmdlRelationship:
    id: str
    from_table: str
    from_column: str
    to_table: str
    to_column: str
    cross_filter: str = "single"
    is_active: bool = True
    from_cardinality: str = "many"
    to_cardinality: str = "one"

    def to_relationship(self, model_id: str) -> Relationship:
        return make_relationship(
            self.id,
            model_id,
            self.from_table,
            self.from_column,
            self.to_table,
            self.to_column,
            from_cardinality=self.from_cardinality,
            to_cardinality=self.to_cardinality,
            cross_filter=self.cross_filter,
            is_active=self.is_active,
        )


def parse_tmdl_table(text: str) -> TmdlTable | None:
    lines = text.replace("\r\n", "\n").split("\n")
    table: TmdlTable | None = None
    current: Any = None
    current_kind = None
    current_indent = 0
    expr_lines: list[str] = []
    in_fence = False

    def flush() -> None:
        nonlocal expr_lines
        if current is None or not expr_lines:
            expr_lines = []
            return
        expr = "\n".join(l.strip() for l in expr_lines).strip().strip("`").strip()
        if current_kind == "measure":
            current.expression = (current.expression + "\n" + expr).strip() if current.expression else expr
        elif current_kind == "column":
            current.expression = (current.expression or "") + expr
        elif current_kind == "partition" and table is not None:
            m = _M_SOURCE.search(expr)
            table.source = (m.group(1) if m else None) or table.source or "power_query"
        expr_lines = []

    for line in lines:
        stripped = line.strip()
        if in_fence:
            expr_lines.append(line)
            if stripped.endswith("```"):
                in_fence = False
            continue
        if not stripped or stripped.startswith("///") or stripped.startswith("//"):
            continue
        ind = _indent(line)
        m = _OBJECT.match(stripped)
        if m and (m.group(1) == "table" and ind == 0 or m.group(1) != "table" and ind == 1):
            flush()
            kind, name, rest = m.group(1), _unquote(m.group(2)), (m.group(4) or "").strip()
            if kind == "table":
                table = TmdlTable(name=name)
                current, current_kind = table, "table"
            elif table is not None and kind == "measure":
                current = TmdlMeasure(name=name, expression=rest.strip("`") if rest and rest != "```" else "")
                table.measures.append(current)
                current_kind = "measure"
            elif table is not None and kind == "column":
                current = TmdlColumn(name=name, expression=rest or None)
                table.columns.append(current)
                current_kind = "column"
            elif table is not None and kind == "partition":
                current, current_kind = object(), "partition"
            else:
                current, current_kind = None, None
            current_indent = ind
            if rest.startswith("```"):
                in_fence = not rest.endswith("```") or rest == "```"
            continue
        if current is None:
            continue
        prop = _PROP.match(stripped)
        if ind == current_indent + 1 and prop and current_kind == "column" and prop.group(1) == "dataType":
            flush()
            current.data_type = prop.group(2).strip()
            continue
        if ind == current_indent + 1 and (
            prop or stripped.startswith("source =") or stripped.startswith("annotation ")
        ):
            flush()
            if stripped.startswith("source =") and current_kind == "partition":
                rest = stripped[len("source =") :].strip()
                if rest:
                    expr_lines.append(rest)
            continue
        if ind >= current_indent + 2:
            expr_lines.append(line)
            if stripped.startswith("```") and not (len(stripped) > 3 and stripped.endswith("```")):
                in_fence = True
    flush()
    return table


def parse_tmdl_relationships(text: str) -> list[TmdlRelationship]:
    rels: list[TmdlRelationship] = []
    current: dict[str, str] = {}

    def done() -> None:
        if current.get("fromColumn") and current.get("toColumn"):
            ft, fc = _split_column(current["fromColumn"])
            tt, tc = _split_column(current["toColumn"])
            cf = current.get("crossFilteringBehavior", "oneDirection")
            rels.append(
                TmdlRelationship(
                    id=_unquote(current["id"]),
                    from_table=ft,
                    from_column=fc,
                    to_table=tt,
                    to_column=tc,
                    cross_filter="both" if "both" in cf.lower() else "single",
                    is_active=current.get("isActive", "true").lower() != "false",
                    from_cardinality=current.get("fromCardinality", "many"),
                    to_cardinality=current.get("toCardinality", "one"),
                )
            )

    for line in text.replace("\r\n", "\n").split("\n"):
        stripped = line.strip()
        if stripped.startswith("relationship "):
            done()
            current = {"id": stripped.split(None, 1)[1].strip()}
            continue
        prop = _PROP.match(stripped)
        if prop and current:
            current[prop.group(1)] = prop.group(2).strip()
    done()
    return rels


def _split_column(ref: str) -> tuple[str, str]:
    m = re.match(r"^('(?:[^']|'')+'|[^.]+)\.(.+)$", ref.strip())
    if not m:
        return ref, ref
    return _unquote(m.group(1)), _unquote(m.group(2))


# ------------------------------------------------------------------- PBIR
@dataclass
class FieldRef:
    entity: str
    property: str
    kind: str  # measure | column | aggregation
    aggregation: str | None = None

    def dax(self) -> str:
        from app.engine.dax import column_ref, measure_ref

        if self.kind == "measure":
            return measure_ref(self.property)
        if self.kind == "aggregation":
            return f"{self.aggregation or 'SUM'}({column_ref(self.entity, self.property)})"
        return column_ref(self.entity, self.property)

    def output_name(self) -> str:
        if self.kind == "aggregation":
            agg = self.aggregation or "SUM"
            return f"{_AGG_LABELS.get(agg, agg.title())} of {self.property}"
        return self.property

    def label(self) -> str:
        return measure_id(self.property) if self.kind == "measure" else column_id(self.entity, self.property)


@dataclass
class VisualDef:
    id: str
    title: str
    visual_type: str
    measures: list[FieldRef] = field(default_factory=list)  # values (measures or aggregated columns)
    group_by: list[FieldRef] = field(default_factory=list)  # category / rows / axis columns
    filters: list[FieldRef] = field(default_factory=list)  # visual-level filters
    also_uses: list[FieldRef] = field(default_factory=list)  # titles, colour rules, field parameters, sorting...
    box: list[float] = field(default_factory=list)  # x, y, width, height on the page
    text: str = ""  # what a text box says
    look: dict = field(default_factory=dict)  # colours, image, title shown or not (see look.py)
    z: int = 0  # its place from back to front
    chain: list[list] = field(default_factory=list)  # itself and its groups, see chain_of
    parts: list[dict] = field(default_factory=list)  # what is in each of its wells (axis, legend, values...)
    sort: str = ""  # "down" when its largest value comes first

    @property
    def hidden(self) -> bool:
        return any(hidden for _, hidden in self.chain)


def page_boxes(items: dict[str, tuple[dict, str | None]]) -> dict[str, list[float]]:
    """Where each item sits on its page, from name -> (position, name of its
    group). Items are drawn from back to front in the order returned."""

    def number(position: dict, key: str) -> float:
        value = position.get(key)
        return float(value) if isinstance(value, int | float) else 0.0

    def depth(name: str) -> list[float]:
        """What is in a group is stacked within the group."""
        path, seen = [], set()
        while name in items and name not in seen:
            seen.add(name)
            path.insert(0, number(items[name][0], "z"))
            name = items[name][1]
        return path

    out = {}
    for name in sorted(items, key=depth):
        position, group = items[name]
        x, y = number(position, "x"), number(position, "y")
        seen = {name}
        while group in items and group not in seen:  # a position is relative to the group around it
            seen.add(group)
            x, y, group = x + number(items[group][0], "x"), y + number(items[group][0], "y"), items[group][1]
        out[name] = [round(v, 1) for v in (x, y, number(position, "width"), number(position, "height"))]
    return out


def chain_of(items: dict[str, tuple[bool, str | None]], name: str) -> list[list]:
    """An item and the groups it is in, each as [name, hidden by itself], from name -> (hidden by itself, its group).
    It is hidden when any of them is."""
    chain: list[list] = []
    while name in items and all(name != seen for seen, _ in chain):
        chain.append([name, items[name][0]])
        name = items[name][1]
    return chain


def add_part(visual: VisualDef, role: str, ref: FieldRef, query_name: str | None, shown_as: str | None) -> None:
    """Note a field with the well it is in and the name the report gives it."""
    visual.parts.append(
        {
            "role": role,
            "id": ref.label(),
            "name": shown_as or ref.property,
            "measure": ref.kind in ("measure", "aggregation"),
            "query": query_name or "",
            "function": ref.aggregation if ref.kind == "aggregation" else None,
        }
    )


def sorted_by(query: dict) -> str:
    """ "down" when the largest value comes first."""
    try:
        first = query["sortDefinition"]["sort"][0]
        by_value = "Measure" in first["field"] or "Aggregation" in first["field"]
        return "down" if by_value and first.get("direction") == "Descending" else ""
    except (KeyError, IndexError, TypeError):
        return ""


def text_of(visual: dict) -> str:
    """The words in a text box."""
    try:
        paragraphs = visual["objects"]["general"][0]["properties"]["paragraphs"]
        return "\n".join("".join(str(r.get("value", "")) for r in p.get("textRuns", [])) for p in paragraphs).strip()
    except (KeyError, IndexError, TypeError, AttributeError):
        return ""


def _entity(expr: dict, aliases: dict[str, str] | None = None) -> str:
    ref = expr.get("SourceRef", {})
    if "Entity" in ref:
        return ref["Entity"]
    return (aliases or {}).get(ref.get("Source", ""), ref.get("Source", ""))


def _field_ref(field_json: dict, aliases: dict[str, str] | None = None) -> FieldRef | None:
    """A field reference from a PBIR projection or a legacy prototypeQuery
    select (which uses a short alias -> entity map)."""
    for kind in ("Measure", "Column"):
        if kind in field_json:
            node = field_json[kind]
            return FieldRef(
                entity=_entity(node.get("Expression", {}), aliases),
                property=node.get("Property", ""),
                kind=kind.lower(),
            )
    if "Aggregation" in field_json:
        inner = _field_ref(field_json["Aggregation"].get("Expression", {}), aliases)
        if inner:
            inner.kind = "aggregation"
            inner.aggregation = _AGG_FUNCTIONS.get(field_json["Aggregation"].get("Function", 0), "SUM")
            return inner
    if "Arithmetic" in field_json:  # "show value as": a percentage of the total, for example
        return _field_ref(field_json["Arithmetic"].get("Left", {}), aliases)
    if "HierarchyLevel" in field_json:
        # date hierarchy (Year/Quarter/Month...) -> the underlying date column
        hier = field_json["HierarchyLevel"].get("Expression", {}).get("Hierarchy", {})
        variation = hier.get("Expression", {}).get("PropertyVariationSource")
        if variation:
            return FieldRef(
                entity=_entity(variation.get("Expression", {}), aliases),
                property=variation.get("Property", ""),
                kind="column",
            )
        entity = _entity(hier.get("Expression", {}), aliases)
        level = field_json["HierarchyLevel"].get("Level", "")
        return FieldRef(entity=entity, property=level, kind="column")
    return None


def other_fields(raw: Any, visual: VisualDef, aliases: dict[str, str] | None = None) -> list[FieldRef]:
    """Fields a visual relies on without showing them: a measure as its title,
    a colour rule, a field parameter, the sort order. A `selector` only says
    which data point some formatting belongs to, so it isn't a use."""
    known = {f.label() for f in visual.measures + visual.group_by + visual.filters}
    out: dict[str, FieldRef] = {}

    def walk(node: Any, aliases: dict[str, str]) -> None:
        if isinstance(node, list):
            for item in node:
                walk(item, aliases)
        elif isinstance(node, dict):
            if isinstance(node.get("From"), list):
                aliases = {**aliases, **{f.get("Name"): f["Entity"] for f in node["From"] if f.get("Entity")}}
            for kind in ("Measure", "Column", "HierarchyLevel"):
                if isinstance(node.get(kind), dict):
                    ref = _field_ref({kind: node[kind]}, aliases)
                    if ref and ref.entity and ref.property and ref.label() not in known:
                        out.setdefault(ref.label(), ref)
            for key, value in node.items():
                if key != "selector":
                    walk(value, aliases)

    walk(raw, aliases or {})
    return list(out.values())


def filter_fields(filters: list, aliases: dict[str, str] | None = None) -> list[FieldRef]:
    out = []
    for f in filters or []:
        expr = f.get("field") or f.get("expression") or {}
        ref = _field_ref(expr, aliases)
        if ref and ref.property:
            out.append(ref)
    return out


def parse_visual_json(visual_id: str, raw: dict) -> VisualDef:
    visual = raw.get("visual", {})
    title = visual_id
    try:
        title_value = visual["visualContainerObjects"]["title"][0]["properties"]["text"]["expr"]["Literal"]["Value"]
        title = title_value.strip("'")
    except (KeyError, IndexError, TypeError):
        title = visual.get("title", {}).get("text", visual_id) if isinstance(visual.get("title"), dict) else visual_id
    definition = VisualDef(
        id=visual_id, title=title, visual_type=visual.get("visualType", "unknown"), text=text_of(visual)
    )
    definition.look = look_of(visual.get("objects"), visual.get("visualContainerObjects"))
    for role, bucket in visual.get("query", {}).get("queryState", {}).items():
        for projection in bucket.get("projections", []):
            ref = _field_ref(projection.get("field", {}))
            if ref is None:
                continue
            add_part(definition, role, ref, projection.get("queryRef"), projection.get("displayName"))
            if ref.kind in ("measure", "aggregation"):
                definition.measures.append(ref)
            else:
                definition.group_by.append(ref)
    definition.sort = sorted_by(visual.get("query", {}))
    raw_filters = raw.get("filterConfig", {}).get("filters", [])
    definition.filters = filter_fields(raw_filters)
    definition.also_uses = other_fields([visual, raw_filters], definition)
    return definition


def parse_visuals(raws: dict[str, dict]) -> list[VisualDef]:
    """Everything on a page, back to front. Groups only move what is in them."""
    names = {raw.get("name", key): key for key, raw in raws.items()}
    boxes = page_boxes({n: (raws[k].get("position", {}), raws[k].get("parentGroupName")) for n, k in names.items()})
    states = {n: (raws[k].get("isHidden") is True, raws[k].get("parentGroupName")) for n, k in names.items()}
    out = []
    for name, box in boxes.items():
        raw = raws[names[name]]
        if "visualGroup" not in raw:
            visual = parse_visual_json(names[name], raw)
            visual.box = box
            visual.chain = chain_of(states, name)
            out.append(visual)
    return out


class PbipProject:
    def __init__(self, root: Path):
        self.root = Path(root)
        if not self.root.exists():
            raise FileNotFoundError(f"PBIP folder not found: {self.root}")
        if self.root.name.endswith(".Report"):
            self.report_dirs = [self.root]
            self.model_dirs = sorted(self.root.parent.glob("*.SemanticModel"))
        else:
            self.report_dirs = sorted(self.root.glob("*.Report"))
            self.model_dirs = sorted(self.root.glob("*.SemanticModel"))
        self._models: dict[str, tuple[list[TmdlTable], list[TmdlRelationship]]] = {}

    @staticmethod
    def stem(path: Path) -> str:
        return path.name.rsplit(".", 1)[0]

    def model_for_report(self, report_dir: Path) -> Path | None:
        pbir = report_dir / "definition.pbir"
        if pbir.exists():
            try:
                ref = (
                    json.loads(pbir.read_text(encoding="utf-8"))
                    .get("datasetReference", {})
                    .get("byPath", {})
                    .get("path")
                )
                if ref:
                    # the project file isn't trusted: compare names, never look at the path it gives
                    # (\\server\share would send that server the person's Windows sign-in)
                    wanted = Path(os.path.normpath(report_dir / ref))
                    for m in self.model_dirs:
                        if Path(os.path.normpath(m)) == wanted:
                            return m
            except json.JSONDecodeError:
                pass
        same = [m for m in self.model_dirs if self.stem(m) == self.stem(report_dir)]
        return (same or self.model_dirs or [None])[0]

    def pages(self, report_dir: Path) -> list[tuple[str, str]]:
        pages_dir = report_dir / "definition" / "pages"
        if not pages_dir.exists():
            return []
        order: list[str] = []
        meta = pages_dir / "pages.json"
        if meta.exists():
            order = json.loads(meta.read_text(encoding="utf-8")).get("pageOrder", [])
        found = []
        for page_dir in sorted(p for p in pages_dir.iterdir() if p.is_dir()):
            page_json = page_dir / "page.json"
            name = page_dir.name
            if page_json.exists():
                name = json.loads(page_json.read_text(encoding="utf-8")).get("displayName", name)
            found.append((page_dir.name, name))
        found.sort(key=lambda p: order.index(p[0]) if p[0] in order else len(order))
        return found

    def visuals(self, report_dir: Path, page_id: str) -> list[VisualDef]:
        pages_dir = report_dir / "definition" / "pages"
        if not pages_dir.exists() or page_id not in {p.name for p in pages_dir.iterdir()}:
            raise ValueError(f"page {page_id} not found")
        visuals_dir = pages_dir / page_id / "visuals"
        if not visuals_dir.exists():
            return []
        raws = {}
        for vdir in sorted(p for p in visuals_dir.iterdir() if p.is_dir()):
            vjson = vdir / "visual.json"
            if vjson.exists():
                raws[vdir.name] = json.loads(vjson.read_text(encoding="utf-8"))
        return parse_visuals(raws)

    def model(self, model_dir: Path) -> tuple[list[TmdlTable], list[TmdlRelationship]]:
        key = str(model_dir)
        if key not in self._models:
            definition = model_dir / "definition"
            tables = []
            for tmdl in sorted((definition / "tables").glob("*.tmdl")):
                t = parse_tmdl_table(tmdl.read_text(encoding="utf-8"))
                if t:
                    tables.append(t)
            rel_file = definition / "relationships.tmdl"
            rels = parse_tmdl_relationships(rel_file.read_text(encoding="utf-8")) if rel_file.exists() else []
            self._models[key] = (tables, rels)
        return self._models[key]


# -------------------------------------------------------------- connector
def column_id(table: str, column: str) -> str:
    return f"{table}[{column}]"


def measure_id(name: str) -> str:
    return f"[{name}]"
