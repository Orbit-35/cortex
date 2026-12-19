// Dates and the line chart with its crosshair, shared by Lifting's screens.
import { lineChart, chartDots } from "/core/chart.js";
import { fmtNum } from "/lifting/units.js";

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const noonOf = (key) => { const [y, m, d] = key.split("-").map(Number); return new Date(y, m - 1, d, 12).toISOString(); };
export function fmtDate(iso, opts = { weekday: "short", month: "short", day: "numeric" }) {
  const d = new Date(iso);
  if (d.getFullYear() !== new Date().getFullYear()) opts = { ...opts, year: "numeric" };
  return d.toLocaleDateString([], opts);
}
export const fmtDayKey = (key) => fmtDate(noonOf(key), { month: "short", day: "numeric" });

// Hand-drawn SVG line chart (DESIGN D19): one point per session, x = real time.
// points: [{ day: "YYYY-MM-DD", v: number in display unit, sub: extra tooltip text }]
// label: what the chart is, for screen readers. one: shown under a single point.
export function drawChart(el, points, vUnit, { label = "Per-session chart", one = "Log another session to see a trend.", empty = "No data for this chart yet." } = {}) {
  if (!points.length) {
    el.innerHTML = `<p class="empty">${esc(empty)}</p>`;
    return;
  }
  const r1 = (n) => (n >= 1000 ? Math.round(n).toLocaleString() : fmtNum(Math.round(n * 10) / 10));
  const c = lineChart(points.map((d) => ({ t: new Date(noonOf(d.day)).getTime(), v: d.v })), {
    W: el.clientWidth || 340, fmtY: r1, xLabel: (i) => esc(fmtDayKey(points[i].day)),
  });
  const { W, H, pad, xs, ys } = c;
  el.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">
      ${c.markup}
      <line class="cross" y1="${pad.t}" y2="${H - pad.b}" stroke="var(--muted)" stroke-width="1" stroke-dasharray="3 3" visibility="hidden"/>
      ${points.length <= 31 ? chartDots(c) : "" /* a year of days would be a solid band */}
      <circle class="focus" r="6" fill="var(--accent)" stroke="var(--text)" stroke-width="2" visibility="hidden"/>
    </svg>
    <div class="tip" hidden></div>${points.length === 1 ? `<p class="muted small">${esc(one)}</p>` : ""}`;
  const svg = el.querySelector("svg"), cross = el.querySelector(".cross"), focus = el.querySelector(".focus"), tip = el.querySelector(".tip");
  const show = (clientX) => {
    const r = svg.getBoundingClientRect();
    const px = (clientX - r.left) * (W / r.width);
    let i = 0;
    for (let k = 1; k < xs.length; k++) if (Math.abs(xs[k] - px) < Math.abs(xs[i] - px)) i = k;
    const cx = xs[i], cy = ys[i];
    cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
    focus.setAttribute("cx", cx); focus.setAttribute("cy", cy); focus.setAttribute("visibility", "visible");
    const d = points[i];
    tip.innerHTML = `<b>${r1(d.v)} ${esc(vUnit)}</b> <span>· ${esc(d.sub)}${d.sub ? " · " : ""}${esc(fmtDayKey(d.day))}</span>`;
    tip.hidden = false;
    const left = cx * (r.width / W);
    tip.style.left = `${Math.min(Math.max(left, tip.offsetWidth / 2), r.width - tip.offsetWidth / 2)}px`;
  };
  const hide = () => { cross.setAttribute("visibility", "hidden"); focus.setAttribute("visibility", "hidden"); tip.hidden = true; };
  svg.addEventListener("pointerdown", (e) => show(e.clientX));
  svg.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse" || e.buttons) show(e.clientX); });
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hide(); });
}
