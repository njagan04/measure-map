"use strict";
// The page of the app. It calls Python through window.pywebview.api (see app/main.py) and draws with sketch.js.
//
// Report: a report page as Power BI lays it out. Click a visual: it moves to the right, and
// everything it is built from appears on the left. Pick a measure or column in the Data pane
// and it is the other way round: every page, with the visuals that use it lit up.

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });
const num = (v) => (v == null ? "–" : number.format(v));
const by = (key) => (a, b) => String(a[key]).localeCompare(String(b[key]), undefined, { numeric: true });
const plural = (n, word) => `${num(n)} ${word}${n === 1 ? "" : "s"}`;
const ICON = { MEASURE: "∑", COLUMN: "▥", TABLE: "▦", VISUAL: "◫", MISSING: "!" };
const icon = (type) => h("span", { class: `icon ${type}`, "aria-hidden": "true" }, ICON[type]);

let model = null; // the open file: pages, tables, measures, relationships, things to check
let view = "report";
let page = null; // the page on screen
let focus = null; // the lineage on screen, or null when a whole page is shown
let turn = 0; // counts moves, so a slow answer never pulls the person back
let queries = []; // what the Query pane shows for the lineage on screen
let past = []; // what was focused before, for Back
let open = new Set(); // unfolded tables
let info = new Map(); // id -> measure, column, table or visual, with its type
const images = new Map(); // pictures already asked for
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
  turn++;
  model = data;
  images.clear();
  HUES = data.colours.map((c, i) => c || HUES[i]);
  while (HUES.length < 6) HUES.push(HUES[0]);
  focus = null;
  past = [];
  open = new Set();
  info = new Map();
  for (const t of data.tables) {
    info.set(t.id, { ...t, type: "TABLE" });
    for (const c of t.columns) info.set(c.id, { ...c, type: "COLUMN", table: t.id });
  }
  for (const m of data.measures) info.set(m.id, { ...m, type: "MEASURE" });
  for (const p of data.pages) for (const v of p.visuals) info.set(v.id, { ...v, name: v.title, kind: v.type, type: "VISUAL", page: p });
  page = data.pages.find((p) => p.visuals.length) || data.pages[0] || null;
  view = page ? "report" : "model";
  if (data.warnings.length) toast(data.warnings.join(" "));
  render();
}

// --------------------------------------------------------------------- frame
function render() {
  const panes = model && view !== "compare";
  $("data").hidden = $("query").hidden = !panes;
  $("tabs").hidden = !panes || view !== "report";
  $("file").textContent = model ? model.name : "";
  $("refresh").disabled = !model;
  $("export").disabled = view === "compare" ? !compare.out?.result : view !== "report" || !focus;
  document.querySelectorAll("[data-view]").forEach((b) => {
    b.classList.toggle("on", b.dataset.view === view);
    b.setAttribute("aria-current", b.dataset.view === view);
  });
  if (view === "compare") return renderCompare();
  if (!model) return renderWelcome();
  renderData();
  queries = [];
  showQuery();
  if (view === "model") return renderModel();
  renderTabs();
  if (!focus) renderPage();
  else if (focus.type === "VISUAL") renderVisual();
  else renderField();
}

async function renderWelcome() {
  const files = (await call("", "recent")) || [];
  if (model || view === "compare") return;
  $("view").replaceChildren(
    h("div", { class: "welcome" },
      h("h1", {}, "See where every number comes from"),
      h("p", { class: "soft" }, "Your file is only read. It is never changed, copied or sent anywhere."),
      h("button", { class: "go", onclick: () => openWith("open") }, "Open a Power BI file"),
      files.map((f) =>
        h("div", { class: "file" },
          h("button", { onclick: () => openWith("open_recent", f.id) }, h("b", {}, f.name), h("br"), h("span", { class: "soft" }, f.path)),
          h("button", { title: "Remove from this list", "aria-label": `Remove ${f.name} from this list`, onclick: async () => { await call("", "forget", f.id); render(); } }, "✕")))));
}

function renderTabs() {
  $("tabs").replaceChildren(...model.pages.map((p) =>
    h("button", { class: p === page ? "on" : "", "aria-current": String(p === page), onclick: () => { turn++; page = p; focus = null; past = []; view = "report"; render(); } }, p.name + (p.hidden ? " (hidden)" : ""))));
  $("tabs").querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function renderData() {
  const needle = $("search").value.trim().toLowerCase();
  const measures = Map.groupBy(model.measures, (m) => m.table);
  const item = (x, type, note) => h("button", { class: focus?.id === x.id ? "on" : "", title: `Where ${x.name} is used`, onclick: () => go(x.id) }, icon(type), h("span", {}, x.name), note != null && h("small", {}, note));
  const rows = [];
  for (const t of model.tables.filter((t) => t.kind !== "auto_date")) {
    const own = t.name.toLowerCase().includes(needle);
    const has = (x) => own || x.name.toLowerCase().includes(needle);
    const ms = (measures.get(t.id) || []).filter(has), cs = t.columns.filter(has);
    if (needle && !own && !ms.length && !cs.length) continue;
    const unfolded = open.has(t.id) || (needle && !own);
    rows.push(h("div", { class: "row" },
      h("button", { class: "fold", "aria-expanded": String(!!unfolded), "aria-label": `Fields of ${t.name}`, onclick: () => { open.has(t.id) ? open.delete(t.id) : open.add(t.id); renderData(); } }, unfolded ? "⌄" : "›"),
      item(t, "TABLE")));
    if (unfolded) rows.push(h("div", { class: "kids" }, ms.map((m) => item(m, "MEASURE", m.unused ? "unused" : m.used_by_visuals)), cs.map((c) => item(c, "COLUMN", c.used ? null : "unused"))));
  }
  $("tree").replaceChildren(...(rows.length ? rows : [h("p", { class: "soft" }, "Nothing found.")]));
}

// ----------------------------------------------------------------- the Query pane
/** The formula of a measure, column or table, or the sum a visual makes itself (`opens` is then the column). */
function queryOf({ id, opens }) {
  const x = info.get(opens || id), table = info.get(x?.table);
  if (!x) return h("p", { class: "bad" }, "The report uses this field, but the model doesn't have it.");
  const own = x.expression && [h("h3", {}, language(x)), code(x.expression.trim())];
  const from = x.type === "COLUMN" && !own && table?.expression && [h("p", { class: "soft" }, `Comes with the table ${table.name}:`), h("h3", {}, language(table)), code(table.expression.trim())];
  if (opens) return [h("h3", {}, "DAX"), code(id), h("p", { class: "soft" }, "No written measure: the visual adds up this column itself."), own || from];
  return own || from || h("p", { class: "soft" }, "The file has no query for this.");
}
/** Shows the query of one field, or of everything on screen: open for what a visual shows, unless that is a long list. */
function showQuery(one) {
  const list = one ? [one] : queries, few = queries.length <= 4;
  $("formula").replaceChildren(...(list.length ? list.map((q) =>
    h("details", { open: !!one || few }, h("summary", { title: q.name }, icon(q.type), h("b", {}, q.name)), queryOf(q)))
    : [h("p", { class: "soft" }, "Click a visual, measure, column or table to see its query here.")]));
  $("query").scrollTop = 0;
}

// ----------------------------------------------------------------- navigation
/** Focus one visual, measure, column or table. `from` is the element it starts its move from. */
async function go(id, from, back) {
  const start = from?.getBoundingClientRect(), mine = ++turn;
  const result = await call("Following the lineage…", "trace", id);
  if (!result || mine !== turn) return;
  if (!back && focus && focus.id !== id) past.push(focus.id);
  focus = result;
  view = "report";
  const x = info.get(id);
  if (x.type === "VISUAL") page = x.page;
  if (x.table) open.add(x.table);
  render();
  document.querySelector("#tree .on")?.scrollIntoView({ block: "nearest" });
  fly(start, document.querySelector(".stage"));
}
function goBack() {
  if (past.length) return go(past.pop(), null, true);
  const id = focus.id, start = document.querySelector(".stage")?.getBoundingClientRect();
  focus = null;
  render();
  fly(start, [...document.querySelectorAll(".live")].find((v) => v.dataset.id === id));
}
/** Moves an element from where it was to where it is now, so the eye can follow it. */
function fly(from, el) {
  if (!from || !el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const to = el.getBoundingClientRect();
  el.animate(
    [{ transformOrigin: "0 0", transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`, zIndex: 9 }, { transformOrigin: "0 0", transform: "none", zIndex: 9 }],
    { duration: 420, easing: "cubic-bezier(.3,.8,.3,1)" });
  document.querySelectorAll(".lane .card, .lines").forEach((c) => c.animate([{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 1 }], { duration: 650 }));
}
const header = (title, kind, hint, ...more) =>
  h("header", { class: "bar" },
    h("button", { class: "tool", onclick: goBack }, past.length ? "← Back" : `← ${page ? page.name : "Back"}`),
    h("div", {}, h("h1", {}, title), h("span", { class: "soft" }, kind)), more, h("span", { class: "soft hint" }, hint));

// ---------------------------------------------------------------- report page
/** Puts one of the report's own images behind an element, once it is there. */
function image(el, name) {
  if (!images.has(name)) images.set(name, window.pywebview.api.image(name).catch(() => null));
  images.get(name).then((url) => url && (el.style.backgroundImage = `url("${url}")`));
}
/** A visual in its own size on the page, drawn from how the report sets it up. */
function visualBox(v, props) {
  const k = v.look, [, , w, height] = v.box, [top, right, bottom, left] = [0, 1, 2, 3].map((i) => k.padding?.[i] ?? (/slicer/i.test(v.kind) ? 2 : 5));
  const titled = k.title ?? !/card|slicer|table|matrix/i.test(v.kind); // as Power BI does when nothing is set
  const size = ((k.title_size || 12) * 4) / 3, dates = v.parts.some((p) => !p.measure && /category|axis/i.test(p.role) && (/date/i.test(info.get(p.id)?.data_type) || /date|month|year|week|quarter/i.test(p.name)));
  return h("div", { ...props, class: `visual ${props.class || ""}`, "data-id": v.id, css: { width: `${w}px`, height: `${height}px`, padding: `${top}px ${right}px ${bottom}px ${left}px`, background: k.back === false ? "transparent" : k.back_colour, "border-color": k.border } },
    titled && h("div", { class: "v-title", css: { color: k.title_colour, "font-size": `${size}px`, "font-weight": k.title_bold ? 700 : 500, "text-align": k.title_align } }, v.title),
    sketch(v, w - left - right - 2, height - top - bottom - 2 - (titled ? size * 1.45 : 0), dates));
}
/** A page at its own size, scaled by CSS. `visual` makes each visual's element, `full` adds how the page looks. */
function paper(p, scale, visual, full) {
  const [w, height] = p.size;
  const place = (el, { box, z }) => { el.style.zIndex = z; [["left", 0], ["top", 1], ["width", 2], ["height", 3]].forEach(([k, i]) => (el.style[k] = `${box[i]}px`)); return el; };
  const inner = h("div", { class: "paper-in", css: { width: `${w}px`, height: `${height}px`, transform: `scale(${scale})`, background: full && p.look.back_colour } },
    full && p.decorations.map((d) => decoration(d, image)), p.visuals.filter((v) => v.box.length && !v.hidden).map((v) => place(visual(info.get(v.id)), v)));
  if (full && p.look.image) image(inner, p.look.image);
  return h("div", { class: "paper", css: { width: `${w * scale}px`, height: `${height * scale}px` } },
    inner);
}
function renderPage() {
  const area = h("div", { class: "desk" });
  $("view").replaceChildren(area);
  if (!page.visuals.length) return area.replaceChildren(h("p", { class: "soft" }, "This page has no visuals that show data."));
  const scale = Math.min((area.clientWidth - 40) / page.size[0], (area.clientHeight - 100) / page.size[1]);
  area.replaceChildren(
    paper(page, scale, (v) => {
      const start = (e) => go(v.id, e.currentTarget);
      const props = { class: "live", role: "button", tabindex: 0, title: `${v.title}\nClick to see what it uses`, "aria-label": `${v.title}, see what it uses`, onclick: start, onkeydown: (e) => { if (e.key === "Enter") start(e); } };
      return visualBox(v, props);
    }, true),
    h("p", { class: "soft" }, "Click a visual to see what it uses. Grey bars stand for values, which are not read."));
  // visuals that lie under others can't be clicked on the page, so they are listed below it
  const under = [...area.querySelectorAll(".live")].filter((el) => {
    const r = el.getBoundingClientRect();
    return ![0.1, 0.3, 0.5, 0.7, 0.9].some((x) => [0.15, 0.5, 0.85].some((y) => document.elementFromPoint(r.left + r.width * x, r.top + r.height * y)?.closest(".live") === el));
  }).map((el) => info.get(el.dataset.id));
  const list = (text, visuals) => visuals.length && area.append(h("p", { class: "soft" }, text, visuals.map((v) => [h("button", { class: "tool", onclick: () => go(v.id) }, v.title), " "])));
  list("Behind other visuals: ", under);
  list("Hidden in the report: ", page.visuals.filter((v) => v.hidden));
}

// --------------------------------------------------------------- lanes of cards
/** Tables with their columns, then measures, as cards. Later lanes are built from earlier ones. */
function cardsOf(nodes, laneOf) {
  const lanes = new Map(), cards = new Map();
  for (const n of [...nodes].sort((a, b) => (b.type === "MEASURE") - (a.type === "MEASURE") || by("name")(a, b))) {
    if (n.type === "DATA_SOURCE" || n.type === "VISUAL") continue;
    const lane = laneOf(n);
    const id = n.type === "TABLE" ? n.id : n.type === "MISSING" ? "?" : n.where;
    const key = `${lane} ${id}`;
    if (!cards.has(key)) {
      const t = info.get(id);
      cards.set(key, { id, name: t?.name ?? (id === "?" ? "Not in the model" : id), source: { calculated: "calculated table", parameter: "field parameter" }[t?.kind] ?? (n.type !== "MEASURE" && t?.source ? `from ${t.source.split(/[/\\]/).pop()}` : null), rows: [] });
      if (!lanes.has(lane)) lanes.set(lane, []);
      lanes.get(lane).push(cards.get(key));
    }
    if (n.type !== "TABLE") cards.get(key).rows.push(n);
  }
  return lanes;
}

/**
 * How far each measure is from what is in focus: 1 is next to it, 2 is only reached through another measure, and so on.
 * `side` is the end of an edge the measure itself is on.
 */
function levels(nodes, edges, side) {
  const ids = new Set(nodes.filter((n) => n.type === "MEASURE").map((n) => n.id)), other = side === "from" ? "to" : "from";
  const next = Map.groupBy(edges.filter((e) => ids.has(e.from) && ids.has(e.to)), (e) => e[side]), found = new Map();
  const level = (id) => {
    if (!found.has(id)) {
      found.set(id, 1); // measures that name each other end here
      found.set(id, 1 + Math.max(0, ...(next.get(id) || []).map((e) => level(e[other]))));
    }
    return found.get(id);
  };
  ids.forEach(level);
  return found;
}
function laneEl(title, cards, tag) {
  return h("div", { class: "lane" }, title && h("h3", {}, title), cards.map((c) =>
    h("div", { class: `card ${c.id === "?" ? "gone" : ""}` },
      h("button", { class: "head", "data-node": c.id, "data-alone": c.id, disabled: c.id === "?" || c.plain, title: c.name }, icon("TABLE"), h("span", {}, c.name)),
      c.source && h("div", { class: "source", title: info.get(c.id)?.source }, c.source),
      c.rows.map((n) => h("button", { class: "field", "data-node": n.id, title: n.opens || info.has(n.id) ? n.name : `${n.name}\nThe report uses this field, but the model doesn't have it`, "data-alone": n.opens || n.id }, icon(n.type), h("span", {}, n.name), tag?.(n) && h("small", {}, tag(n)))))));
}
/** What a link says, read from left to right. */
function meaning(edge, to) {
  if (edge.joins) return `${edge.filter ? "(inactive) " : ""}filters`;
  const x = info.get(to);
  if (x?.type === "VISUAL") return edge.filter ? "filters" : "is used in";
  return x?.type === "MEASURE" ? "is in the formula of" : "is used to make";
}
/**
 * The lines on a board, between elements marked data-node. Nothing picked: one soft line
 * per card, and one to every visual. Picked: the exact path of that field; everything else fades.
 */
function wires(board, edges) {
  const svg = h("svg", { class: "lines" });
  board.prepend(svg);
  let line = null; // the edges of the line that was clicked
  const spot = new Map();
  board.querySelectorAll("[data-node]").forEach((el) => { if (!spot.has(el.dataset.node) || el.classList.contains("field")) spot.set(el.dataset.node, el); });
  edges = edges.filter((e) => spot.has(e.from) && spot.has(e.to) && e.from !== e.to);
  const before = Map.groupBy(edges, (e) => e.to), after = Map.groupBy(edges, (e) => e.from);
  let near = null, path = null, kept = null; // what is lit, the path that is lit, and the only path that is shown
  /** Everything the ids are built from and everything built from them. */
  function walk(ids) {
    const [up, down] = [[before, "from"], [after, "to"]].map(([side, end]) => {
      const todo = [...ids], seen = new Set(todo);
      while (todo.length) for (const e of side.get(todo.pop()) || []) if (!seen.has(e[end])) { seen.add(e[end]); todo.push(e[end]); }
      return seen;
    });
    return { ids: up.union(down), has: (e) => (up.has(e.from) && up.has(e.to)) || (down.has(e.from) && down.has(e.to)) };
  }
  function paint() {
    const base = board.getBoundingClientRect(), wide = board.scrollWidth > board.clientWidth;
    board.classList.toggle("wide", wide); // the columns then slide under the right side, and lines end at its edge
    const box = (el) => { const r = el.getBoundingClientRect(); return { l: (wide && el.matches(".stage") ? el.parentElement.getBoundingClientRect() : r).left - base.left + board.scrollLeft, r: r.right - base.left + board.scrollLeft, y: r.top + Math.min(r.height / 2, 90) - base.top + board.scrollTop }; };
    const out = new Map();
    for (const e of edges) {
      if (kept && !kept.has(e)) continue;
      const hot = line ? line.includes(e) : path?.has(e);
      const [a, b] = [e.from, e.to].map((id) => (hot || spot.get(id).matches(".result") ? spot.get(id) : spot.get(id).closest(".card") || spot.get(id)));
      if (!a.getClientRects().length || !b.getClientRects().length) continue; // hidden
      if (a === b || a.closest(".card") === b || b.closest(".card") === a || (a.classList.contains("head") && a.closest(".card") === b.closest(".card"))) continue;
      const p = box(a), q = box(b), same = Math.abs(p.l - q.l) < 60;
      // straight on until the gap before its target, so a line never seems to come out of a box in between
      const x1 = p.r, x2 = same ? q.r : q.l, turn = same ? x1 : Math.max(x1, x2 - 44), bend = same ? 24 : Math.max(20, (x2 - turn) * 0.6);
      const d = `M${x1} ${p.y}H${turn}C${turn + bend} ${p.y} ${same ? x2 + bend : x2 - bend} ${q.y} ${x2} ${q.y}`;
      const old = out.get(d);
      out.set(d, { hot, filter: e.filter && (old?.filter ?? true), edges: [...(old?.edges || []), e] });
    }
    svg.replaceChildren(h("marker", { id: "arrow", viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 8, markerHeight: 8, markerUnits: "userSpaceOnUse", orient: "auto" }, h("path", { d: "M0 0L8 4L0 8z", fill: "context-stroke", stroke: "none" })), ...[...out].sort((a, b) => !!a[1].hot - !!b[1].hot).flatMap(([d, x]) => [
      h("path", { d, "marker-end": "url(#arrow)", class: `link ${x.filter ? "filter" : ""} ${x.hot ? "near" : near ? "far" : ""}` }),
      h("path", { d, class: "hit", onclick: (e) => { e.stopPropagation(); follow(x.edges, e); } })]));
  }
  /** A click on a line: light up the fields it joins, and say what the link is. */
  function follow(joined, e) {
    mark(null);
    line = joined;
    near = new Set(joined.flatMap((x) => [x.from, x.to]));
    light();
    const base = board.getBoundingClientRect();
    const pop = h("div", { class: "pop", role: "dialog", "aria-label": "What this line means" },
      h("b", {}, plural(joined.length, "link")),
      joined.map((x) => {
        const { from, to } = x.real || x;
        const field = (id) => (info.has(id) ? h("button", { onclick: () => { const el = spot.get(id); el?.dataset.alone ? only(el) : go(id); } }, info.get(id).name) : h("span", {}, id));
        return h("div", {}, field(from), h("span", { class: "soft" }, ` ${meaning(x, to)} `), field(to));
      }));
    board.append(pop);
    pop.style.left = `${Math.max(8, Math.min(e.clientX - base.left + 12, board.clientWidth - pop.offsetWidth - 8)) + board.scrollLeft}px`;
    pop.style.top = `${Math.max(8, Math.min(e.clientY - base.top + 12, board.clientHeight - pop.offsetHeight - 8)) + board.scrollTop}px`;
  }
  function light() {
    board.classList.toggle("picked", !!near);
    board.querySelectorAll("[data-node]").forEach((el) => el.classList.toggle("near", !!near?.has(el.dataset.node)));
    paint();
  }
  new ResizeObserver(paint).observe(board); // the window or the Query pane got another size
  board.addEventListener("scroll", () => requestAnimationFrame(paint)); // the visual stays put while the cards scroll
  board.querySelectorAll("button[data-node]").forEach((el) => { // pointing at a field shows its path
    el.addEventListener("mouseenter", () => line || kept || mark(el.dataset.node));
    el.addEventListener("mouseleave", () => line || kept || mark(null));
  });
  board.addEventListener("click", (e) => {
    const el = e.target.closest("[data-alone]");
    if (el) only(el.classList.contains("alone") ? null : el);
    else if (!e.target.closest("button, .pop")) mark(null);
  });
  paint();
  /** Leaves only one field on the board: what it is built from and what is built from it here. Its formula is in the Query pane. */
  function only(el) {
    mark(null);
    board.querySelectorAll(".away, .alone").forEach((x) => x.classList.remove("away", "alone"));
    board.parentElement.querySelector(".only-bar")?.remove();
    kept = null;
    board.classList.toggle("only", !!el);
    if (!el) { showQuery(); return paint(); }
    const head = el.classList.contains("head"), x = info.get(el.dataset.alone);
    kept = walk(head ? [...el.closest(".card").querySelectorAll("[data-node]")].map((n) => n.dataset.node) : [el.dataset.node]); // a table stands for its fields here
    const gone = (n) => !kept.ids.has(n.dataset.node);
    board.querySelectorAll(".field").forEach((n) => { n.classList.toggle("away", gone(n)); });
    for (const box of [".card:not(.me)", ".thumb", ".lane:not(.self)"]) board.querySelectorAll(box).forEach((b) => b.classList.toggle("away", ![...b.querySelectorAll("[data-node]")].some((n) => !gone(n))));
    el.classList.add("alone");
    const name = el.querySelector("span:not(.icon)").textContent, node = el.dataset.node;
    showQuery({ id: node, name, type: node === x?.id ? x.type : x ? "MEASURE" : "MISSING", opens: x && node !== x.id && x.id });
    board.before(h("div", { class: "only-bar", role: "status" }, h("span", {}, "Showing only ", h("b", {}, name)),
      h("button", { class: "tool", onclick: () => only(null) }, "Show everything"),
      x && h("button", { class: "tool", onclick: () => go(x.id) }, "Everywhere it is used →")));
    board.scrollTop = 0;
    board.scrollLeft = board.querySelector(".stage") ? board.scrollWidth : 0;
    paint();
  }
  function mark(id) {
    line = null;
    board.querySelector(".pop")?.remove();
    path = id ? walk([id]) : null;
    near = path?.ids;
    board.querySelectorAll("[data-node]").forEach((el) => el.classList.toggle("chosen", el.dataset.node === id));
    light();
  }
}

// ------------------------------------------------------------ one visual, right
function renderVisual() {
  const v = info.get(focus.id);
  const direct = new Map(focus.edges.filter((e) => e.to === v.id).map((e) => [e.from, e]));
  const shown = new Set(v.shows);
  // the board shows what the visual is calculated from; a field that only filters it is listed under the visual
  const flow = focus.edges.filter((e) => !e.filter), into = Map.groupBy(flow, (e) => e.to), used = new Set([v.id]);
  for (const id of used) for (const e of into.get(id) || []) used.add(e.from);
  const nodes = focus.nodes.filter((n) => used.has(n.id)), filters = focus.nodes.filter((n) => !used.has(n.id) && direct.has(n.id));
  const level = levels(nodes, flow, "from");
  const lanes = cardsOf(nodes, (n) => level.get(n.id) ?? 0); // 0: tables and columns
  // a column that the visual adds up itself has no measure: show the sum it makes, between the column and the visual
  const own = new Map();
  for (const p of v.parts) {
    const c = p.function && info.get(p.id);
    if (c) own.set(`${p.function}('${info.get(c.table).name}'[${c.name}])`, { id: `${p.function}('${info.get(c.table).name}'[${c.name}])`, name: p.name, type: "MEASURE", opens: p.id });
  }
  if (own.size) lanes.set(1, [{ id: "?own", name: "Worked out in this visual", plain: true, rows: [...own.values()] }, ...(lanes.get(1) || [])]);
  const summed = new Map([...own.values()].map((o) => [o.opens, o.id]));
  const edges = flow.filter((e) => used.has(e.to)).flatMap((e) => (e.to === v.id && summed.has(e.from) ? [{ ...e, to: summed.get(e.from) }, { ...e, from: summed.get(e.from) }] : [e]));
  const tag = (n) => (n.opens ? null : !direct.has(n.id) ? (level.get(n.id) === 1 ? "indirect" : null) : shown.has(n.id) ? null : direct.get(n.id).filter ? `${v.filter_from[n.id] || "visual"} filter` : "title or format");
  const gone = [...direct.keys()].filter((id) => !info.has(id)).length, [, , w, height] = v.box.length ? v.box : [0, 0, 400, 300], room = Math.max(300, Math.min(540, $("view").clientWidth - 76 - lanes.size * 220));
  const scale = Math.min(room / w, 420 / height, 1.7);
  const stage = h("div", { class: "stage", "data-node": v.id, css: { width: `${w * scale}px`, height: `${height * scale}px` } }, visualBox({ ...v, box: [0, 0, w, height] }, { css: null }));
  stage.firstChild.style.transform = `scale(${scale})`;
  const board = h("div", { class: "board" },
    [...lanes.keys()].sort((a, b) => (b || 99) - (a || 99)).map((l) => laneEl(l > 1 ? "Measures behind them" : l ? "Measures" : "Tables and columns", lanes.get(l), tag)),
    h("div", { class: "right" }, stage,
      gone > 0 && h("p", { class: "facts bad" }, `${plural(gone, "field")} it uses ${gone === 1 ? "is" : "are"} no longer in the model.`),
      filters.length > 0 && laneEl("", [{ id: "?filters", name: "Filters on this visual", plain: true, rows: filters.sort(by("name")) }], tag)));
  $("view").replaceChildren(h("div", { class: "sheet" }, header(v.title, `Visual on ${v.page.name}`, "Built from  →"), board));
  wires(board, edges);
  board.scrollLeft = board.scrollWidth; // too many columns: start at the measures next to the visual
  // only what the visual shows itself; a measure behind it is one click away
  queries = [...own.values(), ...v.shows.filter((id) => info.get(id)?.type === "MEASURE").map((id) => info.get(id))];
  if (!queries.length) queries = v.shows.filter((id) => info.has(id)).map((id) => info.get(id)); // a slicer, for example
  showQuery();
}

// ------------------------------------------------- one measure, column or table
/** A formula with its strings, comments and functions coloured, so it reads as in Power BI. */
function code(text) {
  const out = [], re = /(\/\/[^\n]*|--[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"]|"")*")|(\[[^\]\n]*\])|\b(VAR|RETURN|let|in|each|if|then|else)\b|([A-Za-z_][\w.]*)(?=\s*\()/g;
  let from = 0;
  for (const m of text.matchAll(re)) {
    out.push(text.slice(from, m.index), h("span", { class: ["c-note", "c-text", "c-field", "c-word", "c-call"][m.slice(1).findIndex((g) => g != null)] }, m[0]));
    from = m.index + m[0].length;
  }
  return h("pre", {}, out, text.slice(from));
}
const language = (x) => (x.type === "TABLE" && x.kind !== "calculated" && x.kind !== "parameter" ? "Power Query" : "DAX");
function renderField() {
  const x = info.get(focus.id);
  const direct = new Map(focus.edges.filter((e) => e.from === x.id).map((e) => [e.to, e]));
  const above = focus.nodes.filter((n) => n.side === "up"), upLevel = levels(above, focus.edges, "from");
  const up = cardsOf(above, (n) => upLevel.get(n.id) ?? 0);
  const own = x.type === "TABLE" ? new Set(x.columns.map((c) => c.id)) : new Set();
  const below = focus.nodes.filter((n) => n.side !== "up" && n.id !== x.id && !own.has(n.id)), downLevel = levels(below, focus.edges, "to");
  const down = cardsOf(below, (n) => downLevel.get(n.id) ?? 1);
  const users = new Set(focus.nodes.filter((n) => n.type === "VISUAL" && n.side === "down").map((n) => n.id));
  const maybe = new Set(focus.impact.maybe.map((n) => n.id));
  const pagesOf = (ids) => model.pages.map((p) => ({ p, visuals: p.visuals.filter((v) => ids.has(v.id)) })).filter((g) => g.visuals.length);
  const pages = pagesOf(users), also = pagesOf(maybe);
  /** A page as a card: a small map of where, then every visual by name. */
  const result = ({ p, visuals }, sure) => {
    const lit = new Set(visuals.map((v) => v.id));
    return h("div", { class: `thumb ${sure ? "" : "maybe"}` },
      h("button", { class: "thumb-name", title: `Open ${p.name}`, onclick: () => { turn++; page = p; focus = null; past = []; render(); } }, h("b", {}, p.name), h("span", { class: "soft" }, plural(visuals.length, "visual"))),
      paper(p, 238 / p.size[0], (v) => h("i", { class: `spot ${lit.has(v.id) ? "lit" : ""}` })),
      visuals.map((v) => h("button", { class: "field result", "data-node": sure ? v.id : null, title: v.title, onclick: (e) => go(v.id, e.currentTarget) }, icon("VISUAL"), h("span", {}, v.title), sure && !direct.has(v.id) && x.type !== "TABLE" ? h("small", {}, "indirect") : direct.get(v.id)?.filter ? h("small", {}, "filter") : v.hidden && h("small", {}, "hidden"))));
  };
  const risk = focus.impact.risk;
  const board = h("div", { class: "board" },
    [...up.keys()].sort((a, b) => (b || 99) - (a || 99)).map((l) => laneEl(l > 1 ? "Measures behind them" : "Built from", up.get(l))),
    h("div", { class: "lane self" }, h("h3", {}, x.type === "MEASURE" ? "This measure" : x.type === "TABLE" ? "This table" : "This column"),
      h("div", { class: "card me", "data-node": x.id },
        h("div", { class: "fact-head" }, icon(x.type), h("b", {}, x.name)),
        x.description && h("p", {}, x.description),
        x.unresolved?.length > 0 && h("p", { class: "bad" }, `Not found in the model: ${x.unresolved.join(", ")}`),
        x.explanation && h("p", {}, x.explanation),
        x.source && h("p", { class: "soft" }, `Loaded from ${x.source}`),
        h("p", {}, h("span", { class: `risk ${risk}` }, `${risk.toLowerCase()} risk to change`)),
        h("p", {}, users.size ? `${plural(users.size, "visual")} on ${plural(pages.length, "page")} would change with it.` : "No visual in this report uses it."),
        focus.impact.joins.length > 0 && [h("b", {}, "Relationships"), focus.impact.joins.map((j) => h("p", { class: "soft" }, j))])),
    [...down.keys()].sort((a, b) => a - b).map((l) => laneEl(l > 1 ? "Used by those" : "Used by", down.get(l))),
    (pages.length || also.length) > 0 && h("div", { class: "lane pages" }, pages.length > 0 && [h("h3", {}, "Visuals that show it"), pages.map((g) => result(g, true))], also.length > 0 && [h("h3", {}, "May be affected through a relationship"), also.map((g) => result(g, false))]));
  $("view").replaceChildren(h("div", { class: "sheet" }, header(x.name, x.type === "TABLE" ? "Table" : `${x.type === "MEASURE" ? "Measure" : "Column"} in ${info.get(x.table)?.name}`, users.size ? "Click a visual to open it" : ""), board));
  const home = (id) => (own.has(id) ? x.id : id); // a table's columns are the table itself here
  wires(board, focus.edges.map((e) => ({ ...e, from: home(e.from), to: home(e.to), real: e })));
  queries = [x];
  showQuery();
}

// --------------------------------------------------------------------- model
function renderModel() {
  const edges = model.relationships.map((r) => ({ from: r.to_table, to: r.from_table, filter: !r.active, joins: true, real: { from: r.to, to: r.from } }));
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
  const keys = Map.groupBy(model.relationships.flatMap((r) => [[r.from_table, r.from], [r.to_table, r.to]]), (x) => x[0]);
  const lanes = [];
  for (const id of keys.keys()) (lanes[rank(id)] ??= []).push(info.get(id));
  const checks = model.insights;
  const board = h("div", { class: "board" }, lanes.filter(Boolean).map((tables, i) =>
    h("div", { class: "lane" }, h("h3", {}, i ? "Filtered by the tables on the left" : "Lookup tables"), tables.filter(Boolean).map((t) =>
      h("div", { class: "card" },
        h("button", { class: "head", "data-node": t.id, title: t.name, onclick: () => go(t.id) }, icon("TABLE"), h("span", {}, t.name)),
        h("div", { class: "source" }, `${plural(t.columns.length, "column")}${t.rows != null ? ` · ${plural(t.rows, "row")}` : ""}`),
        [...new Set(keys.get(t.id).map((k) => k[1]))].map((c) => h("button", { class: "field", title: `Where ${c} is used`, onclick: () => info.has(c) && go(c) }, icon(info.has(c) ? "COLUMN" : "MISSING"), h("span", {}, info.get(c)?.name ?? c))))))),
    !lanes.length && h("p", { class: "soft" }, "This model has no relationships."));
  $("view").replaceChildren(
    h("div", { class: "sheet" },
      h("header", { class: "bar" }, h("div", {}, h("h1", {}, "Model"), h("span", { class: "soft" }, "Point at a table, or click a line, to follow its relationships. Click a table to see where it is used."))),
      h("div", { class: "split" }, board,
        h("div", { class: "checks" }, h("h2", {}, checks.length ? `Things to check (${checks.length})` : "Nothing to check"),
          checks.map((c) => h("details", {},
            h("summary", {}, h("span", { class: `risk ${c.severity === "high" ? "HIGH" : c.severity === "medium" ? "MEDIUM" : ""}` }, c.severity), " ", c.title),
            h("p", { class: "soft" }, c.detail),
            (c.items || []).map((i) => (info.has(i) ? h("button", { class: "link-row", onclick: () => go(i) }, i) : h("p", {}, i)))))))));
  wires(board, edges);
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
      h("header", { class: "bar" }, h("div", {}, h("h1", {}, "Reconcile"), h("span", { class: "soft" }, "Export the visual's data from Power BI, then compare it with your Excel file."))),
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
$("search").oninput = () => renderData();
$("open").onclick = () => openWith("open");
$("refresh").onclick = () => openWith("refresh");
$("export").onclick = async () => {
  const path = view === "compare" ? await call("Writing the Excel file…", "export_compare") : await call("Writing the Excel file…", "export_lineage", focus.id);
  if (path) toast(`Saved to ${path}`);
};
document.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => {
  turn++;
  if (b.dataset.view === "report" && view === "report") focus = null; // a second click goes back to the page
  view = b.dataset.view;
  render();
}));
addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.key === "o") { e.preventDefault(); openWith("open"); }
  if (e.key === "Escape" && view === "report" && focus) goBack();
});
let resizing;
addEventListener("resize", () => { clearTimeout(resizing); resizing = setTimeout(() => model && view !== "compare" && render(), 150); });
async function begin() {
  render();
  await openWith("start");
}
if (window.pywebview?.api) begin();
else addEventListener("pywebviewready", begin);
