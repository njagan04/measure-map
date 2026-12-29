"use strict";
// Draws what a visual looks like from its kind and its field names. Never its numbers: the app doesn't read them.
// Names come from files that aren't trusted, so text is only ever set as text: never build HTML from it.

const SVG = ["svg", "path", "rect", "circle"];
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
const UPS = [38, 52, 45, 66, 58, 74, 69, 88, 79, 95];
const chart = (...kids) => h("svg", { class: "chart", viewBox: "0 0 200 100", preserveAspectRatio: "none" }, h("path", { d: "M0 25H200M0 50H200M0 75H200", stroke: "#edebe9", "stroke-width": 1, "vector-effect": "non-scaling-stroke" }), kids);
const columns = (stack) => UPS.map((v, i) => [
  h("rect", { x: 5 + i * 20, y: 100 - v, width: 13, height: v, fill: HUES[0] }),
  stack && h("rect", { x: 5 + i * 20, y: 100 - v * 0.4, width: 13, height: v * 0.4, fill: HUES[1] }),
]);
const line = (n, dy) => h("path", { d: "M" + UPS.map((v, i) => `${5 + i * 21} ${100 - v * 0.85 + dy}`).join("L"), stroke: HUES[n], fill: "none", "stroke-width": 2.5, "vector-effect": "non-scaling-stroke" });
const slice = (a, b, hue, hole) => {
  const at = (t, r) => `${50 + r * Math.sin(t * 6.283)} ${50 - r * Math.cos(t * 6.283)}`, big = b - a > 0.5 ? 1 : 0;
  return h("path", { d: `M${at(a, 46)}A46 46 0 ${big} 1 ${at(b, 46)}L${at(b, hole)}A${hole} ${hole} 0 ${big} 0 ${at(a, hole)}Z`, fill: HUES[hue] });
};
const round = (hole) => h("svg", { class: "chart", viewBox: "0 0 100 100" }, slice(0, 0.42, 0, hole), slice(0.42, 0.7, 1, hole), slice(0.7, 0.88, 2, hole), slice(0.88, 0.999, 3, hole));

/** The body of a visual. `fields` is [{id, name, measure}], in the order Power BI shows them. */
function sketch(type, fields, pick, look = {}) {
  const t = type.toLowerCase();
  const series = fields.filter((f) => f.measure);
  const name = (f, cls) => (pick ? h("button", { class: cls, title: f.name, onclick: (e) => { e.stopPropagation(); pick(f.id); } }, f.name) : h("span", { class: cls, title: f.name }, f.name));
  if (t.includes("slicer")) return h("div", { class: `s-slicer ${look.mode === "Between" ? "wide" : ""}` },
    (pick || look.header !== false) && fields.map((f) => name(f, "s-name")),
    look.mode === "Between" ? h("div", { class: "s-between" }, h("i"), h("i"), h("hr")) :
    look.mode === "Basic" ? h("div", { class: "s-list" }, [60, 45, 70, 50, 65, 40].map((w) => h("div", {}, h("i"), h("i", { css: { width: `${w}%` } })))) :
    h("div", { class: "s-drop" }, "All"));
  if (t.includes("card") || t === "kpi") return h("div", { class: "s-card" }, (fields.length ? fields.slice(0, 4) : [{ name: "" }]).map((f) => h("div", {}, h("b", { css: { height: `${(look.size || 27) * 1.1}px`, background: look.colour } }), name(f, "s-name"))));
  if (t.includes("table") || t.includes("matrix")) {
    const rows = Array.from({ length: 24 }, (_, r) => h("tr", {}, fields.map((_, c) => h("td", {}, h("i", { css: { width: `${35 + ((r * 7 + c * 13) % 50)}%` } })))));
    return h("div", { class: "s-table" }, h("table", {}, h("tr", {}, fields.map((f) => h("th", {}, name(f, "")))), rows));
  }
  let body;
  if (t.includes("pie")) body = round(0);
  else if (t.includes("donut")) body = round(28);
  else if (t.includes("gauge")) body = h("svg", { class: "chart", viewBox: "0 0 100 55" }, h("path", { d: "M10 50A40 40 0 0 1 90 50", stroke: "#e1dfdd", "stroke-width": 14 }), h("path", { d: "M10 50A40 40 0 0 1 66 13", stroke: HUES[0], "stroke-width": 14 }));
  else if (t.includes("treemap")) body = h("svg", { class: "chart", viewBox: "0 0 200 100", preserveAspectRatio: "none" }, [[0, 0, 96, 100], [98, 0, 102, 58], [98, 60, 58, 40], [158, 60, 42, 40]].map(([x, y, width, height], i) => h("rect", { x, y, width, height, fill: HUES[i] })));
  else if (t.includes("map")) body = h("svg", { class: "chart", viewBox: "0 0 200 100" }, h("rect", { width: 200, height: 100, fill: "#e8f1f8" }), h("path", { d: "M20 30q30-20 60 0t50 10 40-5v35q-30 20-70 8t-80-6z", fill: "#dfe8d8" }), [[60, 45, 7], [100, 55, 11], [140, 48, 5]].map(([cx, cy, r]) => h("circle", { cx, cy, r, fill: HUES[0], opacity: 0.7 })));
  else if (t.includes("scatter")) body = chart(UPS.map((v, i) => h("circle", { cx: 12 + i * 19, cy: 100 - ((v * 7) % 90), r: 3 + (i % 4), fill: HUES[i % 3], opacity: 0.8 })));
  else if (t.includes("waterfall")) body = chart([[0, 40], [40, 22], [62, 18], [58, 22], [30, 28], [30, 34], [0, 64]].map(([from, tall], i) => h("rect", { x: 6 + i * 28, y: 100 - from - tall, width: 20, height: tall, fill: i === 0 || i === 6 ? HUES[0] : i === 3 || i === 4 ? "#d64550" : "#1aab40" })));
  else if (t.includes("funnel")) body = chart([90, 70, 48, 30].map((w, i) => h("rect", { x: 100 - w, y: 4 + i * 25, width: w * 2, height: 19, fill: HUES[0] })));
  else if (t.includes("bar") && !t.includes("column")) body = chart([92, 74, 61, 45, 30].map((w, i) => h("rect", { x: 0, y: 4 + i * 20, width: w * 2, height: 13, fill: HUES[0] })));
  else if (t.includes("area")) body = chart(h("path", { d: "M5 100L" + UPS.map((v, i) => `${5 + i * 21} ${100 - v * 0.85}`).join("L") + "L194 100Z", fill: HUES[0], opacity: 0.3 }), line(0, 0));
  else if (t.includes("combo")) body = chart(columns(t.includes("stacked")), line(2, -12));
  else if (t.includes("line")) body = chart(line(0, 0), series.length > 1 && line(1, 14), series.length > 2 && line(2, 24));
  else if (t.includes("column")) body = chart(columns(t.includes("stacked")));
  else body = h("div", { class: "s-other" }, type);
  return h("div", { class: "s-chart" }, (pick || series.length > 1) && h("div", { class: "s-legend" }, fields.slice(0, 8).map((f) => [f.measure && h("i", { css: { background: HUES[series.indexOf(f) % 6] } }), name(f, "s-name")])), body);
}

const ICONS = { back: "←", leftArrow: "←", rightArrow: "→", information: "ⓘ", help: "?", reset: "↺", bookmark: "⚑", filter: "▽" };
/** Shapes, text boxes, buttons and pictures around the visuals. `image` puts one of the report's images on an element. */
function decoration(d, image) {
  const [x, y, w, height] = d.box, k = d.look;
  const el = h("div", { class: `deco ${d.type === "image" ? "d-image" : ""}`, css: {
    left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${height}px`, "z-index": d.z,
    background: k.fill || k.back_colour, color: k.colour, "font-size": k.size && `${(k.size * 4) / 3}px`,
    border: k.line && `${Math.max(k.line_width ?? 1, 0.5)}px solid ${k.line}`,
    "border-radius": /oval|ellipse/i.test(k.shape) ? "50%" : /pill/i.test(k.shape) ? "999px" : /round/i.test(k.shape) ? "10px" : null,
    "justify-content": { left: "flex-start", right: "flex-end" }[k.align] || (d.type === "textbox" ? "flex-start" : "center"),
  } }, h("span", {}, k.text ?? (d.text || ICONS[k.icon])));
  if (k.image) image(el, k.image);
  return el;
}
