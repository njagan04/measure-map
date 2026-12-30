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
let marks = new Map(); // what bookmarks changed on each page: "page/item" -> hidden
let marked = null; // the bookmark on screen
let before = null; // the page before this one, for a Back button in the report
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
  marks = new Map();
  marked = before = null;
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
  document.querySelectorAll("#data, #query, .grip").forEach((el) => (el.hidden = !panes));
  $("tabs").hidden = !panes || view !== "report";
  $("file").textContent = model ? model.name : "";
  $("refresh").hidden = !model;
  $("where").textContent = { report: "Report", model: "Model", compare: "Reconcile" }[view];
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
      recentFiles(files, render)));
}
const recentFiles = (files, forgot) => files.map((f) =>
  h("div", { class: "file" },
    h("button", { title: f.path, onclick: () => { $("files").hidePopover(); openWith("open_recent", f.id); } }, h("b", {}, f.name), h("br"), h("span", { class: "soft" }, f.path)),
    h("button", { title: "Remove from this list", "aria-label": `Remove ${f.name} from this list`, onclick: async () => { await call("", "forget", f.id); forgot(); } }, "✕")));

function renderTabs() {
  $("tabs").replaceChildren(...model.pages.map((p) =>
    h("button", { class: p === page ? "on" : "", "aria-current": String(p === page), onclick: () => turnTo(p) }, p.name + (p.hidden ? " (hidden)" : ""))));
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
/** The DAX of a field, or the sum a visual makes itself (`opens` is then the column). Power Query only for the table that was opened. */
function queryOf({ id, opens }) {
  const x = info.get(opens || id), note = (text) => h("p", { class: "soft" }, text);
  if (!x) return h("p", { class: "bad" }, "The report uses this field, but the model doesn't have it.");
  if (opens) return [h("h3", {}, "DAX"), code(id), x.expression && [h("h3", {}, x.name), code(x.expression.trim())]];
  if (x.expression && (language(x) === "DAX" || focus?.id === id)) return [h("h3", {}, language(x)), code(x.expression.trim())];
  return note(x.expression ? "No DAX. Its Power Query is under its name in the Data list." : "No DAX.");
}
/** Shows the query of one field, or of everything on screen: open for what a visual shows, unless that is a long list. */
function showQuery(one) {
  const list = one ? [one] : queries, few = queries.length <= 4;
  $("formula").replaceChildren(...(list.length ? list.map((q) =>
    h("details", { open: !!one || few }, h("summary", { title: q.name }, icon(q.type), h("b", {}, q.name)), queryOf(q)))
    : [h("p", { class: "soft" }, "Click a visual, measure, column or table to see its query here.")]));
  paneTitle("Query");
}
/** The pane on the left: queries, or on the Model view the things to check. */
function paneTitle(title) {
  $("query").querySelector("h2").textContent = title;
  $("query").setAttribute("aria-label", title);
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
function turnTo(p) {
  turn++;
  if (p !== page) before = page;
  page = p;
  focus = null;
  past = [];
  view = "report";
  render();
}
/** Is a visual or shape hidden now: by itself or with its group, in the report or by a bookmark. */
const isHidden = (p, x) => x.chain.some(([name, hidden]) => marks.get(`${p.id}/${name}`) ?? hidden);
/** Shows the report as a bookmark has it; null brings the report back as it was saved. */
function showBookmark(b) {
  if (!b) marks.clear();
  for (const [id, items] of Object.entries(b?.hides || {})) for (const [name, hidden] of Object.entries(items)) marks.set(`${id}/${name}`, hidden);
  marked = b;
  turnTo(model.pages.find((p) => p.id === b?.page) || page);
}
/** What a click on a button of the report does, or null: [what it says, what it does]. */
function action({ look: { link } }) {
  if (!link) return null;
  if (link.kind === "Back") return before && [`Back to ${before.name}`, () => turnTo(before)];
  const to = (link.kind === "Bookmark" ? model.bookmarks : model.pages).find((x) => x.id === link.to);
  return to && (link.kind === "Bookmark" ? [`Bookmark: ${to.name}`, () => showBookmark(to)] : [`Go to ${to.name}`, () => turnTo(to)]);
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
  const size = ((k.title_size || 12) * 4) / 3, dates = /slicer/i.test(v.kind) ? /date|int|double|decimal/i.test(info.get(v.parts[0]?.id)?.data_type) : v.parts.some((p) => !p.measure && /category|axis/i.test(p.role) && (/date/i.test(info.get(p.id)?.data_type) || /date|month|year|week|quarter/i.test(p.name)));
  return h("div", { ...props, class: `visual ${props.class || ""}`, "data-id": v.id, css: { width: `${w}px`, height: `${height}px`, padding: `${top}px ${right}px ${bottom}px ${left}px`, background: k.back === false ? "transparent" : k.back_colour, "border-color": k.border } },
    titled && h("div", { class: "v-title", css: { color: k.title_colour, "font-size": `${size}px`, "font-weight": k.title_bold ? 700 : 500, "text-align": k.title_align } }, v.title),
    sketch(v, w - left - right - 2, height - top - bottom - 2 - (titled ? size * 1.45 : 0), dates));
}
/** A page at its own size, scaled by CSS. `visual` makes each visual's element, `full` adds how the page looks. */
function paper(p, scale, visual, full) {
  const [w, height] = p.size;
  const place = (el, { box, z }) => { el.style.zIndex = z; [["left", 0], ["top", 1], ["width", 2], ["height", 3]].forEach(([k, i]) => (el.style[k] = `${box[i]}px`)); return el; };
  const inner = h("div", { class: "paper-in", css: { width: `${w}px`, height: `${height}px`, transform: `scale(${scale})`, background: full && p.look.back_colour } },
    full && p.decorations.filter((d) => !isHidden(p, d)).map((d) => decoration(d, image, action(d))), p.visuals.filter((v) => v.box.length && !isHidden(p, v)).map((v) => place(visual(info.get(v.id)), v)));
  if (full && p.look.image) image(inner, p.look.image);
  return h("div", { class: "paper", css: { width: `${w * scale}px`, height: `${height * scale}px` } },
    inner);
}
function renderPage() {
  const area = h("div", { class: "desk" });
  $("view").replaceChildren(area);
  if (!page.visuals.length && !page.decorations.length) return area.replaceChildren(h("p", { class: "soft" }, "This page has no visuals that show data."));
  const scale = Math.min((area.clientWidth - 40) / page.size[0], (area.clientHeight - 100) / page.size[1]);
  area.replaceChildren(
    paper(page, scale, (v) => {
      const start = (e) => go(v.id, e.currentTarget);
      const props = { class: "live", role: "button", tabindex: 0, title: `${v.title}${v.look.slicer?.chosen ? `\nSaved as: ${v.look.slicer.chosen}` : ""}\nClick to see what it uses`, "aria-label": `${v.title}, see what it uses`, onclick: start, onkeydown: (e) => { if (e.key === "Enter") start(e); } };
      return visualBox(v, props);
    }, true),
    h("p", { class: "soft" }, "Click a visual to see what it uses. Grey bars stand for values, which are not read."));
  if (marks.size) area.append(h("p", { class: "soft" }, marked ? ["Shown as in the bookmark ", h("b", {}, marked.name), ". "] : "Changed by a bookmark. ", h("button", { class: "tool", onclick: () => showBookmark(null) }, "Back to the saved report")));
  // visuals that lie under others can't be clicked on the page, so they are listed below it
  const under = [...area.querySelectorAll(".live")].filter((el) => {
    const r = el.getBoundingClientRect();
    return ![0.1, 0.3, 0.5, 0.7, 0.9].some((x) => [0.15, 0.5, 0.85].some((y) => document.elementFromPoint(r.left + r.width * x, r.top + r.height * y)?.closest(".live") === el));
  }).map((el) => info.get(el.dataset.id));
  const list = (text, visuals) => visuals.length && area.append(h("p", { class: "soft" }, text, visuals.map((v) => [h("button", { class: "tool", onclick: () => go(v.id) }, v.title), " "])));
  list("Behind other visuals: ", under);
  list("Hidden in the report: ", page.visuals.filter((v) => isHidden(page, v)));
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
      cards.set(key, { id, name: t?.name ?? (id === "?" ? "Not in the model" : id), source: { calculated: "calculated table", parameter: "field parameter" }[t?.kind], rows: [] });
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
  return h("div", { class: "lane" }, h("h3", {}, title), cards.map((c) =>
    h("div", { class: `card ${c.id === "?" ? "gone" : ""}` },
      h("button", { class: "head", "data-node": c.id, "data-alone": c.id, disabled: c.id === "?" || c.plain, title: c.name }, icon("TABLE"), h("span", {}, c.name)),
      c.source && h("div", { class: "source" }, c.source),
      c.rows.map((n) => h("button", { class: "field", "data-node": n.id, title: n.opens || info.has(n.id) ? n.name : `${n.name}\nThe report uses this field, but the model doesn't have it`, "data-alone": n.opens || n.id }, icon(n.type), h("span", {}, n.name), tag?.(n) && h("small", {}, tag(n)))))));
}
/** What a link says, read from left to right. */
function meaning(edge, to) {
  if (edge.joins) return `${edge.filter ? "(inactive) " : ""}filters`;
  const x = info.get(to);
  if (x?.type === "VISUAL") return edge.filter ? "filters" : "is used in";
  return x?.type === "MEASURE" ? "is in the formula of" : "is used to make";
}
const numbers = new WeakMap();
let last = 0;
const number_of = (el) => numbers.get(el) ?? (numbers.set(el, ++last), last);
/**
 * Straight lines with rounded corners, as in Power BI's model view. A line only goes up or down between two
 * columns, and crosses a column where no card is: straight on if it can, else through the nearest opening.
 * Lines to the same target run together; others get their own track. Returns one path per link.
 */
function routes(columns, links, box) {
  const cols = columns.map((el) => {
    const r = box(el), cards = [...el.children].filter((c) => c.getClientRects().length).map(box);
    if (cards.length > 1 && el.firstElementChild.matches("h3")) cards.splice(0, 2, { ...cards[1], t: cards[0].t }); // a title belongs to its first card
    if (el.matches(".right") && cards.length) Object.assign(r, { l: cards[0].l });
    return { ...r, cards };
  });
  const tracks = new Map(); // a gap between columns, or an opening between cards -> who runs there
  const track = (where, who) => { if (!tracks.has(where)) tracks.set(where, []); if (!tracks.get(where).includes(who)) tracks.get(where).push(who); return () => [tracks.get(where).indexOf(who), tracks.get(where).length]; };
  const at = (y) => (typeof y === "number" ? y : y.near);
  /** Where a line at height y crosses column k on its way to height goal. */
  const crossing = (k, y, goal, who) => {
    const { cards } = cols[k];
    const slack = typeof y === "number" ? 4 : 12; // a line between two cards may still shift a little
    if (!cards.some((c) => at(y) > c.t - slack && at(y) < c.b + slack)) return y;
    const openings = [...cards.slice(1).map((c, n) => [cards[n].b, c.t]), [cards.at(-1).b, Infinity]];
    if (cards[0].t > 40) openings.unshift([-Infinity, cards[0].t]);
    const near = ([lo, hi]) => (lo === -Infinity ? hi - 12 : hi === Infinity ? lo + 12 : (lo + hi) / 2);
    const cost = (o) => Math.abs(near(o) - at(y)) + Math.abs(near(o) - goal);
    const [lo, hi] = openings.reduce((best, o) => (cost(o) < cost(best) ? o : best)), place = track(`${k} ${lo}`, who);
    if (lo === -Infinity) return hi - 10 - place()[0] * 5;
    if (hi === Infinity) return lo + 10 + place()[0] * 5;
    return { near: near([lo, hi]), get: () => { const [n, all] = place(); return lo + ((n + 1) * (hi - lo)) / (all + 1); } };
  };
  const plans = links.map(({ a, b, key, filter }) => {
    const p = box(a), q = box(b), dip = filter ? 7 : 0; // a filter runs just below, so it never hides a solid line
    const i = columns.findIndex((c) => c.contains(a)), j = columns.findIndex((c) => c.contains(b)), end = q.y + dip;
    let y = p.y + dip;
    if (i === j) { const x = track(`gap ${i + 1}`, key); return [[p.r, y], [[i + 1, x], y], [[i + 1, x], end], [q.r, end]]; }
    if (i < j && p.r > q.l) return null; // slid under the visual
    const step = i < j ? 1 : -1, points = [[i < j ? p.r : p.l, y]]; // a calculated table can be made from a measure: that line runs back
    for (let k = i + step; k !== j + step; k += step) {
      const next = k === j ? end : crossing(k, y, end, key), gap = i < j ? k : k + 1;
      if (next !== y) { const x = track(`gap ${gap}`, key); points.push([[gap, x], y], [[gap, x], next]); }
      y = next;
    }
    return [...points, [i < j ? q.l : q.r, y]];
  });
  const flat = ([x, y]) => {
    if (typeof x !== "number") {
      const [k, place] = x, [n, all] = place(), r = cols[k]?.l ?? cols[k - 1].r + 40, l = Math.min(cols[k - 1].r, r - 34);
      x = l + 8 + ((n + 0.5) * (r - l - 22)) / all; // room for the arrow on the right
    }
    return [x, typeof y === "number" ? y : y.get()];
  };
  return plans.map((plan) => {
    if (!plan) return null;
    const pts = plan.map(flat);
    let d = `M${pts[0].join(" ")}`;
    for (let n = 1; n < pts.length - 1; n++) { // round each corner
      const [o, c, e] = [pts[n - 1], pts[n], pts[n + 1]], far = (u) => Math.hypot(u[0] - c[0], u[1] - c[1]), r = Math.min(16, far(o) / 2, far(e) / 2);
      const to = (u) => [0, 1].map((m) => (c[m] + ((u[m] - c[m]) * r) / (far(u) || 1)).toFixed(1)).join(" ");
      d += `L${to(o)}Q${c.map((v) => v.toFixed(1)).join(" ")} ${to(e)}`;
    }
    return `${d}L${pts.at(-1).join(" ")}`;
  });
}
/**
 * The lines on a board, between elements marked data-node. Nothing picked: one soft line
 * per card, and one to every visual. Picked: the exact path of that field; everything else fades.
 */
const LINES = ["#0f6cbd", "#c4500c", "#107c41", "#8764b8", "#c2327d", "#008083", "#8a6100", "#3b3fb6", "#a4262c", "#5d7a00"];
function wires(board, edges) {
  // every table has its own colour, and so have the lines that leave it; the table in focus stays grey
  if (!edges[0]?.joins) board.querySelectorAll(".card:not(.me)").forEach((c, i) => c.style.setProperty("--line-colour", LINES[i % LINES.length]));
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
  /** Where a line to this id ends: the field or visual itself, its card, or the name of its page while that is closed. */
  function end(id, exact) {
    const el = spot.get(id), shut = el.closest("details:not([open])");
    return shut ? shut.firstElementChild : exact || el.matches(".result") ? el : el.closest(".card") || el;
  }
  function paint() {
    board.querySelectorAll(".lane, .right").forEach((l) => { l.style.top = `${Math.min(8, board.clientHeight - l.offsetHeight - 8)}px`; }); // a column taller than the board scrolls to its end before it stays put
    const base = board.getBoundingClientRect(), wide = board.scrollWidth > board.clientWidth;
    board.classList.toggle("wide", wide); // the columns then slide under the visual
    const box = (el) => { const r = el.getBoundingClientRect(), l = r.left - base.left + board.scrollLeft, t = r.top - base.top + board.scrollTop; return { l, r: l + r.width, t, b: t + r.height, y: t + Math.min(r.height / 2, 90) }; };
    const pairs = new Map();
    for (const e of edges) {
      if (kept && !kept.has(e)) continue;
      const hot = line ? line.includes(e) : path?.has(e);
      const a = end(e.from, hot), b = end(e.to, hot);
      if (!a.getClientRects().length || !b.getClientRects().length) continue; // hidden
      if (a === b || a.closest(".card") === b || b.closest(".card") === a || (a.classList.contains("head") && a.closest(".card") === b.closest(".card"))) continue;
      if (!pairs.has(a)) pairs.set(a, new Map());
      const key = `${number_of(b)}${e.filter ? "f" : ""}${hot ? "h" : ""}`, old = pairs.get(a).get(key);
      const run = b.matches("summary") ? `from ${number_of(a)}${e.filter ? "f" : ""}` : key; // one line from a card to all pages, which branches at their names
      pairs.get(a).set(key, { a, b, key: run, hot, filter: e.filter, edges: [...(old?.edges || []), e] });
    }
    const links = [...pairs.values()].flatMap((m) => [...m.values()]), out = new Map();
    const d = routes([...board.querySelectorAll(".lane, .right")].filter((l) => l.getClientRects().length), links, box);
    links.forEach((x, n) => d[n] && out.set(d[n], out.has(d[n]) ? { ...out.get(d[n]), edges: [...out.get(d[n]).edges, ...x.edges] } : x));
    svg.replaceChildren(h("marker", { id: "arrow", viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 8, markerHeight: 8, markerUnits: "userSpaceOnUse", orient: "auto" }, h("path", { d: "M0 0L8 4L0 8z", fill: "context-stroke", stroke: "none" })), ...[...out].sort((a, b) => !!a[1].hot - !!b[1].hot).flatMap(([d, x]) => [
      h("path", { d, "marker-end": "url(#arrow)", css: { "--line-colour": x.a.closest(".card")?.style.getPropertyValue("--line-colour") || null }, class: `link ${x.filter ? "filter" : ""} ${x.hot ? "near" : near ? "far" : ""}` }),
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
  board.querySelectorAll("details").forEach((d) => d.addEventListener("toggle", paint));
  board.addEventListener("scroll", paint); // the visual stays put while the cards scroll
  board.querySelectorAll("button[data-node], .thumb-name").forEach((el) => { // pointing at a field, a table or a page shows its path
    el.addEventListener("mouseenter", () => line || kept || mark(el));
    el.addEventListener("mouseleave", () => line || kept || mark(null));
  });
  board.addEventListener("click", (e) => {
    const el = e.target.closest("[data-alone]");
    if (el) only(el.classList.contains("alone") ? null : el);
    else if (!e.target.closest("button, summary, .pop")) kept && !line ? only(null) : mark(null); // a click beside everything undoes the last one
  });
  if (board.querySelector(".stage")) board.scrollLeft = board.scrollWidth; // too many columns: start at the measures next to the visual
  paint();
  /** Leaves only one field on the board: what it is built from and what is built from it here. Its formula is in the Query pane. */
  function only(el) {
    mark(null);
    board.querySelectorAll(".away, .alone").forEach((x) => x.classList.remove("away", "alone"));
    kept = null;
    board.classList.toggle("only", !!el);
    if (!el) { count(); showQuery(); return paint(); }
    const head = el.classList.contains("head"), x = info.get(el.dataset.alone);
    kept = walk(head ? [...el.closest(".card").querySelectorAll("[data-node]")].map((n) => n.dataset.node) : [el.dataset.node]); // a table stands for its fields here
    const gone = (n) => !kept.ids.has(n.dataset.node);
    board.querySelectorAll(".field").forEach((n) => { n.classList.toggle("away", gone(n)); });
    for (const box of [".card:not(.me)", ".thumb", ".lane:not(.self)"]) board.querySelectorAll(box).forEach((b) => b.classList.toggle("away", ![...b.querySelectorAll("[data-node]")].some((n) => !gone(n))));
    count();
    el.classList.add("alone");
    const name = el.querySelector("span:not(.icon)").textContent, node = el.dataset.node;
    showQuery({ id: node, name, type: node === x?.id ? x.type : x ? "MEASURE" : "MISSING", opens: x && node !== x.id && x.id });
    board.scrollTop = 0;
    board.scrollLeft = board.querySelector(".stage") ? board.scrollWidth : 0;
    paint();
  }
  /** The number next to a page: how many of its visuals are in the list now. */
  function count() {
    board.querySelectorAll(".thumb:not(.maybe)").forEach((t) => (t.querySelector("summary .soft").textContent = plural(t.querySelectorAll(".field:not(.away)").length, "visual")));
  }
  function mark(el) {
    const all = el?.closest(el.matches(".head") ? ".card" : ".thumb-name") && el.parentElement; // a table or a page stands for all that is in it
    const ids = all ? [...all.querySelectorAll("[data-node]")].map((n) => n.dataset.node) : el ? [el.dataset.node] : [];
    line = null;
    board.querySelector(".pop")?.remove();
    path = ids.length ? walk(ids) : null;
    near = path?.ids;
    board.querySelectorAll("[data-node]").forEach((n) => n.classList.toggle("chosen", ids.length === 1 && n.dataset.node === ids[0]));
    light();
  }
}

// ------------------------------------------------------------ one visual, right
function renderVisual() {
  const v = info.get(focus.id);
  const direct = new Map(focus.edges.filter((e) => e.to === v.id).map((e) => [e.from, e]));
  const shown = new Set(v.shows);
  // what the visual is calculated from, and the fields that filter it; not what those filters are made of
  const flow = focus.edges.filter((e) => !e.filter), into = Map.groupBy(flow, (e) => e.to), used = new Set([v.id]);
  for (const id of used) for (const e of into.get(id) || []) used.add(e.from);
  const nodes = focus.nodes.filter((n) => used.has(n.id) || direct.has(n.id));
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
  const edges = focus.edges.filter((e) => used.has(e.to)).flatMap((e) => (e.to === v.id && !e.filter && summed.has(e.from) ? [{ ...e, to: summed.get(e.from) }, { ...e, from: summed.get(e.from) }] : [e]));
  const tag = (n) => (n.opens ? null : !direct.has(n.id) ? (level.get(n.id) === 1 ? "indirect" : null) : shown.has(n.id) ? null : direct.get(n.id).filter ? `${v.filter_from[n.id] || "visual"} filter` : "title or format");
  const gone = [...direct.keys()].filter((id) => !info.has(id)).length, [, , w, height] = v.box.length ? v.box : [0, 0, 400, 300], room = Math.max(300, Math.min(540, $("view").clientWidth - 76 - lanes.size * 220));
  const scale = Math.min(room / w, 420 / height, 1.7);
  const stage = h("div", { class: "stage", css: { width: `${w * scale}px`, height: `${height * scale}px` } }, visualBox({ ...v, box: [0, 0, w, height] }, { css: null }));
  stage.firstChild.style.transform = `scale(${scale})`;
  const board = h("div", { class: "board" },
    [...lanes.keys()].sort((a, b) => (b || 99) - (a || 99)).map((l) => laneEl(l > 1 ? "Measures behind them" : l ? "Measures" : "Tables and columns", lanes.get(l), tag)),
    h("div", { class: "right" }, h("div", { "data-node": v.id }, stage), // the lines aim at this box: it stays put while the visual flies in
     
      gone > 0 && h("p", { class: "facts bad" }, `${plural(gone, "field")} it uses ${gone === 1 ? "is" : "are"} no longer in the model.`)));
  $("view").replaceChildren(h("div", { class: "sheet" }, header(v.title, `Visual on ${v.page.name}`, "Built from  →"), board));
  wires(board, edges);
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
  /** A page by name. Opened: a small map of where, then every visual by name; the browser closes the page that was open (`name`). */
  const result = ({ p, visuals }, sure) => {
    const lit = new Set(visuals.map((v) => v.id));
    return h("details", { class: `thumb ${sure ? "" : "maybe"}`, name: "page" },
      h("summary", { class: "thumb-name" }, h("b", {}, p.name), h("span", { class: "soft" }, plural(visuals.length, "visual"))),
      h("button", { title: `Open ${p.name}`, onclick: () => turnTo(p) }, paper(p, 238 / p.size[0], (v) => h("i", { class: `spot ${lit.has(v.id) ? "lit" : ""}` }))),
      visuals.map((v) => h("button", { class: "field result", "data-node": sure ? v.id : null, title: v.title, onclick: (e) => go(v.id, e.currentTarget) }, icon("VISUAL"), h("span", {}, v.title), sure && !direct.has(v.id) && x.type !== "TABLE" ? h("small", {}, "indirect") : direct.get(v.id)?.filter ? h("small", {}, "filter") : isHidden(p, v) && h("small", {}, "hidden"))));
  };
  const board = h("div", { class: "board" },
    [...up.keys()].sort((a, b) => (b || 99) - (a || 99)).map((l) => laneEl(l > 1 ? "Measures behind them" : "Built from", up.get(l))),
    h("div", { class: "lane self" }, h("h3", {}, x.type === "MEASURE" ? "This measure" : x.type === "TABLE" ? "This table" : "This column"),
      h("div", { class: "card me", "data-node": x.id },
        h("div", { class: "fact-head" }, icon(x.type), h("b", {}, x.name)),
        x.description && h("p", {}, x.description),
        x.unresolved?.length > 0 && h("p", { class: "bad" }, `Not found in the model: ${x.unresolved.join(", ")}`),
        !users.size && h("p", { class: "soft" }, "No visual in this report uses it."))),
    [...down.keys()].sort((a, b) => a - b).map((l) => laneEl(l > 1 ? "Used by those" : "Used by", down.get(l))),
    (pages.length || also.length) > 0 && h("div", { class: "lane pages" }, pages.length > 0 && [h("h3", {}, `Used by ${plural(users.size, "visual")} on ${plural(pages.length, "page")}`), pages.map((g) => result(g, true))], also.length > 0 && [h("h3", {}, "May be affected through a relationship"), also.map((g) => result(g, false))]));
  $("view").replaceChildren(h("div", { class: "sheet" }, header(x.name, x.type === "TABLE" ? "Table" : `${x.type === "MEASURE" ? "Measure" : "Column"} in ${info.get(x.table)?.name}`, users.size ? "Click a page to see its visuals" : ""), board));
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
      board));
  paneTitle(checks.length ? `Things to check (${checks.length})` : "Nothing to check");
  $("formula").replaceChildren(...checks.map((c) => h("details", {},
    h("summary", {}, h("span", { class: `risk ${c.severity === "high" ? "HIGH" : c.severity === "medium" ? "MEDIUM" : ""}` }, c.severity), " ", c.title),
    h("p", { class: "soft" }, c.detail),
    (c.items || []).map((i) => (info.has(i) ? h("button", { class: "link-row", onclick: () => go(i) }, i) : h("p", {}, i))))));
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
    h("h3", {}, r.row_count > r.rows.length ? `Rows: first ${num(r.rows.length)} of ${num(r.row_count)}, differences first` : "Rows"),
    h("table", {},
      h("tr", {}, h("th", {}, "Result"), r.keys.map((k) => h("th", {}, k)), r.values.flatMap((v) => [`${v}: Power BI`, `${v}: Excel`, "Difference"]).map((t) => h("th", { class: "n" }, t))),
      r.rows.map((row) => h("tr", {}, h("td", { class: RESULT[row.status][1] }, RESULT[row.status][0]), r.keys.map((k) => h("td", {}, String(row.keys[k] ?? ""))),
        row.cells.flatMap((c) => [c.left, c.right, c.difference]).map((v) => h("td", { class: "n" }, num(v)))))),
  ].flat();
}

// --------------------------------------------------------------------- start
$("search").oninput = () => renderData();
/** The files opened before, under the Open button. */
async function fillFiles() {
  const files = (await call("", "recent")) || [];
  $("files").replaceChildren(...recentFiles(files, fillFiles), h("button", { onclick: () => { $("files").hidePopover(); openWith("open"); } }, files.length ? "Choose another file…" : "Choose a file…"));
}
$("files").addEventListener("beforetoggle", (e) => {
  if (e.newState !== "open") return;
  $("files").style.left = `${$("open").offsetLeft}px`;
  fillFiles();
});
// The sidebar: a click on its button docks it or closes it; resting the mouse there only shows it for a moment, over the panes.
let slide;
const views = $("views"), docked = () => !views.hidden && !views.classList.contains("peek");
/** `how`: "dock", "peek" or "" (closed). */
function sidebar(how) {
  clearTimeout(slide);
  views.hidden = !how;
  views.classList.toggle("peek", how === "peek");
  $("menu").setAttribute("aria-expanded", !!how);
}
for (const el of [$("menu"), views]) {
  el.addEventListener("mouseenter", () => { clearTimeout(slide); if (views.hidden) slide = setTimeout(() => sidebar("peek"), 200); });
  el.addEventListener("mouseleave", () => { clearTimeout(slide); if (!docked()) slide = setTimeout(() => sidebar(""), 250); });
}
$("menu").onclick = () => {
  sidebar(docked() ? "" : "dock");
  localStorage.setItem("sidebar", docked() ? "dock" : "");
};
sidebar(localStorage.getItem("sidebar"));
$("files").addEventListener("toggle", (e) => $("open").setAttribute("aria-expanded", e.newState === "open"));
$("refresh").onclick = () => openWith("refresh");
document.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => {
  turn++;
  if (b.dataset.view === "report" && view === "report") focus = null; // a second click goes back to the page
  view = b.dataset.view;
  if (!docked()) sidebar("");
  render();
}));
addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.key === "o") { e.preventDefault(); openWith("open"); }
  if (document.querySelector(":popover-open")) return; // Esc closes an open menu first
  if (e.key === "Escape" && views.classList.contains("peek")) return sidebar("");
  if (e.key === "Escape" && view === "report" && focus) { // one step at a time: the note on a line, the clicked field, then the page before
    const opened = document.querySelector(".pop") ? document.querySelector(".board") : document.querySelector(".alone");
    if (opened) opened.click();
    else goBack();
  } else if (e.key === "Escape" && view === "report" && marks.size) showBookmark(null);
});
let resizing;
new ResizeObserver(() => { // the window or a pane got another size: fit the page again (a lineage redraws its own lines)
  clearTimeout(resizing);
  resizing = setTimeout(() => model && view === "report" && !focus && page && renderPage(), 60);
}).observe($("view"));
/** Drag the edge of a pane, or use the arrow keys; a double click gives it its own width back. The width is kept. */
for (const grip of document.querySelectorAll(".grip")) {
  const pane = $(grip.dataset.pane), key = `width of ${pane.id}`, way = pane.id === "query" ? 1 : -1;
  const set = (width) => {
    pane.style.width = width ? `${width}px` : "";
    grip.setAttribute("aria-valuenow", Math.round(pane.offsetWidth));
  };
  const keep = () => localStorage.setItem(key, pane.offsetWidth);
  set(Number(localStorage.getItem(key)));
  grip.onpointerdown = (e) => {
    const from = e.clientX, width = pane.offsetWidth;
    grip.setPointerCapture(e.pointerId);
    grip.onpointermove = (m) => set(width + (m.clientX - from) * way);
    grip.onlostpointercapture = () => { grip.onpointermove = null; keep(); };
    e.preventDefault(); // no text gets selected on the way
  };
  grip.onkeydown = (e) => {
    const step = { ArrowLeft: -20, ArrowRight: 20 }[e.key];
    if (step) { set(pane.offsetWidth + step * way); keep(); }
  };
  grip.ondblclick = () => { set(0); localStorage.removeItem(key); };
}
async function begin() {
  render();
  await openWith("start");
}
if (window.pywebview?.api) begin();
else addEventListener("pywebviewready", begin);
