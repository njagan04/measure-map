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
let past = []; // what was focused before, for Back
let open = new Set(); // unfolded tables
let info = new Map(); // id -> measure, column, table or visual, with its type
let real = true; // show the pages from the PDF, when there is one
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
  clearInterval(waiting);
  waiting = null;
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
  $("data").hidden = !panes;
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
/** Puts a picture behind an element once it is there: a real page, or an image of the report. */
function backdrop(el, method, name) {
  if (!images.has(name)) images.set(name, window.pywebview.api[method](name).catch(() => null));
  images.get(name).then((url) => url && (el.style.backgroundImage = `url("${url}")`));
}
const image = (el, name) => backdrop(el, "image", name);
const isReal = (p) => real && model.pictures?.pages.includes(p.id);
const shows = (v) => (v.shows || []).map((id) => ({ id, name: v.fields.find((f) => f.id === id)?.name ?? id, measure: info.get(id)?.type === "MEASURE" }));
function visualBox(v, props, pick) {
  const kind = v.kind || v.type, k = v.look;
  const titled = k.title ?? !/card|slicer|table|matrix/i.test(kind); // as Power BI does when nothing is set
  return h("div", { ...props, class: `visual ${/slicer/i.test(kind) ? "tight" : ""} ${props.class || ""}`, "data-id": v.id, css: { background: k.back === false ? "transparent" : k.back_colour, "border-color": k.border } },
    titled && h("div", { class: "v-title", css: { color: k.title_colour } }, v.title), sketch(kind, shows(v), pick, k));
}
/** The visual as it is on the real page: that part of the picture. Percentages place it at any size. */
function cutout(v) {
  const [x, y, w, height] = v.box, [pw, ph] = v.page.size;
  const at = (from, own, whole) => `${whole > own ? (from / (whole - own)) * 100 : 0}%`;
  const el = h("div", { class: "cutout", css: { "aspect-ratio": `${w} / ${height}`, "max-width": `${Math.min(w * 1.6, (400 * w) / height)}px`, "background-size": `${(pw / w) * 100}% ${(ph / height) * 100}%`, "background-position": `${at(x, w, pw)} ${at(y, height, ph)}` } });
  backdrop(el, "page_picture", v.page.id);
  return el;
}
/** A page at its own size, scaled by CSS. `visual` makes each visual's element, `full` adds how the page looks. */
function paper(p, scale, visual, full) {
  const [w, height] = p.size;
  const place = (el, { box, z }) => { el.style.zIndex = z; [["left", 0], ["top", 1], ["width", 2], ["height", 3]].forEach(([k, i]) => (el.style[k] = `${box[i]}px`)); return el; };
  const inner = h("div", { class: "paper-in", css: { width: `${w}px`, height: `${height}px`, transform: `scale(${scale})`, background: full && p.look.back_colour } },
    full && !isReal(p) && p.decorations.map((d) => decoration(d, image)), p.visuals.filter((v) => v.box.length).map((v) => place(visual(v), v)));
  if (full && isReal(p)) backdrop(inner, "page_picture", p.id);
  else if (full && p.look.image) image(inner, p.look.image);
  return h("div", { class: "paper", css: { width: `${w * scale}px`, height: `${height * scale}px` } },
    inner);
}
function renderPage() {
  const area = h("div", { class: "desk" });
  $("view").replaceChildren(area);
  if (!page.visuals.length) return area.replaceChildren(h("p", { class: "soft" }, "This page has no visuals that show data."));
  const strip = realPages();
  const scale = Math.min((area.clientWidth - 40) / page.size[0], (area.clientHeight - (strip ? 150 : 100)) / page.size[1]);
  area.replaceChildren(
    strip || "",
    paper(page, scale, (v) => {
      const start = (e) => go(v.id, e.currentTarget);
      const props = { class: "live", role: "button", tabindex: 0, title: `${v.title}\nClick to see what it uses`, "aria-label": `${v.title}, see what it uses`, onclick: start, onkeydown: (e) => { if (e.key === "Enter") start(e); } };
      return isReal(page) ? h("div", { ...props, class: "live hot", "data-id": v.id }) : visualBox(v, props);
    }, true),
    h("p", { class: "soft" }, "Click a visual to see what it uses. ", source()));
  // visuals that lie under others can't be clicked on the page, so they are listed below it
  const under = [...area.querySelectorAll(".live")].filter((el) => {
    const r = el.getBoundingClientRect();
    return ![0.1, 0.3, 0.5, 0.7, 0.9].some((x) => [0.15, 0.5, 0.85].some((y) => document.elementFromPoint(r.left + r.width * x, r.top + r.height * y)?.closest(".live") === el));
  }).map((el) => info.get(el.dataset.id));
  if (under.length) area.append(h("p", { class: "soft" }, "Behind other visuals: ", under.map((v) => [h("button", { class: "tool", onclick: () => go(v.id) }, v.title), " "])));
}

const button = (text, onclick, main) => h("button", { class: main ? "go" : "tool", onclick }, text);
let waiting = null; // set while Power BI is making the PDF
function usePictures(got) {
  if (!got) return;
  clearInterval(waiting);
  waiting = null;
  images.clear();
  model.pictures = got;
  real = true;
  render();
}
const pickPdf = async () => usePictures(await call("Reading the PDF…", "pictures_pick"));
/** Opens the report in Power BI, then looks for the PDF it makes until it is there. */
async function fetchPictures() {
  if ((await call("Opening Power BI…", "pictures_open")) == null) return;
  const file = model;
  clearInterval(waiting);
  const stop = () => { clearInterval(waiting); waiting = null; };
  waiting = setInterval(async () => {
    if (model !== file) return stop();
    const got = await window.pywebview.api.pictures_find().catch(() => null);
    if (got && waiting && model === file) { usePictures(got); toast("These are your real pages now."); }
  }, 3000);
  render();
}
/** The strip that offers the real pages, until there are any. */
function realPages() {
  if (model.pictures) return null;
  if (waiting) return h("div", { class: "strip" },
    h("span", {}, h("b", {}, "Waiting for Power BI. "), "When your report is open there, choose File → Export → Export to PDF. The real pages then appear here by themselves."),
    button("I have the PDF", pickPdf), button("Cancel", () => { clearInterval(waiting); waiting = null; render(); }));
  return h("div", { class: "strip" },
    h("span", {}, h("b", {}, "This is a drawing. "), "Power BI can supply the real pages, with your real charts and numbers."),
    button("Show my real pages", fetchPictures, true), button("I have a PDF", pickPdf));
}
/** Where the look of the page comes from, and how to change it. */
function source() {
  const p = model.pictures;
  if (!p) return "";
  const made = new Date(p.made).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return [
    isReal(page) ? `Pictures from ${p.name}, ${made}${p.older ? ", older than the report" : ""}. ` : p.pages.includes(page.id) ? "" : "This page is not in the PDF, so it is drawn. ",
    p.pages.includes(page.id) && [button(real ? "Show the drawing" : "Show the real page", () => { real = !real; render(); }), " "], button("Change PDF", pickPdf)];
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

function laneEl(title, cards, pick, tag) {
  return h("div", { class: "lane" }, h("h3", {}, title), cards.map((c) =>
    h("div", { class: `card ${c.id === "?" ? "gone" : ""}` },
      h("button", { class: "head", "data-node": c.id, disabled: c.id === "?", title: c.name, onclick: () => pick(c.id) }, icon("TABLE"), h("span", {}, c.name)),
      c.source && h("div", { class: "source", title: info.get(c.id)?.source }, c.source),
      c.rows.map((n) => h("button", { class: "field", "data-node": n.id, title: n.name, onclick: () => pick(n.id), ondblclick: () => info.has(n.id) && go(n.id) }, icon(n.type), h("span", {}, n.name), tag?.(n) && h("small", {}, tag(n)))))));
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
 * per card. Picked: the exact path of that field; everything else fades, or is hidden when `long`.
 */
function wires(board, edges, long) {
  const svg = h("svg", { class: "lines" });
  board.prepend(svg);
  let line = null; // the edges of the line that was clicked
  const spot = new Map();
  board.querySelectorAll("[data-node]").forEach((el) => { if (!spot.has(el.dataset.node) || el.classList.contains("field")) spot.set(el.dataset.node, el); });
  edges = edges.filter((e) => spot.has(e.from) && spot.has(e.to) && e.from !== e.to);
  const before = Map.groupBy(edges, (e) => e.to), after = Map.groupBy(edges, (e) => e.from);
  let near = null;
  function paint() {
    const base = board.getBoundingClientRect();
    const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left - base.left + board.scrollLeft, r: r.right - base.left + board.scrollLeft, y: r.top + Math.min(r.height / 2, 90) - base.top + board.scrollTop }; };
    const out = new Map();
    for (const e of edges) {
      const hot = line ? line.includes(e) : near?.has(e.from) && near.has(e.to);
      const [a, b] = [e.from, e.to].map((id) => (hot ? spot.get(id) : spot.get(id).closest(".card") || spot.get(id)));
      if (!a.getClientRects().length || !b.getClientRects().length) continue; // hidden
      if (a === b || a.closest(".card") === b || b.closest(".card") === a || (a.classList.contains("head") && a.closest(".card") === b.closest(".card"))) continue;
      const p = box(a), q = box(b), same = Math.abs(p.l - q.l) < 60;
      const [x1, x2] = same ? [p.r, q.r] : [p.r, q.l], bend = same ? 24 : Math.max(20, (x2 - x1) / 2);
      const d = `M${x1} ${p.y}C${x1 + bend} ${p.y} ${same ? x2 + bend : x2 - bend} ${q.y} ${x2} ${q.y}`;
      const old = out.get(d);
      out.set(d, { hot, filter: e.filter && (old?.filter ?? true), edges: [...(old?.edges || []), e] });
    }
    svg.setAttribute("width", board.scrollWidth);
    svg.setAttribute("height", board.scrollHeight);
    svg.replaceChildren(...[...out].sort((a, b) => !!a[1].hot - !!b[1].hot).flatMap(([d, x]) => [
      h("path", { d, class: `link ${x.filter ? "filter" : ""} ${x.hot ? "near" : near ? "far" : ""}` }),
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
        const field = (id) => (info.has(id) ? h("button", { onclick: () => go(id) }, info.get(id).name) : h("span", {}, id));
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
  board.addEventListener("scroll", () => requestAnimationFrame(paint)); // the visual stays put while the cards scroll
  paint();
  return mark;
  function mark(id) {
    line = null;
    board.querySelector(".pop")?.remove();
    near = id ? new Set([id]) : null;
    if (id) for (const [side, end] of [[before, "from"], [after, "to"]]) {
      const todo = [id], seen = new Set(todo);
      while (todo.length) for (const e of side.get(todo.pop()) || []) if (!seen.has(e[end])) { seen.add(e[end]); near.add(e[end]); todo.push(e[end]); }
    }
    board.classList.toggle("only", !!id && !!long);
    board.querySelectorAll("[data-node]").forEach((el) => el.classList.toggle("chosen", el.dataset.node === id));
    light();
  }
}

// ------------------------------------------------------------ one visual, right
function renderVisual() {
  const v = info.get(focus.id);
  const direct = new Map(focus.edges.filter((e) => e.to === v.id).map((e) => [e.from, e]));
  const shown = new Set(v.shows);
  const lanes = cardsOf(focus.nodes, (n) => (n.type === "MEASURE" ? "Measures" : "Tables and columns"));
  const tag = (n) => (!direct.has(n.id) ? (n.type === "MEASURE" ? "indirect" : null) : shown.has(n.id) ? null : direct.get(n.id).filter ? "filter" : "title or format");
  const facts = h("div", { class: "facts" });
  let mark;
  const all = () => { mark(null); overview(); };
  const pick = (id) => { mark(id); fact(facts, id, all); };
  const board = h("div", { class: "board" },
    ["Tables and columns", "Measures"].filter((l) => lanes.has(l)).map((l) => laneEl(l, lanes.get(l), pick, tag)),
    h("div", { class: "right" },
      h("div", { class: "stage", "data-node": v.id }, isReal(v.page) ? cutout(v) : visualBox(v, { class: /card|slicer|kpi/i.test(v.kind) ? "small" : "" }, pick)),
      facts));
  board.addEventListener("click", (e) => { if (!e.target.closest("button, .facts, .pop")) all(); });
  const overview = () => {
    const count = (type) => [...direct.keys()].filter((id) => (info.get(id)?.type ?? "MISSING") === type).length;
    const gone = count("MISSING");
    facts.replaceChildren(
      h("p", {}, `Uses ${plural(count("MEASURE"), "measure")} and ${plural(count("COLUMN"), "column")}.`),
      gone ? h("p", { class: "bad" }, `${plural(gone, "field")} it uses ${gone === 1 ? "is" : "are"} no longer in the model.`) : "",
      h("p", { class: "soft" }, "Click a field, or a line, to follow it."));
  };
  $("view").replaceChildren(h("div", { class: "sheet" }, header(v.title, `Visual on ${v.page.name}`, "Built from  →"), board));
  overview();
  mark = wires(board, focus.edges, board.scrollHeight > board.clientHeight);
}
/** What a clicked field is, under the visual. */
async function fact(box, id, all) {
  const x = info.get(id);
  if (!x) return box.replaceChildren(h("b", {}, id), h("p", { class: "bad" }, "The report uses this field, but the model doesn't have it. It was renamed or removed."));
  const r = await call("", "trace", id);
  if (!r) return;
  const seen = r.nodes.filter((n) => n.side === "down" && n.type === "VISUAL");
  box.replaceChildren(
    h("div", { class: "fact-head" }, icon(x.type), h("b", {}, x.name), h("span", { class: "soft" }, x.type === "TABLE" ? "" : info.get(x.table)?.name)),
    x.expression && !x.steps?.length ? h("pre", {}, x.expression.trim()) : "",
    x.explanation ? h("p", {}, x.explanation) : "",
    x.source ? h("p", { class: "soft" }, `Loaded from ${x.source}`) : "",
    h("p", {}, `Used by ${plural(seen.length, "visual")} on ${plural(new Set(seen.map((n) => n.where)).size, "page")}.`),
    h("button", { class: "go", onclick: () => go(id) }, "Show everywhere it is used"), " ",
    h("button", { class: "tool", onclick: all }, "Show all fields"));
}

// ------------------------------------------------- one measure, column or table
function renderField() {
  const x = info.get(focus.id);
  const direct = new Set(focus.edges.filter((e) => e.from === x.id).map((e) => e.to));
  const up = cardsOf(focus.nodes.filter((n) => n.side === "up"), () => "Built from");
  const own = x.type === "TABLE" ? new Set(x.columns.map((c) => c.id)) : new Set();
  const down = cardsOf(focus.nodes.filter((n) => n.side !== "up" && n.id !== x.id && !own.has(n.id)), () => "Used by");
  const lit = new Map(focus.nodes.filter((n) => n.type === "VISUAL" && n.side === "down").map((n) => [n.id, direct.has(n.id)]));
  const maybe = new Set(focus.impact.maybe.map((n) => n.id));
  const pages = model.pages.filter((p) => p.visuals.some((v) => lit.has(v.id)));
  const also = model.pages.filter((p) => !pages.includes(p) && p.visuals.some((v) => maybe.has(v.id)));
  const risk = focus.impact.risk;
  let mark;
  const pick = (id) => mark(id);
  const thumb = (p) => {
    const n = p.visuals.filter((v) => lit.has(v.id)).length;
    return h("div", { class: "thumb", "data-node": p.id },
      h("div", { class: "thumb-name" }, h("b", {}, p.name), h("span", { class: "soft" }, n ? plural(n, "visual") : "may be affected")),
      paper(p, 280 / p.size[0], (v) => {
        const how = lit.has(v.id) ? (lit.get(v.id) ? "lit" : "lit through") : maybe.has(v.id) ? "maybe" : "";
        return h("button", { class: `spot ${how}`, title: `${v.title}${how === "lit through" ? "\nUses it through another measure" : how === "maybe" ? "\nMay be affected through a relationship" : ""}`, "aria-label": v.title, onclick: (e) => go(v.id, e.currentTarget) }, how && h("span", {}, v.title));
      }));
  };
  const note = lit.size ? `${plural(lit.size, "visual")} on ${plural(pages.length, "page")} would change with it.` : "No visual in this report uses it.";
  const board = h("div", { class: "board" },
    ["Built from"].filter((l) => up.has(l)).map((l) => laneEl(l, up.get(l), pick)),
    h("div", { class: "lane self" }, h("h3", {}, x.type === "MEASURE" ? "This measure" : x.type === "TABLE" ? "This table" : "This column"),
      h("div", { class: "card me", "data-node": x.id },
        h("div", { class: "fact-head" }, icon(x.type), h("b", {}, x.name)),
        x.description ? h("p", {}, x.description) : "",
        x.unresolved?.length ? h("p", { class: "bad" }, `Not found in the model: ${x.unresolved.join(", ")}`) : "",
        x.expression ? h("pre", {}, x.expression.trim()) : "",
        x.explanation ? h("p", {}, x.explanation) : "",
        x.source ? h("p", { class: "soft" }, `Loaded from ${x.source}`) : "",
        h("p", {}, h("span", { class: `risk ${risk}` }, `${risk.toLowerCase()} risk to change`)),
        h("p", {}, note),
        focus.impact.joins.length ? [h("b", {}, "Relationships"), focus.impact.joins.map((j) => h("p", { class: "soft" }, j))] : "")),
    ["Used by"].filter((l) => down.has(l)).map((l) => laneEl(l, down.get(l), pick)),
    (pages.length || also.length) ? h("div", { class: "lane pages" }, h("h3", {}, "Where it shows in the report"), pages.map(thumb), also.length ? [h("h3", {}, "May be affected through a relationship"), also.map(thumb)] : "") : "");
  board.addEventListener("click", (e) => { if (!e.target.closest("button")) mark(null); });
  $("view").replaceChildren(h("div", { class: "sheet" }, header(x.name, x.type === "TABLE" ? "Table" : `${x.type === "MEASURE" ? "Measure" : "Column"} in ${info.get(x.table)?.name}`, lit.size ? "Click a lit visual to open it" : ""), board));
  // a line goes to the page a visual is on
  const home = (id) => (info.get(id)?.type === "VISUAL" ? info.get(id).page.id : own.has(id) ? x.id : id);
  mark = wires(board, focus.edges.map((e) => ({ ...e, from: home(e.from), to: home(e.to), real: e })));
  board.scrollLeft = 0;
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
  let mark;
  const checks = model.insights;
  const board = h("div", { class: "board" }, lanes.filter(Boolean).map((tables, i) =>
    h("div", { class: "lane" }, h("h3", {}, i ? "Filtered by the tables on the left" : "Lookup tables"), tables.filter(Boolean).map((t) =>
      h("div", { class: "card" },
        h("button", { class: "head", "data-node": t.id, title: t.name, onclick: () => mark(t.id), ondblclick: () => go(t.id) }, icon("TABLE"), h("span", {}, t.name)),
        h("div", { class: "source" }, `${plural(t.columns.length, "column")}${t.rows != null ? ` · ${plural(t.rows, "row")}` : ""}`),
        [...new Set(keys.get(t.id).map((k) => k[1]))].map((c) => h("button", { class: "field", title: `Where ${c} is used`, onclick: () => info.has(c) && go(c) }, icon(info.has(c) ? "COLUMN" : "MISSING"), h("span", {}, info.get(c)?.name ?? c))))))),
    !lanes.length && h("p", { class: "soft" }, "This model has no relationships."));
  board.addEventListener("click", (e) => { if (!e.target.closest("button")) mark(null); });
  $("view").replaceChildren(
    h("div", { class: "sheet" },
      h("header", { class: "bar" }, h("div", {}, h("h1", {}, "Model"), h("span", { class: "soft" }, "Click a table or a line to follow its relationships. Double-click to see where it is used."))),
      h("div", { class: "split" }, board,
        h("div", { class: "checks" }, h("h2", {}, checks.length ? `Things to check (${checks.length})` : "Nothing to check"),
          checks.map((c) => h("details", {},
            h("summary", {}, h("span", { class: `risk ${c.severity === "high" ? "HIGH" : c.severity === "medium" ? "MEDIUM" : ""}` }, c.severity), " ", c.title),
            h("p", { class: "soft" }, c.detail),
            (c.items || []).map((i) => (info.has(i) ? h("button", { class: "link-row", onclick: () => go(i) }, i) : h("p", {}, i)))))))));
  mark = wires(board, edges);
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
