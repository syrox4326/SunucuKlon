// Motion, the way Apple specifies it (Designing Fluid Interfaces, WWDC18):
// springs described by damping ratio + response, always started from the on-screen
// (presentation) value, inheriting the gesture's velocity, interruptible at any frame.

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Solve a spring once (damping ratio + response, Apple's parameters) and return it as
 * keyframes. Played through the Web Animations API, a transform keyframe animation runs on
 * the compositor thread: it holds the display's full refresh rate (120 Hz on ProMotion)
 * even while JavaScript is busy rendering the next view.
 */
export function solveSpring({ from, to, velocity = 0, damping = 1, response = 0.35 }) {
  const k = (2 * Math.PI / response) ** 2;          // stiffness (mass = 1)
  const c = (4 * Math.PI * damping) / response;      // damping coefficient
  const dist = Math.abs(to - from) || 1;
  const eps = Math.max(0.05, dist * 0.0015);
  const h = 1 / 480;
  let x = from, v = velocity, t = 0;
  const samples = [[0, x, v]];
  while (t < 3) {
    const a = -k * (x - to) - c * v;
    v += a * h; x += v * h; t += h;
    samples.push([t, x, v]);
    if (Math.abs(x - to) < eps && Math.abs(v) < eps * 8) break;
  }
  samples[samples.length - 1][1] = to;
  // ~1 keyframe per 120 Hz frame keeps the curve exact without bloating the animation
  const step = Math.max(1, Math.round(samples.length / Math.min(180, Math.ceil(t * 120))));
  const frames = samples.filter((_, i) => i % step === 0 || i === samples.length - 1);
  return { duration: t * 1000, frames };
}

/**
 * Animate one transform channel with a spring. Interruptible: a later call on the same
 * element starts from the live on-screen value and inherits the live velocity.
 * template(v) builds the transform string, e.g. v => `translateX(${v}px)`.
 */
const live = new WeakMap();
export function springTo(el, to, { template, read, damping = 1, response = 0.35, velocity, onFinish } = {}) {
  const prev = live.get(el);
  let from = read ? read(el) : to, v0 = velocity ?? 0;
  if (prev && prev.anim.playState === 'running') {
    const tNow = (prev.anim.currentTime || 0) / 1000;
    const f = prev.spring.frames;
    let i = f.findIndex((s) => s[0] >= tNow);
    if (i < 0) i = f.length - 1;
    from = f[i][1];
    if (velocity === undefined) v0 = f[i][2];
    prev.anim.cancel();
  }
  if (reducedMotion() || Math.abs(to - from) < 0.01) {
    el.style.transform = template(to);
    live.delete(el);
    onFinish?.();
    return null;
  }
  const spring = solveSpring({ from, to, velocity: v0, damping, response });
  const anim = el.animate(
    spring.frames.map(([t, x]) => ({ offset: t / (spring.duration / 1000), transform: template(x) })),
    { duration: spring.duration, easing: 'linear', fill: 'forwards' },
  );
  el.style.transform = template(to);       // the model value; the animation shows the presentation value
  live.set(el, { anim, spring });
  anim.onfinish = () => { if (live.get(el)?.anim === anim) { anim.cancel(); live.delete(el); } onFinish?.(); };
  return anim;
}

/** Stop a running spring and leave the element exactly where it is on screen. */
export function freeze(el, template) {
  const prev = live.get(el);
  if (!prev) return null;
  const tNow = (prev.anim.currentTime || 0) / 1000;
  const f = prev.spring.frames;
  let i = f.findIndex((s) => s[0] >= tNow);
  if (i < 0) i = f.length - 1;
  prev.anim.cancel();
  live.delete(el);
  el.style.transform = template(f[i][1]);
  return f[i][1];
}

/** Apple's momentum projection (exponential deceleration), velocity in px/s. */
export const project = (v, rate = 0.998) => ((v / 1000) * rate) / (1 - rate);

/** Progressive resistance past a boundary. */
export const rubberband = (over, dim, c = 0.55) => (over * dim * c) / (dim + c * Math.abs(over));

/* ---------------------------------------------------------------------------
   Segmented control: thumb springs from where it is now to the chosen segment.
   --------------------------------------------------------------------------- */
export function segmented(root, onChange) {
  const buttons = [...root.querySelectorAll('button[role="radio"]')];
  const thumb = root.querySelector('.segmented__thumb');
  const tx = (x) => `translate3d(${x}px,0,0)`;
  let placed = false;
  const place = (btn, animate) => {
    thumb.style.width = `${btn.offsetWidth}px`;   // segments are equal width: set once, never animated
    if (!animate || !placed) { thumb.style.transform = tx(btn.offsetLeft); placed = true; return; }
    springTo(thumb, btn.offsetLeft, { template: tx, read: (el) => new DOMMatrix(getComputedStyle(el).transform).m41, damping: 1, response: 0.32 });
  };
  const select = (btn, emit = true, animate = true) => {
    if (btn.getAttribute('aria-checked') === 'true' && placed && emit) return;
    buttons.forEach((b) => { b.setAttribute('aria-checked', String(b === btn)); b.tabIndex = b === btn ? 0 : -1; });
    place(btn, animate);
    // Heavy re-rendering waits until the spring is already running on the compositor.
    if (emit) requestAnimationFrame(() => setTimeout(() => onChange(btn.dataset), 0));
  };
  buttons.forEach((b, i) => {
    // respond on press, not on release
    b.addEventListener('pointerdown', (e) => { if (e.button === 0) select(b); });
    b.addEventListener('click', (e) => { if (e.detail === 0) select(b); }); // keyboard activation
    b.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      const next = buttons[(i + d + buttons.length) % buttons.length];
      next.focus(); select(next);
    });
  });
  const initial = buttons.find((b) => b.getAttribute('aria-checked') === 'true') || buttons[0];
  requestAnimationFrame(() => select(initial, false, false));
  new ResizeObserver(() => { const cur = buttons.find((b) => b.getAttribute('aria-checked') === 'true'); freeze(thumb, tx); place(cur, false); }).observe(root);
  return { value: () => buttons.find((b) => b.getAttribute('aria-checked') === 'true')?.dataset };
}

/* ---------------------------------------------------------------------------
   Bottom sheet: enters from and exits to the bottom edge (same path), 1:1 drag
   with grab offset, rubber-band above the top, momentum-projected dismissal.
   --------------------------------------------------------------------------- */
export function createSheet() {
  const layer = document.getElementById('sheet-layer');
  const sheet = document.getElementById('sheet');
  const scrim = document.getElementById('sheet-scrim');
  const titleEl = document.getElementById('sheet-title');
  const body = document.getElementById('sheet-body');
  const handles = [document.getElementById('sheet-grabber'), sheet.querySelector('.sheet__head')];
  let y = 0, h = 0, opener = null, open = false;
  let run = null; // { sAnim, cAnim, spring, done }
  const tf = (v) => `translate3d(-50%, ${v}px, 0)`;
  const op = (v) => String(Math.max(0, Math.min(1, 1 - v / Math.max(1, h))));

  const render = () => { sheet.style.transform = tf(y); scrim.style.opacity = op(y); };
  // Live position and velocity of a running spring (presentation value), for interruption.
  const sample = () => {
    if (!run) return { x: y, v: 0 };
    const t = (run.sAnim.currentTime || 0) / 1000;
    const f = run.spring.frames;
    let i = f.findIndex((q) => q[0] >= t);
    if (i < 0) i = f.length - 1;
    return { x: f[i][1], v: f[i][2] };
  };
  const stop = () => {
    if (!run) return;
    const { x } = sample();
    run.sAnim.cancel(); run.cAnim.cancel(); run = null;
    y = x; render();
  };
  const animateTo = (target, velocity, damping = 1, done) => {
    const live = sample();
    const v0 = velocity ?? live.v;
    if (run) { run.sAnim.cancel(); run.cAnim.cancel(); run = null; }
    y = live.x;
    if (reducedMotion()) { y = target; render(); done?.(); return; }
    const spring = solveSpring({ from: y, to: target, velocity: v0, damping, response: 0.34 });
    const T = spring.duration / 1000;
    const opts = { duration: spring.duration, easing: 'linear', fill: 'forwards' };
    const sAnim = sheet.animate(spring.frames.map(([t, x]) => ({ offset: t / T, transform: tf(x) })), opts);
    const cAnim = scrim.animate(spring.frames.map(([t, x]) => ({ offset: t / T, opacity: op(x) })), opts);
    const mine = { sAnim, cAnim, spring };
    run = mine;
    y = target; render();
    sAnim.onfinish = () => { if (run === mine) { sAnim.cancel(); cAnim.cancel(); run = null; } done?.(); };
  };

  function show(title, html, from) {
    opener = from || document.activeElement;
    titleEl.textContent = title;
    body.innerHTML = html;
    body.scrollTop = 0;
    layer.hidden = false;
    h = sheet.offsetHeight;
    if (!open) { y = h; render(); }
    open = true;
    document.documentElement.style.overflow = 'hidden';
    animateTo(0, 0, 1);
    sheet.focus({ preventScroll: true });
  }
  function close(velocity = 0) {
    if (!open) return;
    open = false;
    h = sheet.offsetHeight;
    animateTo(h + 24, velocity, 1, () => {
      layer.hidden = true;
      document.documentElement.style.overflow = '';
      opener?.focus?.({ preventScroll: true });
    });
  }

  // drag
  let dragging = false, startY = 0, startSheetY = 0, history = [];
  const onDown = (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    stop();                                     // grab it mid-flight: no waiting
    dragging = true;
    startY = e.clientY; startSheetY = y;        // respect where it was grabbed
    history = [{ t: e.timeStamp, y: e.clientY }];
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e) => {
    if (!dragging) return;
    const raw = startSheetY + (e.clientY - startY);
    y = raw < 0 ? rubberband(raw, h) : raw;
    render();
    history.push({ t: e.timeStamp, y: e.clientY });
    if (history.length > 6) history.shift();
  };
  const onUp = (e) => {
    if (!dragging) return;
    dragging = false;
    const a = history[0], b = history[history.length - 1];
    const dt = (b.t - a.t) / 1000;
    const v = dt > 0 ? (b.y - a.y) / dt : 0;     // px/s
    const projected = y + project(v);
    if (projected > h * 0.45) close(v);
    else animateTo(0, v, Math.abs(v) > 300 ? 0.8 : 1); // bounce only when a flick carried momentum
    void e;
  };
  for (const hd of handles) {
    hd.addEventListener('pointerdown', onDown);
    hd.addEventListener('pointermove', onMove);
    hd.addEventListener('pointerup', onUp);
    hd.addEventListener('pointercancel', onUp);
  }

  scrim.addEventListener('click', () => close());
  document.getElementById('sheet-close').addEventListener('click', () => close());
  layer.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'Tab') { // focus trap
      const f = [...sheet.querySelectorAll('button, a[href], [tabindex]:not([tabindex="-1"])')].filter((n) => n.offsetParent);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === sheet)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  return { show, close };
}

/* ---------------------------------------------------------------------------
   Falling snow behind the hero, only while it is actually snowing there.
   Off under reduced motion, paused when hidden or scrolled away.
   --------------------------------------------------------------------------- */
export function createFlakes(canvas, heroEl) {
  const ctx = canvas.getContext('2d');
  let flakes = [], raf = 0, on = false, visible = true, intensity = 0;
  const dpr = Math.min(1.5, window.devicePixelRatio || 1);
  const resize = () => {
    canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr;
  };
  resize();
  addEventListener('resize', resize);
  const seed = () => {
    const count = Math.round(40 + intensity * 110);
    flakes = Array.from({ length: count }, () => ({
      x: Math.random() * canvas.width, y: Math.random() * canvas.height,
      r: (0.8 + Math.random() * 2.2) * dpr, s: (18 + Math.random() * 42) * dpr,
      drift: Math.random() * Math.PI * 2, a: 0.35 + Math.random() * 0.5,
    }));
  };
  let last = 0;
  const frame = (t) => {
    const dt = Math.min(0.05, (t - (last || t)) / 1000); last = t;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const f of flakes) {
      f.y += f.s * dt; f.drift += dt * 0.8; f.x += Math.sin(f.drift) * 10 * dpr * dt;
      if (f.y > canvas.height + 4) { f.y = -4; f.x = Math.random() * canvas.width; }
      ctx.globalAlpha = f.a;
      ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
    }
    raf = requestAnimationFrame(frame);
  };
  const sync = () => {
    cancelAnimationFrame(raf);
    const run = on && visible && !document.hidden && !reducedMotion();
    canvas.classList.toggle('is-on', run);
    if (run) { last = 0; raf = requestAnimationFrame(frame); }
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  };
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; sync(); }).observe(heroEl);
  document.addEventListener('visibilitychange', sync);
  return {
    set(snowing, level = 0.5) { const changed = snowing !== on || Math.abs(level - intensity) > 0.2; on = snowing; intensity = level; if (changed && on) seed(); sync(); },
  };
}
