"use strict";
// Draws a visual from how the report sets it up: its wells, names, colours, sizes and sorting.
// What the file doesn't hold (the numbers, and most axis values) is a grey bar, never an invented value.
// Names come from files that aren't trusted, so text is only ever set as text: never build HTML from it.

const SVG = ["svg", "path", "rect", "circle", "text", "marker"];
function h(tag, props, ...kids) {
  const el = SVG.includes(tag) ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "css") Object.entries(v).forEach(([name, value]) => value != null && el.style.setProperty(name, value));
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(3).filter((x) => x != null && x !== false));
  return el;
}

let HUES = ["#118dff", "#12239e", "#e66c37", "#6b007b", "#e044a7", "#744ec2"];
const PX = 4 / 3; // Power BI sizes text in points
const SOFT = "#c8c6c4";
/** The same "random" numbers for the same visual, so it looks the same everywhere. */
function dice(seed) {
  let a = [...seed].reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619), 2166136261);
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const box = (x, y, width, height, fill, more) => h("rect", { x, y, width: Math.max(width, 0), height: Math.max(height, 0), fill, ...more });
const rule = (x1, y1, x2, y2, stroke = "#e6e4e2", width = 1) => h("path", { d: `M${x1} ${y1}L${x2} ${y2}`, stroke, "stroke-width": width, opacity: width < 1 ? width : null });
const words = (x, y, text, size, fill, anchor = "start", room = 1e9) => {
  const fits = Math.floor(room / (size * 0.52));
  return h("text", { x, y, fill, "font-size": size, "text-anchor": anchor }, text.length > fits ? `${text.slice(0, Math.max(fits - 1, 1))}…` : text);
};
const ink = (x, y, width, size, fill = SOFT) => box(x, y - size * 0.62, width, size * 0.55, fill, { rx: 2 });

/** What is in the wells whose name matches, in the report's order. */
const well = (v, re) => v.parts.filter((p) => re.test(p.role));

/** A chart with two axes, `w` by `height` pixels. `dates` says whether its axis runs over time. */
function plot(v, w, height, dates) {
  const k = v.look, t = v.kind.toLowerCase(), roll = dice(v.id);
  const cats = well(v, /category|axis|^x$/i), split = well(v, /series|legend/i)[0], y2 = well(v, /y2/i);
  const ys = v.parts.filter((p) => p.measure && !/y2|tooltip|size|^x$/i.test(p.role));
  const flat = t.includes("bar") && !t.includes("column"), combo = t.includes("combo"), lines = !combo && (t.includes("line") || t.includes("area"));
  const stacked = !lines && !t.includes("clustered"), whole = t.includes("hundred");
  const known = (k.series || []).filter(([field]) => !split || field === split.id.slice(split.id.indexOf("[") + 1, -1));
  const many = split ? Math.min(Math.max(known.length, known.length ? 1 : 3), 8) : Math.max(ys.length, 1);
  const colour = (i) => (split ? known[i]?.[2] : k.field_colours?.[ys[i]?.query] ?? (many === 1 && k.base_colour)) || HUES[i % HUES.length];
  const n = dates ? 12 : 7, x = k.x || {}, y = k.y || {}, out = [];
  let top = 2, left = 2, right = w - 2, bottom = height - 2;

  const legend = k.legend || {}, entries = split ? known.map(([, name], i) => [name, known[i][2]]) : [...ys.map((p, i) => [p.name, colour(i)]), ...y2.map((p, i) => [p.name, HUES[(many + i) % HUES.length]])];
  if (legend.show ?? (split || entries.length > 1)) {
    const size = (legend.size || 9) * PX, ends = /bottom/i.test(legend.at || ""), side = /right|left/i.test(legend.at || "");
    let at = 4, row = ends ? height - 4 : size;
    if (side) { right -= Math.min(w * 0.25, 120); at = right + 10; }
    const show = entries.length ? entries : [["", HUES[0]], ["", HUES[1]], ["", HUES[2]]];
    if (split && !side) { out.push(words(at, row, split.name, size, "#605e5c", "start", w * 0.3)); at += Math.min(split.name.length * size * 0.52, w * 0.3) + 10; }
    for (const [name, hue] of show) {
      const wide = name ? name.length * size * 0.52 : 34;
      if (side ? row > height - size : at + wide + size > w) break;
      out.push(h("circle", { cx: at + size * 0.3, cy: row - size * 0.32, r: size * 0.3, fill: hue || SOFT }), name ? words(at + size * 0.8, row, name, size, legend.colour || "#605e5c", "start", side ? w - at - size : 1e9) : ink(at + size * 0.8, row, 30, size));
      if (side) row += size * 1.6; else at += wide + size * 1.9;
    }
    if (ends) bottom -= size * 1.7; else if (!side) top += size * 1.7;
  }
  // the axis with the categories, then the one with the values; a bar chart has them the other way round
  const xs = (x.size || 9) * PX, ysz = (y.size || 9) * PX, low = flat ? y : x, side = flat ? x : y;
  const lowSize = flat ? ysz : xs, sideSize = flat ? xs : ysz, sideInk = flat ? Math.min(w * 0.22, 70) : sideSize * 2.2;
  const lowName = flat ? ys[0] : cats[cats.length - 1], sideName = flat ? cats[0] : ys[0];
  if ((low.title ?? true) && lowName) { out.push(words((left + right) / 2, bottom - 2, lowName.name, lowSize, "#605e5c", "middle", w)); bottom -= lowSize * 1.4; }
  if ((side.title ?? true) && sideName) { out.push(h("text", { transform: `translate(${left + sideSize * 0.8} ${(top + bottom) / 2}) rotate(-90)`, "font-size": sideSize, fill: "#605e5c", "text-anchor": "middle" }, sideName.name.slice(0, Math.floor((bottom - top) / sideSize / 0.52)))); left += sideSize * 1.5; }
  const lowRow = bottom - 2;
  if (low.show !== false) bottom -= lowSize * 1.6;
  if (side.show !== false) left += sideInk + 6;
  const step = ((flat ? bottom - top : right - left)) / n, long = flat ? right - left : bottom - top;
  if (long < 4 || step < 1) return h("svg", { class: "chart", width: w, height }, out);

  for (let i = 0; i <= 4; i++) { // the value axis: its lines and labels
    const at = flat ? left + (long * i) / 4 : bottom - (long * i) / 4;
    if (y.grid ?? true) out.push(flat ? rule(at, top, at, bottom, y.grid_colour, y.grid_width) : rule(left, at, right, at, y.grid_colour, y.grid_width));
    if (y.show !== false) out.push(flat ? ink(Math.min(at, right - 20), lowRow, 20, lowSize, SOFT) : ink(left - 6 - sideSize * 1.8, at + sideSize * 0.3, sideSize * 1.8, sideSize));
  }
  const rise = (i) => (v.sort === "down" ? 0.92 * 0.8 ** i : dates ? 0.42 + (i / n) * 0.38 + roll() * 0.16 : 0.3 + roll() * 0.6);
  const tall = Array.from({ length: n }, (_, i) => (whole ? 1 : rise(i)));
  const middle = (i) => (flat ? top : left) + step * (i + 0.5);
  for (let i = 0; i < n; i++) if (x.show !== false) out.push(flat ? ink(left - 6 - sideInk * 0.8, middle(i) + sideSize * 0.3, sideInk * 0.8, sideSize) : ink(middle(i) - Math.min(step * 0.7, lowSize * 2.6) / 2, lowRow, Math.min(step * 0.7, lowSize * 2.6), lowSize));
  const tag = (cx, cy, on) => k.labels && out.push(box(cx - 9, cy - 3, 18, 5, on ? "#ffffffb0" : "#8a8886", { rx: 2 }));

  const path = (values, hue, fill) => {
    const pts = values.map((r, i) => [middle(i), bottom - r * long]);
    const d = `M${pts.map((p) => p.map((q) => q.toFixed(1)).join(" ")).join("L")}`;
    if (fill) out.push(h("path", { d: `${d}L${middle(n - 1)} ${bottom}L${middle(0)} ${bottom}Z`, fill: hue, opacity: 0.3 }));
    out.push(h("path", { d, stroke: hue, fill: "none", "stroke-width": 2, "stroke-linejoin": "round" }));
    pts.forEach(([a, b]) => tag(a, b - 8));
  };
  if (lines) for (let s = 0; s < many; s++) path(tall.map((r) => Math.min(r * (1 - s / (many + 1)) + roll() * 0.06, 0.96)), colour(s), t.includes("area"));
  else {
    const share = Array.from({ length: many }, () => 0.4 + roll()), sum = share.reduce((a, b) => a + b), thick = step * (n > 9 ? 0.74 : 0.66);
    for (let i = 0; i < n; i++) {
      let from = 0;
      const size = long * tall[i] * (combo ? 0.8 : 0.94) * (whole ? 1 / 0.94 : 1);
      for (let s = 0; s < many; s++) {
        const part = stacked ? (size * share[s]) / sum : size * (0.6 + roll() * 0.4), wide = stacked ? thick : thick / many;
        const across = middle(i) - thick / 2 + (stacked ? 0 : wide * s);
        out.push(flat ? box(left + from, across, part, wide - (stacked ? 0 : 1), colour(s)) : box(across, bottom - from - part, wide - (stacked ? 0 : 1), part, colour(s)));
        if (part > 12 && wide > 20) flat ? tag(left + from + part / 2, across + wide / 2, true) : tag(across + wide / 2, bottom - from - part / 2, true);
        if (stacked) from += part;
      }
    }
    if (combo) y2.forEach((p, s) => path(tall.map((r) => 0.55 + r * 0.35 - s * 0.12), k.field_colours?.[p.query] || HUES[(many + s) % HUES.length]));
  }
  return h("svg", { class: "chart", width: w, height }, out);
}

/** Ups and downs from a first total to a last one. */
function waterfall(v, w, height) {
  const { up_colour = "#1aab40", down_colour = "#d64550", sum_colour = HUES[0] } = v.look.mood || {};
  const bars = [[0, 0.52], [0.52, 0.2], [0.72, 0.14], [0.68, 0.18, 1], [0.5, 0.18, 1], [0.5, 0.26], [0, 0.76]];
  const step = w / bars.length, long = height - 26;
  return h("svg", { class: "chart", width: w, height }, bars.map(([from, tall, down], i) => [
    box(i * step + step * 0.14, long - (from + tall) * long + 8, step * 0.72, tall * long, i % 6 === 0 ? sum_colour : down ? down_colour : up_colour),
    ink(i * step + step / 2 - 9, long - (from + tall) * long + 4, 18, 9, "#8a8886"), ink(i * step + step * 0.2, height - 4, step * 0.6, 10)]), rule(0, long + 8, w, long + 8));
}

/** A table or matrix: its own headings, widths, text sizes and total. Cells are grey bars. */
function grid(v, w, height) {
  const k = v.look, head = k.head || {}, roll = dice(v.id), size = (k.cell_size || 10) * PX, top = (head.size || 10) * PX;
  const rows = well(v, /^rows/i), over = well(v, /^columns/i), values = well(v, /^values/i);
  const cell = (p, repeat) => ({ name: p.name, measure: p.measure, width: k.widths?.[p.query] ?? Math.max(p.name.length * top * 0.55 + 14, 60), repeat });
  const matrix = rows.length || over.length;
  const cols = matrix ? [...rows.slice(0, 1).map((p) => cell(p)), ...(over.length ? Array.from({ length: 12 }, () => values.map((p) => cell(p, true))).flat() : values.map((p) => cell(p)))] : v.parts.map((p) => cell(p));
  const count = Math.min(Math.ceil(height / (size * 1.75)), 60), total = matrix || k.total !== false;
  const style = { "text-align": null, "font-size": `${top}px`, color: head.colour, background: head.back_colour || "transparent", "font-weight": head.bold === false ? 400 : 600, "border-bottom-color": head.line_colour };
  const body = (name, bold) => h("tr", { class: bold ? "sum" : "" }, cols.map((c, i) => h("td", { class: c.measure ? "n" : "" }, name && !i ? name : h("i", { css: { width: `${c.measure ? 24 + roll() * 22 : 40 + roll() * 45}%`, height: `${size * 0.55}px` } }))));
  const sideways = (e) => { // the wheel moves a wide table sideways, as there are no more rows to show
    const el = e.currentTarget, was = el.scrollLeft;
    el.scrollLeft += e.deltaX || e.deltaY;
    if (el.scrollLeft !== was) e.preventDefault();
  };
  return h("div", { class: "s-table", css: { "font-size": `${size}px` } }, h("div", { class: "s-scroll", onwheel: sideways },
    h("table", { css: { width: `${cols.reduce((a, c) => a + c.width, 0)}px` } }, h("colgroup", {}, cols.map((c) => h("col", { css: { width: `${c.width}px` } }))),
      h("thead", {}, over.length > 0 && h("tr", {}, h("th", { css: style }, over[0].name), cols.slice(1).map(() => h("th", { css: style }, h("i", { css: { width: "60%", height: `${top * 0.55}px` } })))),
        !(over.length && values.length < 2) && h("tr", {}, cols.map((c) => h("th", { class: c.measure ? "n" : "", css: style, title: c.name }, c.name)))),
      h("tbody", {}, Array.from({ length: count }, () => body())))),
    total && h("div", { class: "s-sum" }, "Total"));
}

const slice = (a, b, hue, hole) => {
  const at = (t, r) => `${50 + r * Math.sin(t * 6.283)} ${50 - r * Math.cos(t * 6.283)}`, big = b - a > 0.5 ? 1 : 0;
  return h("path", { d: `M${at(a, 46)}A46 46 0 ${big} 1 ${at(b, 46)}L${at(b, hole)}A${hole} ${hole} 0 ${big} 0 ${at(a, hole)}Z`, fill: hue });
};
const round = (v, hole) => h("svg", { class: "chart", viewBox: "0 0 100 100" }, [0, 0.42, 0.7, 0.88].map((a, i, all) => slice(a, all[i + 1] ?? 0.999, v.look.series?.[i]?.[2] || HUES[i], hole)));
const scaled = (box, ...kids) => h("svg", { class: "chart", viewBox: box, preserveAspectRatio: "none" }, kids);

/** A slicer as it is set up: a dropdown, a list, buttons, or a range. Its value is a bar, as on a card; the value it was saved with is in the tooltip. `dates` says whether its field is a date or a number. */
function slicer(v, dates) {
  const k = v.look, s = k.slicer || {}, size = (s.item_size || 10) * PX, name = s.text || v.parts.map((p) => p.name).join(", "), t = v.kind.toLowerCase();
  const mode = t.includes("advanced") ? "Buttons" : t.includes("text") ? "Text" : t.includes("list") ? "Basic" : k.mode || (dates ? "Between" : "Basic"); // the default isn't in the file
  const space = `${(s.item_space ?? 4) * PX}px`, item = { "font-size": `${size}px`, color: s.item_colour, background: s.item_back_colour, "border-color": s.line_colour && `color-mix(in srgb, ${s.line_colour} 25%, transparent)`, "padding-top": space, "padding-bottom": space };
  const bar = (width) => h("i", { css: { width, height: `${size * 0.72}px`, background: s.item_colour } }), field = (width, inner = "60%") => h("span", { class: "s-field", css: { ...item, width } }, bar(inner));
  const roll = dice(v.id), rows = Array.from({ length: 24 }, () => `${35 + roll() * 40}%`);
  const on = !!s.chosen, one = s.one || s.single;
  const row = (content, picked) => h("div", { class: picked ? "on" : "", css: { "margin-bottom": space } }, h("i", { class: one ? "dot" : "tick", css: { width: `${size}px`, height: `${size}px` } }), content);
  return h("div", { class: "s-slicer" },
    k.header !== false && h("span", { class: "s-name", css: { "font-size": `${(s.size || 10) * PX}px`, color: s.colour, background: s.back_colour, "font-weight": s.bold ? 600 : 400 } }, name),
    mode === "Dropdown" ? h("div", { class: "s-drop", css: item }, bar(`${30 + roll() * 20}%`)) :
    mode === "Text" ? field("100%") :
    mode === "Buttons" || (mode === "Basic" && s.across) ? h("div", { class: "s-tiles" }, rows.slice(0, 6).map((r, i) => h("div", { class: on && !i ? "on" : "", css: item }, bar(r)))) :
    mode === "Basic" ? h("div", { class: "s-list", css: { "font-size": `${size}px`, color: s.item_colour, background: s.item_back_colour } }, rows.map((r, i) => row(bar(r), on && !i))) :
    /relative/i.test(mode) ? h("div", { class: "s-range" }, field("30%"), field("20%"), field("40%")) :
    h("div", { class: "s-range" }, mode !== "Before" && field(), mode !== "After" && mode !== "Single" && field(), h("hr")));
}
function card(v) {
  const k = v.look, size = (k.size || (v.parts.length > 1 ? 14 : 27)) * PX;
  return h("div", { class: "s-card" }, v.parts.slice(0, 6).map((p) => h("div", {},
    h("b", { css: { height: `${size * 0.72}px`, width: `${size * 2.6}px`, background: k.colour } }),
    k.names !== false && h("span", { class: "s-name", css: { "font-size": `${(k.names_size || 10) * PX}px` } }, p.name))));
}

/** The body of a visual, `w` by `height` pixels. */
function sketch(v, w, height, dates) {
  const t = v.kind.toLowerCase();
  if (t.includes("slicer")) return slicer(v, dates);
  if (t.includes("card") || t === "kpi") return card(v);
  if (t.includes("table") || t.includes("matrix")) return grid(v, w, height);
  if (t.includes("waterfall")) return waterfall(v, w, height);
  if (t.includes("pie")) return round(v, 0);
  if (t.includes("donut")) return round(v, 28);
  if (t.includes("gauge")) return h("svg", { class: "chart", viewBox: "0 0 100 55" }, h("path", { d: "M10 50A40 40 0 0 1 90 50", stroke: "#e1dfdd", "stroke-width": 14 }), h("path", { d: "M10 50A40 40 0 0 1 66 13", stroke: HUES[0], "stroke-width": 14 }));
  if (t.includes("treemap")) return scaled("0 0 200 100", [[0, 0, 96, 100], [98, 0, 102, 58], [98, 60, 58, 40], [158, 60, 42, 40]].map(([x, y, a, b], i) => box(x, y, a, b, HUES[i])));
  if (t.includes("map")) return scaled("0 0 200 100", box(0, 0, 200, 100, "#e8f1f8"), h("path", { d: "M20 30q30-20 60 0t50 10 40-5v35q-30 20-70 8t-80-6z", fill: "#dfe8d8" }), [[60, 45, 7], [100, 55, 11], [140, 48, 5]].map(([cx, cy, r]) => h("circle", { cx, cy, r, fill: HUES[0], opacity: 0.7 })));
  if (t.includes("funnel")) return scaled("0 0 200 100", [90, 70, 48, 30].map((a, i) => box(100 - a, 4 + i * 25, a * 2, 19, HUES[0])));
  if (t.includes("scatter")) { const roll = dice(v.id); return h("svg", { class: "chart", width: w, height }, rule(20, 0, 20, height - 14), rule(20, height - 14, w, height - 14), Array.from({ length: 24 }, (_, i) => h("circle", { cx: 26 + roll() * (w - 36), cy: 6 + roll() * (height - 28), r: 4, fill: HUES[i % 3], opacity: 0.8 }))); }
  if (/line|area|column|bar|combo|ribbon/.test(t)) return plot(v, w, height, dates);
  return h("div", { class: "s-other" }, v.kind);
}

const ICONS = { back: "←", leftArrow: "←", rightArrow: "→", information: "ⓘ", help: "?", reset: "↺", bookmark: "⚑", filter: "▽" };
/** Shapes, text boxes, buttons and pictures around the visuals. `image` puts one of the report's images on an element; `act` is what a click does: [what it says, what it does]. */
function decoration(d, image, act) {
  const [x, y, w, height] = d.box, k = d.look;
  if (k.shape === "line") { // a divider, not a box
    const flat = w >= height, thick = Math.max((k.line_width ?? 1) * PX, 0.7);
    return h("div", { class: "deco", css: { left: `${x + (flat ? 0 : w / 2)}px`, top: `${y + (flat ? height / 2 : 0)}px`, width: `${flat ? w : thick}px`, height: `${flat ? thick : height}px`, padding: 0, "z-index": d.z, background: k.line || k.fill || SOFT } });
  }
  if (k.lines) return h("div", { class: "deco d-text", css: { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${height}px`, "z-index": d.z, background: k.back_colour } }, k.lines.map((l) =>
    h("p", { css: { "text-align": l.align } }, l.runs.map((r) => h("span", { css: { color: r.colour, "font-size": r.size || `${10 * PX}px`, "font-weight": r.bold && 700, "font-style": r.italic && "italic" } }, r.text)))));
  const el = h("div", { class: `deco ${d.type === "image" ? "d-image" : ""}`, css: {
    left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${height}px`, "z-index": d.z,
    background: k.fill || k.back_colour, color: k.colour, "font-size": k.size && `${(k.size * 4) / 3}px`,
    border: k.line && `${Math.max(k.line_width ?? 1, 0.5)}px solid ${k.line}`,
    "border-radius": /oval|ellipse/i.test(k.shape) ? "50%" : /pill/i.test(k.shape) ? "999px" : /round/i.test(k.shape) ? "10px" : null,
    "font-weight": k.bold && 600, "font-style": k.italic && "italic",
    "white-space": d.type !== "textbox" && height < (k.size || 10) * PX * 2.6 && "nowrap", // room for one line only
    "justify-content": { left: "flex-start", right: "flex-end" }[k.align] || (d.type === "textbox" ? "flex-start" : "center"),
  } }, h("span", {}, k.text ?? (d.text || ICONS[k.icon])));
  if (k.image) image(el, k.image);
  if (act) {
    const [says, does] = act;
    Object.entries({ role: "button", tabindex: 0, title: says, "aria-label": says }).forEach(([name, value]) => el.setAttribute(name, value));
    el.classList.add("d-link");
    el.onclick = does;
    el.onkeydown = (e) => e.key === "Enter" && does();
  }
  return el;
}
