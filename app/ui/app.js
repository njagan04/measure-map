"use strict";
// The page of the app. It calls Python through window.pywebview.api (see app/main.py).
// Names come from files that aren't trusted, so text is only ever set as text: never build HTML from it.

const $ = (id) => document.getElementById(id);
const TYPE = { DATA_SOURCE: "source", TABLE: "table", COLUMN: "column", MEASURE: "measure", VISUAL: "visual", PAGE: "page", MISSING: "missing" };
const number = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });
const num = (v) => (v == null ? "–" : number.format(v));
const by = (key) => (a, b) => String(a[key]).localeCompare(String(b[key]), undefined, { numeric: true });
const plural = (n, word) => `${num(n)} ${word}${n === 1 ? "" : "s"}`;

function h(tag, props = {}, ...kids) {
  const svg = ["svg", "path"].includes(tag);
  const el = svg ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "color") el.style.setProperty("--c", `var(--${v})`);
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}
const dot = (type) => { const d = h("span", { class: "dot" }); d.style.background = `var(--${type})`; return d; };

let model = null; // the open file: pages, tables, measures, relationships, things to check
let view = "lineage";
let current = null; // the lineage on screen
let past = []; // what was on screen before, for Back
let zoom = 1;
let open = new Set(); // unfolded pages and tables
let info = new Map(); // id -> measure, table, column or visual
const compare = { left: null, right: null, out: null, tolerance: 0 };

// ------------------------------------------------------------ calls to Python
let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 7000);
}
async function call(message, method, ...args) {
  $("busy").textContent = message;
  const wait = setTimeout(() => ($("busy").hidden = false), 150);
  try {
    return await window.pywebview.api[method](...args);
  } catch (e) {
    toast(e.message || String(e));
    return undefined; // null means the person closed the dialog
  } finally {
    clearTimeout(wait);
    $("busy").hidden = true;
  }
}

// ------------------------------------------------------------------ open file
async function openWith(method, ...args) {
  const data = await call("Reading the file. A large one can take a minute.", method, ...args);
  if (data) show(data);
}
function show(data) {
  model = data;
  current = null;
  past = [];
  open = new Set();
  info = new Map();
  for (const t of data.tables) {
    info.set(t.id, t);
    for (const c of t.columns) info.set(c.id, c);
  }
  for (const m of data.measures) info.set(m.id, m);
  for (const p of data.pages) {
    info.set(p.id, p);
    for (const v of p.visuals) info.set(v.id, { ...v, page: p.id });
  }
  if (view === "compare") view = "lineage";
  if (data.warnings.length) toast(data.warnings.join(" "));
  const first = data.pages.find((p) => p.visuals.length) || data.measures[0] || data.tables[0];
  render();
  if (first) go(first.id);
}

// --------------------------------------------------------------------- frame
function render() {
  $("main").className = model && view !== "compare" ? "" : "wide";
  $("file").textContent = model ? model.name : "";
  $("refresh").disabled = !model;
  $("export").disabled = view === "compare" ? !compare.out?.result : view === "model" || !current;
  document.querySelectorAll("[data-view]").forEach((b) => {
    b.classList.toggle("on", b.dataset.view === view);
    b.setAttribute("aria-current", b.dataset.view === view);
  });
  if (view === "compare") return renderCompare();
  if (!model) return renderWelcome();
  renderTrees();
  if (view === "model") renderModel();
  else renderLineage();
}

async function renderWelcome() {
  const files = (await window.pywebview.api.recent()) || [];
  if (model || view === "compare") return;
  $("view").replaceChildren(
    h("div", { class: "sheet" },
      h("div", { class: "empty" },
        h("h1", {}, "See where every number comes from"),
        h("p", { class: "soft" }, "Your file is only read. It is never changed, copied or sent anywhere."),
        h("button", { class: "go", onclick: () => openWith("open") }, "Open a Power BI file"),
        files.map((f) =>
          h("div", { class: "file" },
            h("button", { onclick: () => openWith("open_recent", f.id) }, h("b", {}, f.name), h("br"), h("span", { class: "soft" }, f.path)),
            h("button", { title: "Remove from this list", "aria-label": `Remove ${f.name} from this list`, onclick: async () => { await call("", "forget", f.id); render(); } }, "✕"),
          )),
      )),
  );
}

// --------------------------------------------------------------------- trees
function tree(list, groups) {
  const needle = $("search").value.trim().toLowerCase();
  const item = (x) =>
    h("button", { class: current?.id === x.id ? "on" : "", title: x.name, onclick: () => go(x.id) }, dot(x.type), h("span", {}, x.name), x.note != null && h("small", {}, x.note));
  const rows = [];
  for (const g of groups) {
    const own = g.name.toLowerCase().includes(needle);
    const kids = needle && !own ? g.kids.filter((k) => k.name.toLowerCase().includes(needle)) : g.kids;
    if (needle && !own && !kids.length) continue;
    const unfolded = open.has(g.id) || (needle && !own);
    rows.push(
      h("div", { class: "row" },
        h("button", { class: "fold", "aria-expanded": String(!!unfolded), "aria-label": `Show what is in ${g.name}`, onclick: () => { open.has(g.id) ? open.delete(g.id) : open.add(g.id); renderTrees(); } }, unfolded ? "⌄" : "›"),
        item(g)),
      unfolded && h("div", { class: "kids" }, kids.map(item)),
    );
  }
  list.replaceChildren(...rows.filter(Boolean));
  if (!rows.length) list.replaceChildren(h("p", { class: "soft" }, "Nothing found."));
}
function renderTrees() {
  tree($("report"), model.pages.map((p) => ({
    id: p.id, name: p.name + (p.hidden ? " (hidden)" : ""), type: "PAGE", note: p.visuals.length,
    kids: p.visuals.map((v) => ({ id: v.id, name: v.title, type: "VISUAL" })),
  })));
  const measures = Map.groupBy(model.measures, (m) => m.table);
  tree($("data"), model.tables.filter((t) => t.kind !== "auto_date").map((t) => ({
    id: t.id, name: t.name, type: "TABLE",
    kids: [
      ...(measures.get(t.id) || []).map((m) => ({ id: m.id, name: m.name, type: "MEASURE", note: m.unused ? "unused" : m.used_by_visuals })),
      ...t.columns.map((c) => ({ id: c.id, name: c.name, type: "COLUMN", note: c.used ? null : "unused" })),
    ],
  })));
}

// ------------------------------------------------------------------- lineage
async function go(id, back = false) {
  const result = await call("Following the lineage…", "trace", id);
  if (!result) return;
  if (!back && current && current.id !== id) past.push(current.id);
  current = result;
  view = "lineage";
  const at = info.get(id);
  for (const p of model.pages) if (p.visuals.some((v) => v.id === id)) open.add(p.id);
  if (at?.table) open.add(at.table);
  const column = model.tables.find((t) => t.columns.some((c) => c.id === id));
  if (column) open.add(column.id);
  render();
  renderDetails(result);
  document.querySelectorAll(".tree .on").forEach((b) => b.scrollIntoView({ block: "nearest" }));
}

/** Lanes from left (source) to right (report). Fields sit in a card for their table, visuals in one for their page. */
function lineageLanes(r) {
  const tables = new Map(model.tables.map((t) => [t.id, t]));
  const lanes = { table: ["Tables"], calc: ["Calculated tables"], measure: ["Measures"], later: ["Measures that use it"], pick: ["Field parameters"], report: ["Report"] };
  const cards = new Map();
  const card = (lane, id, name, type) => {
    const key = `${lane} ${id}`;
    if (!cards.has(key)) { cards.set(key, { id, name, type, rows: [] }); lanes[lane].push(cards.get(key)); }
    return cards.get(key);
  };
  const tableLane = (id) => ({ calculated: "calc", parameter: "pick" })[tables.get(id)?.kind] || "table";
  const later = r.type === "MEASURE";
  for (const n of [...r.nodes].sort(by("name"))) {
    if (n.type === "DATA_SOURCE") continue; // shown in the card of the table it loads
    if (n.type === "TABLE") card(tableLane(n.id), n.id, n.name, n.type);
    else if (n.type === "COLUMN") card(tableLane(n.where), n.where, tables.get(n.where)?.name ?? n.where, "TABLE").rows.push(n);
    else if (n.type === "MEASURE") card(later && n.side === "down" ? "later" : "measure", n.where, tables.get(n.where)?.name ?? n.where, "TABLE").rows.push(n);
    else if (n.type === "VISUAL") card("report", info.get(n.id).page, n.where, "PAGE").rows.push(n);
    else card("table", "?", "Not in the model", "MISSING").rows.push(n);
  }
  if (!r.nodes.some((n) => n.type === "MEASURE" && n.side !== "down")) lanes.measure = [];
  // the server is the same for most tables: show what differs, the table or file
  for (const c of lanes.table.slice(1)) c.source = tables.get(c.id)?.source?.split(/[/\\]/).pop();
  return Object.values(lanes).filter((l) => l.length > 1).map(([title, ...cards]) => ({ title, cards }));
}

/** Draws lanes of cards. Lines join whole cards; picking a row shows its own lines. */
function draw(board, lanes, edges, root, onpick, onopen) {
  const home = new Map(); // id -> the card it is in
  for (const l of lanes) for (const c of l.cards) { if (!home.has(c.id)) home.set(c.id, c); }
  for (const l of lanes) for (const c of l.cards) for (const n of c.rows) home.set(n.id, c);
  edges = edges.filter((e) => home.has(e.from) && home.has(e.to) && e.from !== e.to);
  const before = Map.groupBy(edges, (e) => e.to), after = Map.groupBy(edges, (e) => e.from);

  // put each card near the ones it is joined to, so fewer lines cross
  const joined = new Map();
  for (const e of edges) {
    const a = home.get(e.from), b = home.get(e.to);
    if (a !== b) { joined.set(a, [...(joined.get(a) || []), b]); joined.set(b, [...(joined.get(b) || []), a]); }
  }
  for (let i = 0; i < 2; i++) {
    const place = new Map(lanes.flatMap((l) => l.cards.map((c, j) => [c, (j + 0.5) / l.cards.length])));
    const score = (c) => { const near = joined.get(c) || []; return near.length ? near.reduce((s, x) => s + place.get(x), 0) / near.length : 1; };
    for (const l of lanes) { const s = new Map(l.cards.map((c) => [c, score(c)])); l.cards.sort((a, b) => s.get(a) - s.get(b)); }
  }

  const spots = new Map(); // id -> its element
  const pickable = (id, props, ...kids) => {
    const el = h("button", { ...props, onclick: () => { mark(id); onpick(id); }, ondblclick: () => onopen(id), onkeydown: (e) => e.key === "Enter" && e.ctrlKey && onopen(id) }, ...kids);
    if (!spots.has(id)) spots.set(id, el);
    return el;
  };
  const cardEl = (c) => {
    const title = h("span", {}, c.name);
    const head = c.id === "?" ? h("div", { class: "head" }, title) : pickable(c.id, { class: `head ${c.id === root ? "root" : ""}`, title: c.name }, title, c.sub && h("small", {}, c.sub));
    const rows = c.rows.map((n) => pickable(n.id, { class: `field ${n.id === root || (n.side === "root" && lanes.length > 1 && current?.type !== "PAGE") ? "root" : ""}`, title: n.name }, dot(n.type), h("span", {}, n.name)));
    const el = h("div", { class: "card", color: c.type }, head, c.source && h("div", { class: "source", title: info.get(c.id)?.source }, `from ${c.source}`), rows);
    if (rows.length > 14 && c.rows.every((n) => n.id !== root) && lanes.some((l) => l.cards.length > 6 && l.cards.includes(c))) {
      rows.slice(10).forEach((x) => (x.hidden = true));
      el.append(h("button", { class: "field more", onclick: (e) => { rows.forEach((x) => (x.hidden = false)); e.currentTarget.remove(); lines(); } }, `Show ${rows.length - 10} more`));
    }
    c.el = el;
    return el;
  };
  const svg = h("svg", { class: "lines" });
  const sheet = h("div", { class: "lanes" }, svg, lanes.map((l) => h("div", { class: "lane" }, h("h3", {}, l.title), l.cards.map(cardEl))));
  board.replaceChildren(sheet);

  let near = null; // ids on the picked line, or null
  function lines() {
    const base = sheet.getBoundingClientRect();
    const box = (el) => { const r = el.getBoundingClientRect(); return { l: (r.left - base.left) / zoom, r: (r.right - base.left) / zoom, y: (r.top + r.height / 2 - base.top) / zoom }; };
    const spot = (id) => { const el = spots.get(id); return el.offsetParent ? el : home.get(id).el; };
    const seen = new Map();
    for (const e of edges) {
      const hot = near && near.has(e.from) && near.has(e.to);
      const a = hot ? spot(e.from) : home.get(e.from).el, b = hot ? spot(e.to) : home.get(e.to).el;
      if (home.get(e.from) === home.get(e.to) && !hot) continue;
      if (home.get(e.from).id === e.to || home.get(e.to).id === e.from) continue; // a field and its own table's card
      const key = hot ? `${e.from}>${e.to}` : a;
      if (!hot) { if (!seen.has(a)) seen.set(a, new Map()); const old = seen.get(a).get(b); seen.get(a).set(b, { a, b, filter: e.filter && (old?.filter ?? true) }); }
      else seen.set(key, { a, b, filter: e.filter, hot });
    }
    const all = [...seen.values()].flatMap((x) => (x instanceof Map ? [...x.values()] : [x])).sort((x, y) => (x.hot ? 1 : 0) - (y.hot ? 1 : 0));
    svg.replaceChildren(...all.map(({ a, b, filter, hot }) => {
      const p = box(a), q = box(b);
      const same = Math.abs(p.l - q.l) < 40; // both in one lane: go around the right side
      const [x1, x2] = same ? [p.r, q.r] : p.l < q.l ? [p.r, q.l] : [p.l, q.r];
      const bend = same ? 26 : (x2 - x1) / 2;
      return h("path", { class: `link ${filter ? "filter" : ""} ${hot ? "near" : near ? "far" : ""}`, d: `M${x1} ${p.y}C${x1 + bend} ${p.y} ${x2 + (same ? bend : -bend)} ${q.y} ${x2} ${q.y}` });
    }));
    svg.setAttribute("width", sheet.scrollWidth);
    svg.setAttribute("height", sheet.scrollHeight);
  }
  function mark(id) {
    near = id && new Set([id]);
    if (id) for (const [side, end] of [[before, "from"], [after, "to"]]) {
      const todo = [id], seen = new Set(todo);
      while (todo.length) for (const e of side.get(todo.pop()) || []) if (!seen.has(e[end])) { seen.add(e[end]); near.add(e[end]); todo.push(e[end]); }
    }
    sheet.classList.toggle("picked", !!id);
    for (const [key, el] of spots) { el.classList.toggle("near", !!near?.has(key)); el.classList.toggle("chosen", key === id); }
    lines();
  }
  sheet.addEventListener("click", (e) => { if (!e.target.closest("button")) mark(null); });
  board.size = (z) => { zoom = Math.min(1.6, Math.max(0.4, z)); sheet.style.zoom = zoom; lines(); };
  zoom = 1;
  board.size(Math.min(1, Math.max(0.75, (board.clientWidth - 24) / sheet.scrollWidth)));
  spots.get(root)?.scrollIntoView({ block: "center", inline: "center" });
}
const zoomTools = (board) => [
  h("button", { class: "tool", "aria-label": "Zoom out", onclick: () => board.size(zoom / 1.15) }, "−"),
  h("button", { class: "tool", "aria-label": "Zoom in", onclick: () => board.size(zoom * 1.15) }, "+"),
];
function newBoard() {
  const board = h("div", { class: "board" });
  board.addEventListener("wheel", (e) => { if (e.ctrlKey) { e.preventDefault(); board.size(zoom * (e.deltaY < 0 ? 1.1 : 0.9)); } }, { passive: false });
  return board;
}
function renderLineage() {
  if (!current) return $("view").replaceChildren(h("div", { class: "sheet" }, h("div", { class: "empty soft" }, "Pick a page, visual, measure or column.")));
  const board = newBoard();
  $("view").replaceChildren(
    h("div", { class: "sheet" },
      h("header", {},
        h("button", { class: "tool", disabled: !past.length, onclick: () => go(past.pop(), true) }, "← Back"),
        h("div", {}, h("h1", {}, current.name), h("span", { class: "soft" }, "Click anything to follow its line. Double-click to see its own lineage.")),
        zoomTools(board)),
      board));
  if (!current.nodes.length) return board.replaceChildren(h("div", { class: "empty soft" }, "This page has no visuals that show data."));
  draw(board, lineageLanes(current), current.edges, current.id, details, go);
}

// ------------------------------------------------------------------- details
async function details(id) {
  if (!info.has(id)) return missing(id);
  const result = await call("", "trace", id);
  if (result) renderDetails(result);
}
function missing(id) {
  $("details").replaceChildren(h("h2", {}, "Details"), h("b", {}, id), h("p", { class: "bad" }, "The report uses this field, but the model doesn't have it. It was renamed or removed."));
}
function renderDetails(r) {
  const x = info.get(r.id) || {};
  const map = new Map(r.nodes.map((n) => [n.id, n]));
  const chip = (n, note) => h("button", { class: "chip", title: "Show its lineage", onclick: () => (n.type === "MISSING" ? missing(n.id) : go(n.id)) }, dot(n.type), h("span", { class: n.type === "MISSING" ? "bad" : "" }, n.name), note && h("small", {}, note));
  const list = (title, nodes, note) => nodes.length ? [h("h3", {}, `${title} (${nodes.length})`), nodes.sort(by("name")).map((n) => chip(n, note?.(n)))] : [];
  const into = r.edges.filter((e) => e.to === r.id);
  const direct = new Set(r.edges.filter((e) => e.from === r.id).map((e) => e.to));
  const down = r.nodes.filter((n) => n.side === "down");
  const through = (n) => (direct.has(n.id) ? null : "indirectly");
  const pages = Map.groupBy(down.filter((n) => n.type === "VISUAL"), (n) => n.where);
  const where = map.get(r.id)?.where;
  const out = [
    h("h2", {}, "Details"),
    h("b", {}, r.name),
    h("div", { class: "soft" }, dot(r.type), ` ${TYPE[r.type]}${where ? ` · ${where}` : ""}${x.data_type ? ` · ${x.data_type}` : ""}${x.rows != null ? ` · ${plural(x.rows, "row")}` : ""}`),
    current?.id !== r.id && h("p", {}, h("button", { class: "tool", onclick: () => go(r.id) }, "Show its lineage")),
    x.description && h("p", {}, x.description),
    x.unresolved?.length && h("p", { class: "bad" }, `Not found in the model: ${x.unresolved.join(", ")}`),
    x.expression && [h("h3", {}, x.steps?.length ? "Power Query" : "Formula"), h("pre", {}, x.expression.trim())],
    x.explanation && [h("h3", {}, "In plain words"), h("p", {}, x.explanation)],
    x.summary && [h("h3", {}, "Loaded from"), h("p", {}, x.source || x.summary)],
  ];
  if (r.impact) {
    const seen = down.filter((n) => n.type === "VISUAL").length;
    out.push(
      h("h3", {}, "If you change it ", h("span", { class: `risk ${r.impact.risk}` }, `${r.impact.risk.toLowerCase()} risk`)),
      h("p", {}, down.length ? `${plural(seen, "visual")} on ${plural(pages.size, "page")} and ${plural(down.length - seen, "other field")} use it.` : "Nothing in this report uses it directly."),
      ...[...pages].sort((a, b) => a[0].localeCompare(b[0])).flatMap(([page, nodes]) => list(page, nodes, through)),
      ...list("Measures", down.filter((n) => n.type === "MEASURE"), through),
      ...list("Columns and tables", down.filter((n) => ["COLUMN", "TABLE"].includes(n.type)), through),
      r.impact.joins.length && [h("h3", {}, "Relationships"), r.impact.joins.map((j) => h("p", {}, j))],
      ...list("May be affected", r.impact.maybe, (n) => n.where),
    );
  }
  if (r.type === "PAGE") out.push(...list("Visuals", r.nodes.filter((n) => n.side === "root")));
  const from = (filter) => into.filter((e) => e.filter === filter).map((e) => map.get(e.from)).filter((n) => n.type !== "DATA_SOURCE");
  out.push(...list(r.type === "VISUAL" ? "Shows" : "Built from", from(false), (n) => (r.type === "TABLE" ? null : n.where)), ...list("Filtered by", from(true), (n) => n.where));
  $("details").replaceChildren(...out.flat(3).filter(Boolean));
  $("details").scrollTop = 0;
}

// --------------------------------------------------------------------- model
function renderModel() {
  const board = newBoard();
  const joined = new Set(model.relationships.flatMap((r) => [r.from_table, r.to_table]));
  const edges = model.relationships.map((r) => ({ from: r.to_table, to: r.from_table, filter: !r.active }));
  // a table sits one lane after the furthest lookup table that filters it
  const before = Map.groupBy(edges, (e) => e.to), lane = new Map(), busy = new Set();
  const rank = (id) => {
    if (lane.has(id)) return lane.get(id);
    if (busy.has(id)) return 0; // tables that filter each other
    busy.add(id);
    const at = Math.max(0, ...(before.get(id) || []).map((e) => rank(e.from) + 1));
    busy.delete(id);
    lane.set(id, at);
    return at;
  };
  const lanes = [];
  for (const t of model.tables.filter((t) => joined.has(t.id))) {
    const at = rank(t.id);
    (lanes[at] ??= { title: at ? "Filtered by the tables before" : "Lookup tables", cards: [] }).cards.push({ id: t.id, name: t.name, type: "TABLE", rows: [], sub: t.rows != null ? plural(t.rows, "row") : plural(t.column_count, "column") });
  }
  const checks = model.insights;
  $("view").replaceChildren(
    h("div", { class: "sheet" },
      h("header", {},
        h("div", {}, h("h1", {}, "Model"), h("span", { class: "soft" }, "Lookup tables on the left filter the tables to their right. Dashed: inactive relationship.")),
        zoomTools(board)),
      board,
      h("div", { class: "scroll" },
        h("h3", {}, checks.length ? `Things to check (${checks.length})` : "Nothing to check: the model passed every test."),
        checks.map((c) =>
          h("details", {},
            h("summary", {}, h("span", { class: c.severity === "high" ? "bad" : "soft" }, `${c.severity} · `), c.title),
            h("p", { class: "soft" }, c.detail),
            (c.items || []).map((i) => (info.has(i) ? h("button", { class: "chip", onclick: () => go(i) }, i) : h("p", {}, i))))))));
  if (lanes.length) draw(board, lanes.filter(Boolean), edges, null, details, go);
  else board.replaceChildren(h("p", { class: "empty soft" }, "This model has no relationships."));
}

// ------------------------------------------------------------------- compare
const RESULT = { MATCH: ["Match", "ok"], MISMATCH: ["Different", "bad"], ONLY_LEFT: ["Only in Power BI", "bad"], ONLY_RIGHT: ["Only in Excel", "bad"] };
async function pick(side) {
  const file = await call("Reading the file…", "compare_pick", side);
  if (!file) return;
  compare[side] = { ...file, sheet: file.sheets[0] };
  compare.out = null;
  renderCompare();
}
async function run(config) {
  const out = await call("Comparing…", "compare", { left: compare.left.sheet, right: compare.right.sheet }, config || null);
  if (out) { compare.out = out; render(); }
}
function renderCompare() {
  const side = (key, label) => {
    const f = compare[key];
    return h("div", {}, h("h3", {}, label),
      h("button", { class: "pick", onclick: () => pick(key) }, f ? f.name : "Choose a file…"),
      h("select", { disabled: !f || f.sheets.length < 2, "aria-label": `${label} sheet`, onchange: (e) => { f.sheet = e.target.value; compare.out = null; render(); } },
        (f?.sheets || ["Sheet"]).map((s) => h("option", { selected: f?.sheet === s }, s))));
  };
  $("view").replaceChildren(
    h("div", { class: "sheet" },
      h("header", {}, h("div", {}, h("h1", {}, "Reconcile"), h("span", { class: "soft" }, "Export the visual's data from Power BI, then compare it with your Excel file."))),
      h("div", { class: "scroll" },
        h("div", { class: "sides" }, side("left", "Power BI export"), side("right", "Excel"),
          h("button", { class: "go", disabled: !compare.left || !compare.right, onclick: () => run() }, "Compare")),
        compare.out && [columnPairs(compare.out), compare.out.result && results(compare.out.result)].flat())));
}
function columnPairs(out) {
  const config = out.config;
  const select = (pair, key) => h("select", { "aria-label": key, onchange: (e) => (pair[key] = e.target.value) }, out.columns[key].map((c) => h("option", { selected: pair[key] === c }, c)));
  const rows = (name, label) => config[name].flatMap((pair, i) => {
    pair.label = null;
    return [h("span", { class: "soft" }, label), select(pair, "left"), select(pair, "right"), h("button", { "aria-label": "Remove", onclick: () => { config[name].splice(i, 1); renderCompare(); } }, "✕")];
  });
  const add = (name) => () => { config[name].push({ left: out.columns.left[0], right: out.columns.right[0] }); renderCompare(); };
  const again = () => {
    config.value_columns.forEach((v) => (v.tolerance_abs = compare.tolerance));
    run(config);
  };
  return h("details", { open: !out.result },
    h("summary", {}, out.result ? "Columns compared" : "Choose which columns to compare"),
    h("div", { class: "pairs" }, rows("key_columns", "Match on"), rows("value_columns", "Compare")),
    h("p", {},
      h("button", { class: "tool", onclick: add("key_columns") }, "+ Match on"), " ",
      h("button", { class: "tool", onclick: add("value_columns") }, "+ Compare"), " ",
      h("label", {}, "Ignore differences up to ", (() => { const i = h("input", { type: "number", min: 0, step: "any", value: compare.tolerance, onchange: (e) => (compare.tolerance = Math.max(0, Number(e.target.value) || 0)) }); i.style.width = "90px"; return i; })()), " ",
      h("button", { class: "go", disabled: !config.value_columns.length, onclick: again }, "Compare again")));
}
function results(r) {
  const s = r.summary;
  return [
    h("div", { class: "sum" },
      [["Match", s.matched, "ok"], ["Different", s.mismatched, s.mismatched ? "bad" : ""], ["Only in Power BI", s.only_left, s.only_left ? "bad" : ""], ["Only in Excel", s.only_right, s.only_right ? "bad" : ""]]
        .map(([label, n, cls]) => h("div", {}, h("b", { class: cls }, num(n)), label))),
    h("table", {}, h("tr", {}, ["Total", "Power BI", "Excel", "Difference"].map((t, i) => h("th", { class: i ? "n" : "" }, t))),
      r.value_summaries.map((v) => h("tr", {}, h("td", {}, v.label), h("td", { class: "n" }, num(v.total_left)), h("td", { class: "n" }, num(v.total_right)), h("td", { class: `n ${Math.abs(v.difference) > 1e-6 ? "bad" : ""}` }, num(v.difference))))),
    r.hypotheses.length ? h("h3", {}, "Most likely causes") : null,
    r.hypotheses.slice(0, 3).map((c) => h("details", {}, h("summary", {}, c.title), c.facts.map((f) => h("p", {}, f)), h("p", { class: "soft" }, c.suggested_action))),
    [...new Set([...r.warnings, ...compare.out.notes])].map((w) => h("p", { class: "soft" }, w)),
    h("h3", {}, r.row_count > r.rows.length ? `Rows: first ${num(r.rows.length)} of ${num(r.row_count)}. Export has them all.` : "Rows"),
    h("table", {},
      h("tr", {}, h("th", {}, "Result"), r.keys.map((k) => h("th", {}, k)), r.values.flatMap((v) => [`${v}: Power BI`, `${v}: Excel`, "Difference"]).map((t) => h("th", { class: "n" }, t))),
      r.rows.map((row) => h("tr", {}, h("td", { class: RESULT[row.status][1] }, RESULT[row.status][0]), r.keys.map((k) => h("td", {}, String(row.keys[k] ?? ""))),
        row.cells.flatMap((c) => [c.left, c.right, c.difference]).map((v) => h("td", { class: "n" }, num(v)))))),
  ].flat();
}

// --------------------------------------------------------------------- start
$("search").oninput = () => renderTrees();
$("open").onclick = () => openWith("open");
$("refresh").onclick = () => openWith("refresh");
$("export").onclick = async () => {
  const path = view === "compare" ? await call("Writing the Excel file…", "export_compare") : await call("Writing the Excel file…", "export_lineage", current.id);
  if (path) toast(`Saved to ${path}`);
};
document.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => { view = b.dataset.view; render(); }));
addEventListener("keydown", (e) => { if (e.ctrlKey && e.key === "o") { e.preventDefault(); openWith("open"); } });
async function begin() {
  render();
  await openWith("start");
}
if (window.pywebview?.api) begin();
else addEventListener("pywebviewready", begin);
