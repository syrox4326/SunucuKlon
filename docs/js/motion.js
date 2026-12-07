// Motion, the way Apple specifies it (Designing Fluid Interfaces, WWDC18):
// springs described by damping ratio + response, always started from the on-screen
// (presentation) value, inheriting the gesture's velocity, interruptible at any frame.

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Critically damped by default (damping 1.0). Use damping ~0.8 only after a momentum gesture.
 * Returns a handle whose value/velocity are always the live state, so a new spring can take over.
 */
export function spring({ from, to, velocity = 0, damping = 1, response = 0.35, precision = 0.25, onUpdate, onComplete }) {
  const k = (2 * Math.PI / response) ** 2;          // stiffness (mass = 1)
  const c = (4 * Math.PI * damping) / response;      // damping coefficient
  const state = { value: from, velocity, target: to, running: true };
  if (reducedMotion()) {
    state.value = to; state.velocity = 0; state.running = false;
    onUpdate?.(to); onComplete?.();
    return { state, stop() {}, retarget() {} };
  }
  let last = performance.now();
  let raf = requestAnimationFrame(function tick(now) {
    let dt = Math.min(0.064, (now - last) / 1000);
    last = now;
    // fixed sub-steps keep stiff springs stable on slow frames
    const steps = Math.ceil(dt / 0.004);
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const a = -k * (state.value - state.target) - c * state.velocity;
      state.velocity += a * h;
      state.value += state.velocity * h;
    }
    onUpdate?.(state.value);
    if (Math.abs(state.velocity) < precision * 2 && Math.abs(state.value - state.target) < precision) {
      state.value = state.target; state.running = false;
      onUpdate?.(state.value); onComplete?.();
      return;
    }
    raf = requestAnimationFrame(tick);
  });
  return {
    state,
    stop() { cancelAnimationFrame(raf); state.running = false; },
    retarget(t) { state.target = t; },
  };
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
  let anim = null;
  let pos = { x: 0, w: 0 };
  const place = (btn, animate) => {
    const x = btn.offsetLeft, w = btn.offsetWidth;
    if (!animate || !pos.w) {
      pos = { x, w };
      thumb.style.width = `${w}px`;
      thumb.style.transform = `translateX(${x}px)`;
      return;
    }
    anim?.stop();
    const fromX = pos.x, fromW = pos.w;
    anim = spring({
      from: 0, to: 1, damping: 1, response: 0.32, precision: 0.001,
      onUpdate: (p) => {
        pos = { x: fromX + (x - fromX) * p, w: fromW + (w - fromW) * p };
        thumb.style.width = `${pos.w}px`;
        thumb.style.transform = `translateX(${pos.x}px)`;
      },
    });
  };
  const select = (btn, emit = true, animate = true) => {
    buttons.forEach((b) => { b.setAttribute('aria-checked', String(b === btn)); b.tabIndex = b === btn ? 0 : -1; });
    place(btn, animate);
    if (emit) onChange(btn.dataset);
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
  new ResizeObserver(() => place(buttons.find((b) => b.getAttribute('aria-checked') === 'true'), false)).observe(root);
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
  let y = 0, h = 0, anim = null, opener = null, open = false;

  const render = () => {
    sheet.style.transform = `translate(-50%, ${y}px)`;
    scrim.style.opacity = String(Math.max(0, Math.min(1, 1 - y / Math.max(1, h))));
  };
  const animateTo = (target, velocity = 0, damping = 1, done) => {
    anim?.stop();
    anim = spring({ from: y, to: target, velocity, damping, response: 0.34, onUpdate: (v) => { y = v; render(); }, onComplete: done });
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
    anim?.stop();                               // grab it mid-flight: no waiting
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
  const dpr = Math.min(2, window.devicePixelRatio || 1);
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
