// Hand-built SVG charts: monotone curves (no overshoot past real values), uncertainty bands,
// and a scrubber that responds on pointer-down and follows the finger 1:1.

const NS = 'http://www.w3.org/2000/svg';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function el(name, attrs = {}, parent) {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}

/** Monotone cubic path (Fritsch–Carlson) through points, split at gaps. */
function monotonePath(pts) {
  const segs = [];
  let cur = [];
  for (const p of pts) { if (p) cur.push(p); else if (cur.length) { segs.push(cur); cur = []; } }
  if (cur.length) segs.push(cur);
  return segs.map((s) => {
    if (s.length === 1) return `M${s[0][0]},${s[0][1]}`;
    const n = s.length, dx = [], dy = [], m = [], t = [];
    for (let i = 0; i < n - 1; i++) { dx[i] = s[i + 1][0] - s[i][0]; dy[i] = s[i + 1][1] - s[i][1]; m[i] = dy[i] / dx[i]; }
    t[0] = m[0]; t[n - 1] = m[n - 2];
    for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
      const a = t[i] / m[i], b = t[i + 1] / m[i], h = a * a + b * b;
      if (h > 9) { const k = 3 / Math.sqrt(h); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
    }
    let d = `M${s[0][0].toFixed(1)},${s[0][1].toFixed(1)}`;
    for (let i = 0; i < n - 1; i++) {
      const h = dx[i] / 3;
      d += `C${(s[i][0] + h).toFixed(1)},${(s[i][1] + h * t[i]).toFixed(1)} ${(s[i + 1][0] - h).toFixed(1)},${(s[i + 1][1] - h * t[i + 1]).toFixed(1)} ${s[i + 1][0].toFixed(1)},${s[i + 1][1].toFixed(1)}`;
    }
    return d;
  }).join('');
}

function bandPath(xs, lo, hi, y) {
  const parts = [];
  let run = [];
  const flush = () => {
    if (run.length > 1) {
      const top = run.map((i) => [xs[i], y(hi[i])]);
      const bot = run.map((i) => [xs[i], y(lo[i])]).reverse();
      parts.push(`M${top.map((p) => p.map((v) => v.toFixed(1)).join(',')).join('L')}L${bot.map((p) => p.map((v) => v.toFixed(1)).join(',')).join('L')}Z`);
    }
    run = [];
  };
  for (let i = 0; i < xs.length; i++) { if (isNum(lo[i]) && isNum(hi[i])) run.push(i); else flush(); }
  flush();
  return parts.join('');
}

function niceStep(range, target) {
  const raw = range / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * pow;
}

/**
 * spec: {
 *   length, labels(i) → short x label or '', dayStarts: [i], nowIdx,
 *   lines: [{ values, cls, color }], bands: [{ lo, hi, cls }], bars: [{ values, cls, max }],
 *   right: { values (0–1), cls } (secondary 0–100 % axis), yUnit, yMinFloor, yMaxCeil, zeroLine,
 *   tooltip(i) → html, empty: text
 * }
 */
export function renderChart(container, spec) {
  container.replaceChildren();
  container._cleanup?.();
  const W = Math.max(280, container.clientWidth);
  const H = container.clientHeight || 240;
  const pad = { l: 34, r: spec.right ? 34 : 10, t: 12, b: 26 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const n = spec.length;
  if (!n) { container.innerHTML = `<div class="chart-empty">${spec.empty || 'Veri yok'}</div>`; return; }

  // y domain
  let lo = Infinity, hi = -Infinity;
  const take = (arr) => arr?.forEach((v) => { if (isNum(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
  spec.lines?.forEach((l) => take(l.values));
  spec.bands?.forEach((b) => { take(b.lo); take(b.hi); });
  spec.bars?.forEach((b) => take(b.values));
  if (!isFinite(lo)) { container.innerHTML = `<div class="chart-empty">${spec.empty || 'Veri yok'}</div>`; return; }
  if (isNum(spec.yMinFloor)) lo = Math.min(lo, spec.yMinFloor);
  if (isNum(spec.yMaxCeil)) hi = Math.max(hi, spec.yMaxCeil);
  if (hi - lo < 1) { hi += 0.5; lo -= 0.5; }
  const step = niceStep(hi - lo, 4);
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  if (spec.bars && !spec.lines?.length) lo = 0;

  const x = (i) => pad.l + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v) => pad.t + ih - ((v - lo) / (hi - lo)) * ih;
  const yr = (p) => pad.t + ih - p * ih;
  const xs = Array.from({ length: n }, (_, i) => x(i));

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': spec.ariaLabel || 'Grafik' });
  const g = el('g', {}, svg);

  for (let v = lo; v <= hi + 1e-9; v += step) {
    el('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: 'grid-line' }, g);
    el('text', { x: pad.l - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'axis-text' }, g).textContent = `${Math.round(v * 10) / 10}${spec.yUnit || ''}`;
  }
  if (spec.right) {
    for (const p of [0, 0.5, 1]) el('text', { x: W - pad.r + 6, y: yr(p) + 4, class: 'axis-text' }, g).textContent = `%${p * 100}`;
  }
  if (spec.zeroLine && lo < 0 && hi > 0) el('line', { x1: pad.l, x2: W - pad.r, y1: y(0), y2: y(0), class: 'zero-line' }, g);

  for (const d of spec.dayStarts || []) {
    if (d <= 0 || d >= n) continue;
    el('line', { x1: x(d), x2: x(d), y1: pad.t, y2: pad.t + ih, class: 'day-line' }, g);
  }
  // x labels: at day starts (or every few hours for short spans)
  const labelIdx = [];
  for (let i = 0; i < n; i++) if (spec.labels(i)) labelIdx.push(i);
  let lastX = -Infinity;
  for (const i of labelIdx) {
    if (x(i) - lastX < 44) continue;
    lastX = x(i);
    el('text', { x: x(i), y: H - 6, 'text-anchor': i === 0 ? 'start' : 'middle', class: 'axis-text' }, g).textContent = spec.labels(i);
  }

  for (const b of spec.bands || []) el('path', { d: bandPath(xs, b.lo, b.hi, y), class: b.cls }, g);

  for (const b of spec.bars || []) {
    const bw = Math.max(1.5, (iw / n) * 0.62);
    b.values.forEach((v, i) => {
      if (!isNum(v) || v <= 0) return;
      const top = y(v), h = Math.max(1, y(lo < 0 ? 0 : lo) - top);
      el('rect', { x: x(i) - bw / 2, y: top, width: bw, height: h, rx: Math.min(2, bw / 2), class: b.cls }, g);
    });
  }
  for (const l of spec.lines || []) {
    const pts = l.values.map((v, i) => (isNum(v) ? [x(i), y(v)] : null));
    el('path', { d: monotonePath(pts), class: l.cls, stroke: l.color, 'data-key': l.key }, g);
  }
  if (spec.right) {
    const pts = spec.right.values.map((v, i) => (isNum(v) ? [x(i), yr(v)] : null));
    el('path', { d: monotonePath(pts), class: spec.right.cls }, g);
  }
  if (isNum(spec.nowIdx) && spec.nowIdx >= 0 && spec.nowIdx < n) el('line', { x1: x(spec.nowIdx), x2: x(spec.nowIdx), y1: pad.t, y2: pad.t + ih, class: 'now-line' }, g);

  // --- scrubber
  const cursor = el('line', { y1: pad.t, y2: pad.t + ih, class: 'chart__cursor', visibility: 'hidden' }, svg);
  const dot = el('circle', { r: 4.5, class: 'chart__dot', visibility: 'hidden' }, svg);
  container.appendChild(svg);
  const tip = document.createElement('div');
  tip.className = 'chart__tip';
  tip.hidden = true;
  container.appendChild(tip);
  container.tabIndex = 0;
  container.setAttribute('aria-roledescription', 'kaydırılabilir grafik');

  let current = -1;
  const mainLine = spec.lines?.find((l) => l.main) || spec.lines?.[0];
  const show = (i) => {
    i = Math.max(0, Math.min(n - 1, i));
    current = i;
    const cx = x(i);
    cursor.setAttribute('x1', cx); cursor.setAttribute('x2', cx); cursor.setAttribute('visibility', 'visible');
    const v = mainLine?.values[i];
    if (isNum(v)) { dot.setAttribute('cx', cx); dot.setAttribute('cy', y(v)); dot.setAttribute('visibility', 'visible'); }
    else dot.setAttribute('visibility', 'hidden');
    tip.innerHTML = spec.tooltip ? spec.tooltip(i) : '';
    tip.hidden = false;
    const tw = tip.offsetWidth;
    const left = Math.max(tw / 2, Math.min(W - tw / 2, cx));
    tip.style.left = `${left}px`;
    tip.style.top = `${-Math.max(8, tip.offsetHeight - 4)}px`;
  };
  const hide = () => { cursor.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true; current = -1; };
  const idxFromEvent = (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    return Math.round(((px - pad.l) / iw) * (n - 1));
  };

  let dragging = false;
  const down = (e) => { dragging = true; if (e.pointerType !== 'mouse') svg.setPointerCapture(e.pointerId); show(idxFromEvent(e)); };
  const move = (e) => { if (dragging || e.pointerType === 'mouse') show(idxFromEvent(e)); };
  const up = (e) => { dragging = false; if (e.pointerType !== 'mouse') hide(); };
  svg.addEventListener('pointerdown', down);
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerup', up);
  svg.addEventListener('pointercancel', () => { dragging = false; hide(); });
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
  const key = (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); show(current < 0 ? (spec.nowIdx ?? 0) : current + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); show(current < 0 ? (spec.nowIdx ?? 0) : current - 1); }
    else if (e.key === 'Escape') hide();
  };
  container.addEventListener('keydown', key);
  container.addEventListener('blur', hide);
  container._cleanup = () => { container.removeEventListener('keydown', key); container.removeEventListener('blur', hide); };
}
