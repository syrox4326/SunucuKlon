import { MODELS, ENSEMBLES, searchPlaces, reverseGeocode, fetchBase, fetchModel, fetchEnsemble } from './api.js';
import { fetchMGM, HADISE, isSnowHadise } from './mgm.js';
import {
  runSnowModel, analyseEnsembles, summariseEnsembleWindow, ensembleHourly, consensus, condition,
  isNum, clamp, sum, max,
} from './analysis.js';
import { renderChart } from './charts.js';
import { segmented, createSheet, createFlakes } from './motion.js';
import { fmt, esc, localNowIso, tempColor } from './format.js';
import { METHOD_HTML } from './method.js';

const REFRESH_MS = 15 * 60 * 1000;
const STORE_CITIES = 'kh.cities.v1';
const STORE_LAST = 'kh.last.v1';
const DEFAULT_LOC = { name: 'Ankara', admin1: 'Ankara', country: 'Türkiye', countryCode: 'TR', lat: 39.9208, lon: 32.8541 };
const MODEL_COLORS = { ecmwf: '#9fd3ff', gfs: '#ffd60a', icon: '#9ee493', ukmo: '#ff9f0a', gem: '#ff8a80', aifs: '#64d2ff', mf: '#f4f7fb', jma: '#e8c38f' };

const $ = (id) => document.getElementById(id);
const icon = (name, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><use href="#w-${name}"/></svg>`;
const ui = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${name}"/></svg>`;

const state = {
  loc: null,
  base: null,
  models: [],          // { meta, id, series, status: 'ok'|'error'|'wait', error, ms }
  ensembles: [],       // { meta, time, members }
  ensStatus: {},       // key → { status, error, members }
  mgm: null, mgmStatus: { status: 'wait' },
  axis: [], nowIdx: 0, nowIso: '',
  windowHours: 72, chartKind: 'temp', modelsKind: 'temp',
  lastUpdate: 0, nextUpdate: 0, loading: false,
  ctrl: null,
  d: null,             // derived
};

const sheet = createSheet();
const flakes = createFlakes($('flakes'), $('hero'));

/* ======================================================================
   Loading
   ====================================================================== */

function seriesFrom(hourly, axisIndex, axisLen) {
  const map = {
    temp: 'temperature_2m', rh: 'relative_humidity_2m', dew: 'dew_point_2m', apparent: 'apparent_temperature',
    precip: 'precipitation', snowfall: 'snowfall', snowDepth: 'snow_depth', code: 'weather_code', cloud: 'cloud_cover',
    pressure: 'pressure_msl', wind: 'wind_speed_10m', windDir: 'wind_direction_10m', gust: 'wind_gusts_10m',
    freezing: 'freezing_level_height', soilT: 'soil_temperature_0cm', visibility: 'visibility',
  };
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    const arr = new Array(axisLen).fill(null);
    const src = hourly[v];
    if (Array.isArray(src)) {
      hourly.time.forEach((t, j) => {
        const i = axisIndex.get(t);
        if (i !== undefined && isNum(src[j])) arr[i] = k === 'snowDepth' ? src[j] * 100 : src[j];
      });
    }
    out[k] = arr;
  }
  out.hour = new Array(axisLen).fill(12);
  return out;
}

async function loadAll(loc, { silent = false } = {}) {
  state.ctrl?.abort();
  const ctrl = new AbortController();
  state.ctrl = ctrl;
  state.loading = true;
  $('btn-refresh').classList.add('is-spinning');
  setStatus('Güncelleniyor…', 'wait');

  const locChanged = !state.loc || state.loc.lat !== loc.lat || state.loc.lon !== loc.lon;
  state.loc = loc;
  if (locChanged) {
    state.models = MODELS.map((meta) => ({ meta, status: 'wait' }));
    state.ensembles = [];
    state.ensStatus = Object.fromEntries(ENSEMBLES.map((e) => [e.key, { status: 'wait' }]));
    state.mgm = null; state.mgmStatus = { status: 'wait' };
    if (!silent) showSkeletons();
  }
  renderPlaceHeader();
  renderSources();

  let base;
  try {
    base = await fetchBase(loc, ctrl.signal);
  } catch (e) {
    if (ctrl.signal.aborted) return;
    state.loading = false;
    $('btn-refresh').classList.remove('is-spinning');
    setStatus('Veriler alınamadı', 'bad');
    toast('Hava verileri alınamadı. Bağlantınızı kontrol edip tekrar deneyin.', () => loadAll(loc));
    return;
  }
  if (ctrl.signal.aborted) return;
  state.base = base;
  state.loc.elevation = base.elevation;
  state.axis = base.hourly.time;
  const axisIndex = new Map(state.axis.map((t, i) => [t, i]));
  state.nowIso = localNowIso(base.utc_offset_seconds);
  const hourIso = `${state.nowIso.slice(0, 13)}:00`;
  state.nowIdx = Math.max(0, state.axis.indexOf(hourIso));

  let pending = 0;
  const schedule = () => { if (!ctrl.signal.aborted) requestRender(); };
  requestRender();

  const tasks = [];
  MODELS.forEach((meta, k) => {
    pending++;
    const t0 = performance.now();
    tasks.push(fetchModel(loc, meta, ctrl.signal).then(({ id, data }) => {
      const series = seriesFrom(data.hourly, axisIndex, state.axis.length);
      series.hour = state.axis.map((t) => Number(t.slice(11, 13)));
      state.models[k] = { meta, id, series, status: 'ok', ms: performance.now() - t0 };
    }).catch((e) => {
      if (ctrl.signal.aborted) return;
      state.models[k] = { meta, status: 'error', error: e.message };
    }).finally(() => { pending--; schedule(); }));
  });

  const ens = [];
  ENSEMBLES.forEach((meta) => {
    tasks.push(fetchEnsemble(loc, meta, ctrl.signal).then((r) => {
      ens.push({ meta, ...r });
      state.ensStatus[meta.key] = { status: 'ok', members: r.members.length };
    }).catch((e) => {
      if (ctrl.signal.aborted) return;
      state.ensStatus[meta.key] = { status: 'error', error: e.message };
    }).finally(() => { state.ensembles = ENSEMBLES.map((m) => ens.find((x) => x.meta.key === m.key)).filter(Boolean); schedule(); }));
  });

  tasks.push(fetchMGM({ ...loc }).then((m) => {
    state.mgm = m;
    state.mgmStatus = m ? { status: 'ok', via: m.via } : { status: 'na' };
  }).catch((e) => { state.mgmStatus = { status: 'error', error: e.message }; }).finally(schedule));

  await Promise.allSettled(tasks);
  if (ctrl.signal.aborted) return;
  void pending;
  state.loading = false;
  state.lastUpdate = Date.now();
  state.nextUpdate = state.lastUpdate + REFRESH_MS;
  $('btn-refresh').classList.remove('is-spinning');
  requestRender();
  updateStatusLine();
}

let renderQueued = false;
const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 60));
function warmSnowCache() {
  const d = state.d;
  if (!d) return;
  for (const h of [24, 72, 168]) idle(() => { if (state.d === d) { d.snowCache ||= {}; d.snowCache[h] ||= computeSnowWindow(h); } });
}
function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; derive(); renderAll(); warmSnowCache(); });
}

/* ======================================================================
   Derivation: everything the views need, computed once per data change
   ====================================================================== */

function derive() {
  const b = state.base;
  if (!b) return;
  const n = state.axis.length;
  const ok = state.models.filter((m) => m.status === 'ok');
  const elevation = b.elevation;
  const s = state.nowIdx;

  const C = {};
  for (const v of ['temp', 'rh', 'dew', 'apparent', 'precip', 'snowfall', 'cloud', 'pressure', 'wind', 'gust', 'freezing', 'soilT', 'visibility']) {
    C[v] = consensus(ok, v, n);
  }

  // Existing snowpack: an official MGM observation beats model analyses.
  const depthsNow = ok.map((m) => m.series.snowDepth[s]).filter(isNum).sort((a, c) => a - c);
  let initialDepth = depthsNow.length ? depthsNow[Math.floor(depthsNow.length / 2)] : 0;
  let initialSource = depthsNow.length ? 'model analizi' : 'veri yok';
  if (state.mgm?.observation && isNum(state.mgm.observation.snowDepth)) {
    initialDepth = state.mgm.observation.snowDepth;
    initialSource = 'MGM gözlemi';
  }

  const hour = state.axis.map((t) => Number(t.slice(11, 13)));
  const perModel = ok.map((m) => ({ meta: m.meta, run: runSnowModel(m.series, { elevation, initialDepth, start: s }) }));
  const consSeries = {
    temp: C.temp.mean, rh: C.rh.mean, precip: C.precip.mean, snowfall: C.snowfall.mean,
    freezing: C.freezing.mean, soilT: C.soilT.mean, cloud: C.cloud.mean, hour,
  };
  const consRun = runSnowModel(consSeries, { elevation, initialDepth, start: s });

  const ens = state.ensembles.length
    ? analyseEnsembles(state.ensembles, { axis: state.axis, startIdx: s, elevation, initialDepth })
    : null;
  const eh = ensembleHourly(ens, n);

  // Hourly conditions
  const cond = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    cond[i] = condition({
      precip: C.precip.mean[i], snowFrac: consRun.frac[i], cloud: C.cloud.mean[i],
      code: b.hourly.weather_code?.[i], isDay: b.hourly.is_day?.[i] === 1, visibility: C.visibility.mean[i] ?? b.hourly.visibility?.[i],
    });
  }

  // Days (location-local)
  const days = [];
  const dayStarts = [];
  for (let i = 0; i < n; i++) {
    if (i === 0 || state.axis[i].slice(0, 10) !== state.axis[i - 1].slice(0, 10)) dayStarts.push(i);
  }
  dayStarts.forEach((ds, k) => {
    const de = dayStarts[k + 1] ?? n;
    const from = Math.max(ds, k === 0 ? 0 : ds);
    const temps = C.temp.mean.slice(from, de).filter(isNum);
    if (!temps.length) return;
    const lo = Math.min(...temps), hi = Math.max(...temps);
    const precip = sum(C.precip.mean, from, de);
    const snow = sum(consRun.newSnow, Math.max(from, s), de);
    const ensDay = summariseEnsembleWindow(ens, Math.max(from, s), de, initialDepth);
    const modelsWet = perModel.length ? ok.filter((m) => sum(m.series.precip, Math.max(from, s), de) >= 0.5).length / ok.length : null;
    const modelsSnow = perModel.length ? perModel.filter((m) => sum(m.run.newSnow, Math.max(from, s), de) >= 0.5).length / perModel.length : null;
    // dominant daytime condition: prefer the most significant weather of the day
    let best = null, bestScore = -1;
    for (let i = from; i < de; i++) {
      const c = cond[i];
      if (!c) continue;
      const h = hour[i];
      const score = ({ thunder: 9, 'heavy-snow': 8, snow: 7, sleet: 6, 'heavy-rain': 5, rain: 4, drizzle: 3, fog: 2, cloudy: 1 }[c.icon] ?? 0) + (h >= 8 && h <= 18 ? 0.5 : 0);
      if (score > bestScore) { bestScore = score; best = c; }
    }
    const wetHours = cond.slice(from, de).filter((c) => c && /rain|snow|sleet|drizzle|thunder/.test(c.icon)).length;
    if (wetHours < 2 && best && /rain|snow|sleet|drizzle/.test(best.icon)) {
      const midday = Math.min(de - 1, from + 13);
      best = condition({ precip: 0, snowFrac: 0, cloud: C.cloud.mean[midday], isDay: true });
    }
    days.push({
      date: state.axis[ds], ds, de, lo, hi, precip, snow,
      pPrecip: ensDay ? ensDay.pPrecip : modelsWet,
      pSnow: ensDay ? ensDay.pSnow : modelsSnow,
      icon: best ? best.icon : 'cloudy',
    });
  });

  state.d = { C, perModel, consRun, ens, eh, cond, days, dayStarts, initialDepth, initialSource, elevation, ok };
}

/* ======================================================================
   Rendering
   ====================================================================== */

function renderAll() {
  if (!state.d) return;
  renderHero();
  renderSnow();
  renderHourly();
  renderDaily();
  renderChartCard();
  renderModels();
  renderTiles();
  renderSources();
  renderCities();
}

function showSkeletons() {
  $('hero-temp').innerHTML = '<span class="skeleton skeleton--temp">&nbsp;</span>';
  $('hero-cond').innerHTML = '&nbsp;';
  $('hero-hilo').innerHTML = '&nbsp;';
  $('snow-body').innerHTML = '<div class="skeleton skeleton--block"></div>';
  $('hourly').innerHTML = '';
  $('daily').innerHTML = '';
  $('models-table').innerHTML = '<div class="skeleton skeleton--block"></div>';
  $('chart').innerHTML = '<div class="skeleton skeleton--block"></div>';
  $('tiles').innerHTML = '';
}

function placeLabel(loc) {
  const parts = [loc.admin1 && loc.admin1 !== loc.name ? loc.admin1 : '', loc.country].filter(Boolean);
  return parts.join(', ');
}

function renderPlaceHeader() {
  const loc = state.loc;
  $('hero-place').textContent = loc.name;
  document.title = `${loc.name} · HavaTahmin`;
  const fav = $('btn-fav');
  fav.hidden = false;
  const saved = isSaved(loc);
  fav.setAttribute('aria-pressed', String(saved));
  fav.setAttribute('aria-label', saved ? 'Şehirlerimden çıkar' : 'Şehirlerime ekle');
  fav.querySelector('use').setAttribute('href', saved ? '#i-star-fill' : '#i-star');
}

let lastSky = '';
function renderHero() {
  const b = state.base, d = state.d, cur = b.current || {};
  const s = state.nowIdx;
  const precip = isNum(cur.precipitation) ? cur.precipitation : d.C.precip.mean[s];
  const sf = isNum(cur.snowfall) && precip > 0 ? clamp(cur.snowfall / (precip * 0.7), 0, 1) : d.consRun.frac[s];
  const c = condition({ precip, snowFrac: sf, cloud: cur.cloud_cover, code: cur.weather_code, isDay: cur.is_day === 1, visibility: b.hourly.visibility?.[s] });
  const temp = isNum(cur.temperature_2m) ? cur.temperature_2m : d.C.temp.mean[s];

  const heroTemp = $('hero-temp');
  const newTemp = fmt.temp(temp);
  if (heroTemp.textContent !== newTemp) {
    heroTemp.textContent = newTemp;
    document.body.classList.remove('is-arriving'); void heroTemp.offsetWidth; document.body.classList.add('is-arriving');
  }
  $('hero-cond').textContent = c.text;
  const today = d.days[0];
  $('hero-hilo').innerHTML = today ? `<span class="num">En yüksek ${fmt.temp(today.hi)} &nbsp;·&nbsp; En düşük ${fmt.temp(today.lo)}</span>` : '';

  const meta = [placeLabel(state.loc), isNum(b.elevation) ? `${fmt.num0(b.elevation)} m` : ''].filter(Boolean);
  const obs = state.mgm?.observation;
  if (obs && isNum(obs.temp)) meta.push(`MGM istasyonu ${fmt.temp(obs.temp)}${obs.time ? ` (${new Date(obs.time).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })})` : ''}`);
  $('hero-meta').textContent = meta.join(' · ');

  if (c.sky !== lastSky) { document.body.dataset.sky = c.sky; lastSky = c.sky; }
  const snowingNow = /snow|sleet/.test(c.icon) || (d.consRun.newSnow[s] > 0.05 && d.consRun.frac[s] > 0.6);
  flakes.set(snowingNow, clamp((precip || 0) / 2.5, 0.2, 1));
  document.querySelector('meta[name="theme-color"]').setAttribute('content', getComputedStyle(document.body).getPropertyValue('--sky-top').trim() || '#0f1a2c');
}

/* ---------- Snow analysis ---------- */

function likelihoodWord(p) {
  if (p >= 0.8) return 'çok yüksek';
  if (p >= 0.6) return 'yüksek';
  if (p >= 0.4) return 'orta';
  if (p >= 0.2) return 'düşük';
  return 'çok düşük';
}

function snowWindow() {
  const d = state.d;
  d.snowCache ||= {};
  return (d.snowCache[state.windowHours] ||= computeSnowWindow(state.windowHours));
}

function computeSnowWindow(hours) {
  const d = state.d, s = state.nowIdx;
  const e = Math.min(state.axis.length, s + hours);
  const ensW = summariseEnsembleWindow(d.ens, s, e, d.initialDepth);
  const votes = d.perModel.map((m) => {
    const total = sum(m.run.newSnow, s, e);
    const peak = max(m.run.depth, s, e).m;
    return { key: m.meta.key, label: m.meta.label, total, gain: Math.max(0, peak - d.initialDepth), yes: total >= 0.5 };
  });
  const mgmDays = (state.mgm?.days || []).filter((x) => x.date >= state.axis[s].slice(0, 10) && x.date <= state.axis[e - 1].slice(0, 10));
  const mgmSnow = mgmDays.length ? mgmDays.some((x) => isSnowHadise(x.code)) : null;

  const wSum = d.perModel.reduce((a, m) => a + m.meta.weight, 0) || 1;
  const detP = d.perModel.reduce((a, m, i) => a + (votes[i].yes ? m.meta.weight : 0), 0) / wSum;
  const detStick = d.perModel.reduce((a, m, i) => a + (votes[i].gain >= 1 ? m.meta.weight : 0), 0) / wSum;

  const total = sum(d.consRun.newSnow, s, e);
  const pk = max(d.consRun.depth, s, e);
  let first = -1, last = -1;
  for (let i = s; i < e; i++) if (d.consRun.newSnow[i] >= 0.1 && d.consRun.frac[i] >= 0.5) { if (first < 0) first = i; last = i; }
  // If the consensus is too smooth to show a start, use the ensemble-median hours.
  if (first < 0 && d.eh) for (let i = s; i < e; i++) if ((d.eh.pSnow[i] ?? 0) >= 0.4) { if (first < 0) first = i; last = i; }

  const fl = d.C.freezing.mean.slice(s, e).filter(isNum);
  const snowLine = fl.length ? Math.max(0, Math.min(...fl) - 300) : null;
  const tmin = Math.min(...d.C.temp.mean.slice(s, e).filter(isNum));

  // probability: ensemble when present (blended with deterministic votes), else deterministic votes
  const pSnow = ensW ? 0.75 * ensW.pSnow + 0.25 * detP : detP;
  const pStick = ensW ? 0.75 * ensW.pStick + 0.25 * detStick : detStick;
  const amount = ensW ? ensW.total : { p10: Math.min(...votes.map((v) => v.total)), p50: total, p90: Math.max(...votes.map((v) => v.total)) };
  const peak = ensW ? ensW.peak : { p50: pk.m, p90: Math.max(d.initialDepth, ...votes.map((v) => v.gain + d.initialDepth)) };

  // confidence: agreement between systems + width of the 80 % range
  const agree = votes.length ? Math.abs(votes.filter((v) => v.yes).length / votes.length - 0.5) * 2 : 0; // 1 = unanimous
  const width = amount.p90 !== null && amount.p50 !== null ? (amount.p90 - (amount.p10 ?? 0)) / (amount.p50 + 2) : 1;
  const score = (ensW ? 0.45 : 0.25) * agree + 0.35 * clamp(1 - width / 3, 0, 1) + (hours <= 72 ? 0.2 : 0.05);
  const confidence = score >= 0.62 ? 3 : score >= 0.4 ? 2 : 1;

  return { s, e, ensW, votes, mgmSnow, pSnow, pStick, amount, peak, peakAt: pk.at, first, last, snowLine, tmin, confidence };
}

function renderSnow() {
  const d = state.d;
  const body = $('snow-body');
  if (!d.perModel.length && !d.ens) { if (!state.loading) body.innerHTML = '<p class="snow-lead">Model verisi alınamadı. Kaynak durumlarını aşağıda görebilirsiniz.</p>'; return; }
  const w = snowWindow();
  const winText = { 24: '24 saatte', 72: '3 günde', 168: '7 günde' }[state.windowHours];
  const confText = ['', 'Düşük güven', 'Orta güven', 'Yüksek güven'][w.confidence];
  const membersText = w.ensW ? `${w.ensW.members} ensemble üyesi ve ${d.perModel.length} model` : `${d.perModel.length} modelin ağırlıklı oyu`;

  const votesHtml = `<div class="model-votes" aria-label="Kaynakların kar oyu">${w.votes.map((v) => `<span class="vote ${v.yes ? 'vote--yes' : ''}" title="${esc(v.label)}: ${fmt.num1(v.total)} cm">${esc(v.label)}${v.yes ? ` · ${fmt.cm(v.total)} cm` : ''}</span>`).join('')}${w.mgmSnow === null ? '' : `<span class="vote ${w.mgmSnow ? 'vote--yes' : ''}">MGM${w.mgmSnow ? ' · kar' : ''}</span>`}</div>`;

  if (w.pSnow < 0.08 && !w.votes.some((v) => v.yes) && !w.mgmSnow) {
    const why = isNum(w.snowLine) && isNum(d.elevation) && w.snowLine > d.elevation + 150
      ? `Kar sınırı en düşük ${fmt.num0(w.snowLine)} m'de, konum ${fmt.num0(d.elevation)} m yükseklikte.`
      : (sum(d.C.precip.mean, w.s, w.e) < 1 ? 'Kayda değer yağış beklenmiyor.' : 'Yağış bekleniyor ancak sıcaklık kar için fazla yüksek.');
    body.innerHTML = `
      <div class="snow-empty">
        <p class="snow-lead">Önümüzdeki ${winText} kar beklenmiyor.</p>
        <p class="card__summary">${why} En düşük sıcaklık ${fmt.temp(w.tmin)}.${d.initialDepth >= 1 ? ` Yerde ${fmt.cm(d.initialDepth)} cm kar var (${d.initialSource}).` : ''}</p>
      </div>
      <dl class="facts" style="margin-top:.5rem">
        <div><dt>Kar ihtimali</dt><dd>${fmt.pct(w.pSnow)}</dd></div>
        <div><dt>Hesaplanan kaynak</dt><dd>${membersText}</dd></div>
      </dl>
      ${votesHtml}`;
    return;
  }

  // Lead sentence: the point first, then the why.
  const amt = fmt.cmRange(w.amount.p10 ?? 0, w.amount.p90 ?? w.amount.p50);
  let lead = '';
  if (w.first >= 0) {
    const start = fmt.when(state.axis[w.first], state.nowIso);
    const endIso = state.axis[Math.min(w.last + 1, state.axis.length - 1)];
    const end = fmt.when(endIso, state.nowIso);
    lead = w.first <= w.s ? `Kar şu anda yağıyor ve ${end} civarına kadar sürebilir.` : `Kar ${start} civarında başlayıp ${end} civarına kadar sürebilir.`;
  } else {
    lead = `${winText[0].toUpperCase()}${winText.slice(1)} kar ihtimali ${likelihoodWord(w.pSnow)}.`;
  }
  const amountLine = (w.amount.p90 ?? 0) >= 1 ? ` Beklenen yeni kar <em>${amt} cm</em>.` : ' Kar yağsa da birikim 1 cm altında kalabilir.';
  const stickLine = w.pStick >= 0.6 ? ' Zemin yeterince soğuk; karın yerde tutması büyük olasılık.'
    : w.pStick >= 0.3 ? ' Karın yerde tutup tutmayacağı sınırda.'
    : ' Zemin sıcak olduğundan kar büyük ölçüde eriyecek.';

  const peakAt = isNum(w.peakAt) && w.peakAt >= 0 ? fmt.when(state.axis[w.peakAt], state.nowIso) : null;
  const metric = (label, value, unit, sub, bar) => `
    <div class="metric">
      <p class="metric__label">${label}</p>
      <p class="metric__value">${value}${unit ? `<small>${unit}</small>` : ''}</p>
      ${bar !== undefined ? `<div class="metric__bar" aria-hidden="true"><span style="transform:scaleX(${clamp(bar, 0, 1).toFixed(3)})"></span></div>` : ''}
      <p class="metric__sub">${sub}</p>
    </div>`;

  body.innerHTML = `
    <p class="snow-lead">${lead}${amountLine}${stickLine}</p>
    <div class="snow-metrics">
      ${metric('Kar yağışı ihtimali', fmt.pct(w.pSnow).replace('%', '<small>%</small>'), '', `En az 0,5 cm · ${membersText}`, w.pSnow)}
      ${metric('Yeni kar (en olası)', fmt.cm(w.amount.p50), 'cm', `%80 olasılıkla ${amt} cm`)}
      ${metric('Yerde tutma ihtimali', fmt.pct(w.pStick).replace('%', '<small>%</small>'), '', 'En az 1 cm birikme', w.pStick)}
      ${metric('Ulaşabileceği kalınlık', fmt.cm(w.peak.p50), 'cm', `Kötü senaryo ${fmt.cm(w.peak.p90)} cm${peakAt ? ` · zirve ${peakAt}` : ''}`)}
    </div>
    <div class="snow-detail">
      <div class="snow-panel">
        <h3 class="snow-panel__title">Kar örtüsü projeksiyonu</h3>
        <div class="chart" id="snow-chart"></div>
        <div class="legend"><span><i style="color:var(--data-snow)"></i>En olası kalınlık</span><span><i class="sw-band"></i>%80 aralığı</span><span><i class="sw-bar" style="background:var(--data-precip)"></i>Saatlik yeni kar</span></div>
      </div>
      <div class="snow-panel">
        <h3 class="snow-panel__title">Ayrıntılar</h3>
        <dl class="facts">
          <div><dt>Başlangıç</dt><dd>${w.first >= 0 ? (w.first <= w.s ? 'Şu anda' : fmt.when(state.axis[w.first], state.nowIso)) : '–'}</dd></div>
          <div><dt>Bitiş</dt><dd>${w.last >= 0 ? fmt.when(state.axis[Math.min(w.last + 1, state.axis.length - 1)], state.nowIso) : '–'}</dd></div>
          <div><dt>Kar sınırı (en düşük)</dt><dd>${isNum(w.snowLine) ? `${fmt.num0(w.snowLine)} m` : '–'}</dd></div>
          <div><dt>Konum yüksekliği</dt><dd>${isNum(d.elevation) ? `${fmt.num0(d.elevation)} m` : '–'}</dd></div>
          <div><dt>En düşük sıcaklık</dt><dd>${fmt.temp(w.tmin)}</dd></div>
          <div><dt>Zemin sıcaklığı (şimdi)</dt><dd>${isNum(d.C.soilT.mean[w.s]) ? fmt.temp(d.C.soilT.mean[w.s]) : '–'}</dd></div>
          <div><dt>Mevcut kar örtüsü</dt><dd>${fmt.cm(d.initialDepth)} cm <span style="color:var(--text-tertiary);font-weight:400">· ${d.initialSource}</span></dd></div>
          <div><dt>Tahmin güveni</dt><dd><span class="confidence"><span class="confidence__dots" aria-hidden="true">${[1, 2, 3].map((k) => `<i class="${k <= w.confidence ? 'on' : ''}"></i>`).join('')}</span>${confText}</span></dd></div>
        </dl>
        ${votesHtml}
      </div>
    </div>`;

  const chartEl = $('snow-chart');
  const s = w.s, e = w.e, len = e - s;
  const slice = (a) => (a ? a.slice(s, e) : []);
  const hasEns = d.eh && d.eh.d50.slice(s, e).some(isNum);
  renderChart(chartEl, {
    length: len,
    ariaLabel: 'Kar örtüsü kalınlığı projeksiyonu',
    labels: (i) => (state.axis[s + i].slice(11, 13) === '00' ? fmt.dayShort(state.axis[s + i], state.nowIso) : (i === 0 ? 'Şimdi' : '')),
    dayStarts: d.dayStarts.map((x) => x - s),
    yUnit: '', yMinFloor: 0, yMaxCeil: 2,
    bands: hasEns ? [{ lo: slice(d.eh.d10), hi: slice(d.eh.d90), cls: 'band-inner' }] : [],
    bars: [{ values: slice(d.consRun.newSnow), cls: 'bar' }],
    lines: [{ values: hasEns ? slice(d.eh.d50) : slice(d.consRun.depth), cls: 'series-main', color: 'var(--data-snow)', main: true }],
    tooltip: (i) => {
      const k = s + i;
      const dep = hasEns ? d.eh.d50[k] : d.consRun.depth[k];
      return `<b>${fmt.dayShort(state.axis[k], state.nowIso)} ${fmt.time(state.axis[k])}</b><br>Kalınlık ${fmt.num1(dep)} cm${hasEns && isNum(d.eh.d90[k]) ? ` <span>(en çok ${fmt.num1(d.eh.d90[k])})</span>` : ''}<br><span>Yeni kar ${fmt.num1(d.consRun.newSnow[k])} cm/sa · kar oranı ${fmt.pct(d.consRun.frac[k])}</span>`;
    },
  });
}

/* ---------- Hourly ---------- */

function nowcastSentence() {
  const m = state.base.minutely_15;
  if (!m?.time) return '';
  const nowQ = state.nowIso;
  let i0 = m.time.findIndex((t) => t >= nowQ.slice(0, 15));
  if (i0 < 0) i0 = 0;
  const p = m.precipitation.slice(i0, i0 + 24), sn = (m.snowfall || []).slice(i0, i0 + 24), t = m.time.slice(i0, i0 + 24);
  const wet = (k) => (p[k] ?? 0) >= 0.05;
  const kind = (k) => ((sn[k] ?? 0) > 0 && (sn[k] / Math.max(0.01, p[k] * 0.7)) > 0.5 ? 'Kar' : 'Yağmur');
  if (!p.length) return '';
  if (wet(0)) {
    const stop = p.findIndex((v, k) => k > 0 && !wet(k));
    return stop > 0 ? `${kind(0)} saat ${fmt.time(t[stop])} civarında dinecek gibi görünüyor.` : `${kind(0)} önümüzdeki 6 saat boyunca sürecek.`;
  }
  const startK = p.findIndex((v, k) => wet(k));
  if (startK > 0) return `${kind(startK)} saat ${fmt.time(t[startK])} civarında başlıyor.`;
  return 'Önümüzdeki 6 saatte yağış beklenmiyor.';
}

function renderHourly() {
  const d = state.d, b = state.base, s = state.nowIdx;
  const cells = [];
  const sunEvents = [];
  (b.daily?.sunrise || []).forEach((t) => sunEvents.push({ t, kind: 'sunrise' }));
  (b.daily?.sunset || []).forEach((t) => sunEvents.push({ t, kind: 'sunset' }));
  const endIso = state.axis[Math.min(state.axis.length - 1, s + 48)];
  for (let i = s; i < Math.min(state.axis.length, s + 48); i++) {
    const c = d.cond[i];
    const pp = d.eh.pPrecip[i];
    const ps = d.eh.pSnow[i];
    const isSnow = isNum(ps) && isNum(pp) && ps >= pp * 0.5 && ps > 0.1;
    const p = isNum(pp) ? pp : (d.C.precip.mean[i] >= 0.1 ? 0.6 : 0);
    const temp = i === s && isNum(b.current?.temperature_2m) ? b.current.temperature_2m : d.C.temp.mean[i];
    const sn = d.consRun.newSnow[i];
    cells.push(`
      <div class="hour ${i === s ? 'hour--now' : ''}">
        <span class="hour__time">${i === s ? 'Şimdi' : fmt.hour(state.axis[i])}</span>
        ${icon(c?.icon || 'cloudy', 'hour__icon')}
        <span class="hour__pop ${isSnow ? 'hour__pop--snow' : ''}">${p >= 0.2 ? fmt.pop(p) : ''}</span>
        <span class="hour__temp">${fmt.temp(temp)}</span>
        <span class="hour__snow">${sn >= 0.1 ? `${fmt.num1(sn)} cm` : ''}</span>
      </div>`);
    // sunrise / sunset inserted after the hour they fall in
    for (const ev of sunEvents) {
      if (ev.t.slice(0, 13) === state.axis[i].slice(0, 13) && ev.t >= state.nowIso && ev.t <= endIso) {
        cells.push(`
          <div class="hour hour--sun">
            <span class="hour__time">${fmt.time(ev.t)}</span>
            <svg class="hour__icon" viewBox="0 0 24 24" aria-hidden="true" style="color:var(--glyph-sun)"><use href="#i-${ev.kind === 'sunrise' ? 'sun' : 'sunset'}"/></svg>
            <span class="hour__pop"></span>
            <span class="hour__temp" style="font-size:var(--type-footnote-size)">${ev.kind === 'sunrise' ? 'Gün doğumu' : 'Gün batımı'}</span>
            <span class="hour__snow"></span>
          </div>`);
      }
    }
  }
  $('hourly').innerHTML = cells.join('');
  $('hourly-summary').textContent = nowcastSentence();
}

/* ---------- Daily ---------- */

function renderDaily() {
  const d = state.d;
  const days = d.days.slice(0, 10);
  if (!days.length) return;
  const lo = Math.min(...days.map((x) => x.lo)), hi = Math.max(...days.map((x) => x.hi));
  const span = Math.max(1, hi - lo);
  const curT = isNum(state.base.current?.temperature_2m) ? state.base.current.temperature_2m : null;
  $('daily-title').lastChild.textContent = `${days.length} günlük tahmin`;
  $('daily').innerHTML = days.map((x, k) => {
    const left = ((x.lo - lo) / span) * 100, width = ((x.hi - x.lo) / span) * 100;
    const snowy = isNum(x.pSnow) && x.pSnow >= 0.2;
    const prob = snowy ? x.pSnow : x.pPrecip;
    const showProb = isNum(prob) && prob >= 0.2;
    const label = `${fmt.dayName(x.date, state.nowIso)}: en düşük ${fmt.temp(x.lo)}, en yüksek ${fmt.temp(x.hi)}${showProb ? `, ${snowy ? 'kar' : 'yağış'} ihtimali ${fmt.pct(prob)}` : ''}${x.snow >= 0.5 ? `, ${fmt.cm(x.snow)} cm kar` : ''}`;
    return `
      <li class="day" aria-label="${esc(label)}">
        <span class="day__name" aria-hidden="true">${fmt.dayShort(x.date, state.nowIso)}</span>
        ${icon(x.icon, 'day__icon')}
        <span class="day__pop ${snowy ? 'day__pop--snow' : ''}" aria-hidden="true">${showProb ? fmt.pop(prob) : ''}${x.snow >= 0.5 ? `<br>${fmt.cm(x.snow)} cm` : ''}</span>
        <span class="day__lo" aria-hidden="true">${fmt.temp(x.lo)}</span>
        <span class="range" aria-hidden="true">
          <span class="range__fill" style="left:${left}%;width:${Math.max(width, 3)}%;background:linear-gradient(90deg, ${tempColor(x.lo)}, ${tempColor(x.hi)})"></span>
          ${k === 0 && isNum(curT) ? `<span class="range__now" style="left:${clamp(((curT - lo) / span) * 100, 0, 100)}%"></span>` : ''}
        </span>
        <span class="day__hi" aria-hidden="true">${fmt.temp(x.hi)}</span>
      </li>`;
  }).join('');
}

/* ---------- Ensemble chart ---------- */

function renderChartCard() {
  const d = state.d, s = state.nowIdx;
  const e = Math.min(state.axis.length, s + 168);
  const len = e - s;
  const sl = (a) => (a ? a.slice(s, e) : []);
  const el = $('chart');
  const legend = $('chart-legend');
  const summary = $('chart-summary');
  const hasEns = d.eh.t50.slice(s, e).some(isNum);
  const labels = (i) => (state.axis[s + i].slice(11, 13) === '00' ? fmt.dayShort(state.axis[s + i], state.nowIso) : (i === 0 ? 'Şimdi' : ''));
  const dayStarts = d.dayStarts.map((x) => x - s);
  const when = (k) => `${fmt.dayShort(state.axis[k], state.nowIso)} ${fmt.time(state.axis[k])}`;

  if (state.chartKind === 'temp') {
    const lines = d.ok.map((m) => ({ values: sl(m.series.temp), cls: 'series-model', color: MODEL_COLORS[m.meta.key], key: m.meta.key }));
    lines.push({ values: sl(d.C.temp.mean), cls: 'series-main', color: '#ffffff', main: true });
    renderChart(el, {
      length: len, labels, dayStarts, nowIdx: 0, yUnit: '°', zeroLine: true, ariaLabel: 'Sıcaklık: model uzlaşısı, ensemble aralığı ve tek tek modeller',
      bands: hasEns ? [{ lo: sl(d.eh.t10), hi: sl(d.eh.t90), cls: 'band-outer' }, { lo: sl(d.eh.t25), hi: sl(d.eh.t75), cls: 'band-inner' }] : [],
      lines,
      tooltip: (i) => {
        const k = s + i;
        const rows = d.ok.map((m) => `<span style="color:${MODEL_COLORS[m.meta.key]}">●</span> ${m.meta.label} ${fmt.temp(m.series.temp[k])}`).join('<br>');
        return `<b>${when(k)} · Uzlaşı ${fmt.temp(d.C.temp.mean[k])}</b>${hasEns && isNum(d.eh.t10[k]) ? `<br><span>Ensemble %80: ${fmt.temp(d.eh.t10[k])} … ${fmt.temp(d.eh.t90[k])}</span>` : ''}<br>${rows}`;
      },
    });
    legend.innerHTML = `<span><i style="color:#fff"></i>Uzlaşı</span>${hasEns ? '<span><i class="sw-band"></i>Ensemble %50 / %80</span>' : ''}${d.ok.map((m) => `<span><i style="color:${MODEL_COLORS[m.meta.key]}"></i>${esc(m.meta.label)}</span>`).join('')}`;
    // where does uncertainty grow?
    let k6 = -1;
    for (let k = s; k < e; k++) if (isNum(d.eh.t90[k]) && d.eh.t90[k] - d.eh.t10[k] >= 6) { k6 = k; break; }
    summary.textContent = hasEns
      ? (k6 >= 0 ? `Belirsizlik ${fmt.dayName(state.axis[k6], state.nowIso).toLocaleLowerCase('tr-TR')} itibarıyla büyüyor: ensemble aralığı 6°'yi aşıyor.` : 'Ensemble üyeleri 7 gün boyunca birbirine yakın; sıcaklık tahmini güvenilir.')
      : 'Ensemble verisi alınamadı; yalnızca deterministik modeller gösteriliyor.';
  } else if (state.chartKind === 'precip') {
    const snowWater = sl(d.C.precip.mean).map((v, i) => (isNum(v) ? v * d.consRun.frac[s + i] : null));
    renderChart(el, {
      length: len, labels, dayStarts, nowIdx: 0, yUnit: '', yMinFloor: 0, yMaxCeil: 1, ariaLabel: 'Saatlik yağış ve yağış olasılığı',
      bars: [{ values: sl(d.C.precip.mean), cls: 'bar' }, { values: snowWater, cls: 'bar bar--snow' }],
      lines: hasEns ? [{ values: sl(d.eh.p90), cls: 'series-model', color: 'var(--data-precip)' }] : [],
      right: hasEns ? { values: sl(d.eh.pPrecip), cls: 'prob-line' } : null,
      tooltip: (i) => {
        const k = s + i;
        return `<b>${when(k)}</b><br>Yağış ${fmt.mm(d.C.precip.mean[k])} mm <span>(kar payı ${fmt.pct(d.consRun.frac[k])})</span>${hasEns ? `<br>Olasılık ${fmt.pct(d.eh.pPrecip[k])} · ıslak senaryo ${fmt.mm(d.eh.p90[k])} mm` : ''}`;
      },
    });
    legend.innerHTML = `<span><i class="sw-bar" style="background:var(--data-precip)"></i>Yağış (mm/sa)</span><span><i class="sw-bar" style="background:var(--data-snow)"></i>Kar olarak düşen kısım</span>${hasEns ? '<span><i class="sw-dash"></i>Yağış olasılığı (sağ eksen)</span><span><i style="color:var(--data-precip);opacity:.6"></i>Islak senaryo (P90)</span>' : ''}`;
    const tot = sum(d.C.precip.mean, s, e);
    const ensTot = summariseEnsembleWindow(d.ens, s, e, d.initialDepth);
    summary.textContent = `7 günlük yağış toplamı ${fmt.mm(tot)} mm${ensTot ? `; yağış olasılığı ${fmt.pct(ensTot.pPrecip)}` : ''}.`;
  } else {
    const lines = d.perModel.map((m) => ({ values: sl(m.run.depth), cls: 'series-model', color: MODEL_COLORS[m.meta.key], key: m.meta.key }));
    lines.push({ values: hasEns ? sl(d.eh.d50) : sl(d.consRun.depth), cls: 'series-main', color: 'var(--data-snow)', main: true });
    renderChart(el, {
      length: len, labels, dayStarts, nowIdx: 0, yUnit: '', yMinFloor: 0, yMaxCeil: 2, ariaLabel: 'Kar örtüsü kalınlığı: ensemble medyanı, aralığı ve modeller',
      bands: hasEns ? [{ lo: sl(d.eh.d10), hi: sl(d.eh.d90), cls: 'band-inner' }] : [],
      lines,
      tooltip: (i) => {
        const k = s + i;
        const rows = d.perModel.map((m) => `<span style="color:${MODEL_COLORS[m.meta.key]}">●</span> ${m.meta.label} ${fmt.num1(m.run.depth[k])} cm`).join('<br>');
        return `<b>${when(k)}</b>${hasEns ? `<br>Ensemble medyanı ${fmt.num1(d.eh.d50[k])} cm <span>(%80: ${fmt.num1(d.eh.d10[k])}–${fmt.num1(d.eh.d90[k])})</span>` : ''}<br>${rows}`;
      },
    });
    legend.innerHTML = `<span><i style="color:var(--data-snow)"></i>${hasEns ? 'Ensemble medyanı' : 'Uzlaşı'} (cm)</span>${hasEns ? '<span><i class="sw-band"></i>%80 aralığı</span>' : ''}${d.perModel.map((m) => `<span><i style="color:${MODEL_COLORS[m.meta.key]}"></i>${esc(m.meta.label)}</span>`).join('')}`;
    const pk = max(hasEns ? d.eh.d50 : d.consRun.depth, s, e);
    summary.textContent = pk.m >= 1 ? `Kar örtüsünün en olası zirvesi ${fmt.cm(pk.m)} cm, ${fmt.when(state.axis[pk.at], state.nowIso)}.` : '7 gün içinde kalıcı kar örtüsü beklenmiyor.';
  }
}

/* ---------- Model comparison ---------- */

function renderModels() {
  const d = state.d;
  const days = d.days.slice(0, 7);
  if (!days.length) return;
  const kind = state.modelsKind;
  const head = `<thead><tr><th scope="col" style="text-align:left">Kaynak</th>${days.map((x) => `<th scope="col">${fmt.dayShort(x.date, state.nowIso)}<br><span style="font-weight:400">${x.date.slice(8, 10)}.${x.date.slice(5, 7)}</span></th>`).join('')}</tr></thead>`;
  const cellFor = (series, run, x) => {
    const from = Math.max(x.ds, state.nowIdx), to = x.de;
    if (kind === 'temp') {
      const t = series.temp.slice(x.ds, to).filter(isNum);
      if (!t.length) return '<td class="na">–</td>';
      return `<td><span class="cell-hi">${fmt.temp(Math.max(...t))}</span> <span class="cell-lo">${fmt.temp(Math.min(...t))}</span></td>`;
    }
    if (kind === 'precip') {
      const p = series.precip.slice(from, to);
      if (!p.some(isNum)) return '<td class="na">–</td>';
      const v = sum(p, 0, p.length);
      return `<td>${v >= 0.1 ? `${fmt.mm(v)}` : '<span class="cell-lo">0</span>'}</td>`;
    }
    if (!run) return '<td class="na">–</td>';
    const v = sum(run.newSnow, from, to);
    return `<td class="${v >= 0.5 ? 'cell-snow' : 'cell-lo'}">${v >= 0.5 ? `${fmt.cm(v)} cm` : '0'}</td>`;
  };
  const consSeries = { temp: d.C.temp.mean, precip: d.C.precip.mean };
  const rows = [`<tr class="is-consensus"><th scope="row">Uzlaşı<small>ağırlıklı ortalama</small></th>${days.map((x) => cellFor(consSeries, d.consRun, x)).join('')}</tr>`];
  for (const m of d.ok) {
    const run = d.perModel.find((p) => p.meta.key === m.meta.key)?.run;
    rows.push(`<tr><th scope="row"><span style="color:${MODEL_COLORS[m.meta.key]}">●</span> ${esc(m.meta.label)}<small>${esc(m.meta.org)}</small></th>${days.map((x) => cellFor(m.series, run, x)).join('')}</tr>`);
  }
  if (state.mgm?.days?.length) {
    rows.push(`<tr><th scope="row">MGM<small>resmî tahmin</small></th>${days.map((x) => {
      const md = state.mgm.days.find((y) => y.date === x.date.slice(0, 10));
      if (!md) return '<td class="na">–</td>';
      if (kind === 'temp') return `<td><span class="cell-hi">${fmt.temp(md.max)}</span> <span class="cell-lo">${fmt.temp(md.min)}</span></td>`;
      const txt = HADISE[md.code]?.[0] || md.code || '–';
      return `<td class="${isSnowHadise(md.code) ? 'cell-snow' : 'cell-lo'}" style="white-space:normal;font-size:var(--type-caption-size)">${esc(txt)}</td>`;
    }).join('')}</tr>`);
  }
  $('models-table').innerHTML = `<table class="mtable">${head}<tbody>${rows.join('')}</tbody></table>`;

  // summary: where do models disagree most?
  let worst = null;
  for (const x of days) {
    const vals = d.ok.map((m) => {
      if (kind === 'temp') { const t = m.series.temp.slice(x.ds, x.de).filter(isNum); return t.length ? Math.max(...t) : null; }
      if (kind === 'precip') return sum(m.series.precip, Math.max(x.ds, state.nowIdx), x.de);
      const run = d.perModel.find((p) => p.meta.key === m.meta.key)?.run;
      return run ? sum(run.newSnow, Math.max(x.ds, state.nowIdx), x.de) : null;
    }).filter(isNum);
    if (vals.length < 2) continue;
    const spread = Math.max(...vals) - Math.min(...vals);
    if (!worst || spread > worst.spread) worst = { x, spread, lo: Math.min(...vals), hi: Math.max(...vals) };
  }
  const unit = kind === 'temp' ? '°' : kind === 'precip' ? ' mm' : ' cm';
  const thr = kind === 'temp' ? 3 : kind === 'precip' ? 5 : 3;
  $('models-summary').textContent = !worst ? '' : worst.spread >= thr
    ? `En büyük ayrışma ${fmt.dayName(worst.x.date, state.nowIso).toLocaleLowerCase('tr-TR')}: modeller ${fmt.num1(worst.lo)}${unit} ile ${fmt.num1(worst.hi)}${unit} arasında.`
    : `${d.ok.length} model 7 gün boyunca birbirine yakın; ${kind === 'temp' ? 'günlük en yüksek sıcaklıklar' : kind === 'precip' ? 'yağış toplamları' : 'kar miktarları'} uyumlu.`;
}

/* ---------- Detail tiles ---------- */

function renderTiles() {
  const d = state.d, b = state.base, cur = b.current || {}, s = state.nowIdx;
  const pick = (curV, consArr) => (isNum(curV) ? curV : consArr?.[s]);
  const feels = pick(cur.apparent_temperature, d.C.apparent.mean);
  const temp = pick(cur.temperature_2m, d.C.temp.mean);
  const rh = pick(cur.relative_humidity_2m, d.C.rh.mean);
  const dew = d.C.dew.mean[s];
  const wind = pick(cur.wind_speed_10m, d.C.wind.mean);
  const gust = pick(cur.wind_gusts_10m, d.C.gust.mean);
  const dir = isNum(cur.wind_direction_10m) ? cur.wind_direction_10m : d.ok[0]?.series.windDir[s];
  const p = pick(cur.pressure_msl, d.C.pressure.mean);
  const p3 = d.C.pressure.mean[Math.max(0, s - 3)];
  const trend = isNum(p) && isNum(p3) ? p - p3 : null;
  const vis = d.C.visibility.mean[s] ?? b.hourly.visibility?.[s];
  const fl = d.C.freezing.mean[s];
  const todayIdx = 0;
  const uv = b.daily?.uv_index_max?.[todayIdx];
  const sunrise = b.daily?.sunrise?.[todayIdx], sunset = b.daily?.sunset?.[todayIdx];

  const tile = (title, iconName, value, note, extra = '') => `
    <article class="card tile">
      <h3 class="card__title">${ui(iconName)}${title}</h3>
      <p class="tile__value">${value}</p>
      ${extra}
      <p class="tile__note">${note}</p>
    </article>`;

  const feelsNote = !isNum(feels) || !isNum(temp) ? '' : Math.abs(feels - temp) < 1.5 ? 'Gerçek sıcaklığa yakın hissediliyor.' : feels < temp ? 'Rüzgâr nedeniyle daha soğuk hissediliyor.' : 'Nem nedeniyle daha sıcak hissediliyor.';
  const compass = isNum(dir) ? `
    <svg class="compass" viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="27" fill="none" stroke="rgba(255,255,255,.2)" stroke-width="1.5"/>
      ${Array.from({ length: 36 }, (_, k) => { const a = (k * 10) * Math.PI / 180, r1 = k % 9 === 0 ? 21 : 24; return `<line x1="${32 + Math.sin(a) * r1}" y1="${32 - Math.cos(a) * r1}" x2="${32 + Math.sin(a) * 27}" y2="${32 - Math.cos(a) * 27}" stroke="rgba(255,255,255,${k % 9 === 0 ? .7 : .25})" stroke-width="1"/>`; }).join('')}
      <text x="32" y="15.5" text-anchor="middle">K</text>
      <g transform="rotate(${dir + 180} 32 32)"><path d="M32 12l4.5 10h-9z" fill="#fff"/><line x1="32" y1="20" x2="32" y2="50" stroke="#fff" stroke-width="2" stroke-linecap="round"/></g>
    </svg>` : '';
  const uvText = !isNum(uv) ? '' : uv < 3 ? 'Düşük' : uv < 6 ? 'Orta' : uv < 8 ? 'Yüksek' : 'Çok yüksek';
  const snowLine = isNum(fl) ? Math.max(0, fl - 300) : null;

  $('tiles').innerHTML = [
    tile('Hissedilen', 'thermo', fmt.temp(feels), feelsNote),
    tile('Nem', 'drop', `${fmt.num0(rh)}<small>%</small>`, isNum(dew) ? `Çiy noktası şu an ${fmt.temp(dew)}.` : ''),
    tile('Rüzgâr', 'wind', `${fmt.num0(wind)}<small>km/sa</small>`, `${isNum(dir) ? `${fmt.dirLong(dir)[0].toUpperCase()}${fmt.dirLong(dir).slice(1)} yönünden` : ''}${isNum(gust) ? ` · hamle ${fmt.num0(gust)} km/sa` : ''}`, compass),
    tile('Basınç', 'gauge', `${fmt.num0(p)}<small>hPa</small>`, trend === null ? '' : Math.abs(trend) < 1 ? 'Son 3 saatte sabit.' : trend < 0 ? `Son 3 saatte ${fmt.num1(-trend)} hPa düştü.` : `Son 3 saatte ${fmt.num1(trend)} hPa yükseldi.`),
    tile('Görüş mesafesi', 'eye', isNum(vis) ? (vis >= 10000 ? `${fmt.num0(vis / 1000)}<small>km</small>` : `${fmt.num1(vis / 1000)}<small>km</small>`) : '–', !isNum(vis) ? '' : vis < 1000 ? 'Sis: görüş çok kısıtlı.' : vis < 5000 ? 'Pus veya yağış görüşü azaltıyor.' : 'Görüş açık.'),
    tile('Donma seviyesi', 'mountain', isNum(fl) ? `${fmt.num0(fl)}<small>m</small>` : '–', isNum(snowLine) && isNum(d.elevation) ? `Kar sınırı yaklaşık ${fmt.num0(snowLine)} m; konum ${fmt.num0(d.elevation)} m.` : ''),
    tile('UV indeksi', 'sun', fmt.num0(uv), uvText ? `Bugün en fazla: ${uvText.toLocaleLowerCase('tr-TR')}.` : ''),
    tile('Gün doğumu', 'sunset', sunrise ? fmt.time(sunrise) : '–', sunset ? `Gün batımı ${fmt.time(sunset)}.` : ''),
  ].join('');
}

/* ---------- Sources ---------- */

function renderSources() {
  const items = [];
  const dot = (st) => `<span class="source__dot ${st === 'ok' ? '' : st === 'wait' ? 'source__dot--wait' : st === 'na' ? 'source__dot--wait' : 'source__dot--bad'}" aria-hidden="true"></span>`;
  const stText = { ok: 'Bağlı', wait: 'Yükleniyor…', error: 'Alınamadı', na: 'Kapsam dışı' };
  items.push(`<li class="source">${dot(state.base ? 'ok' : state.loading ? 'wait' : 'error')}<span class="source__name">Anlık durum ve 15 dakikalık tahmin<span class="source__org">Open-Meteo en iyi eşleşme · gün doğumu, UV</span></span><span class="source__state">${state.base ? '15 dk çözünürlük' : stText[state.loading ? 'wait' : 'error']}</span></li>`);
  for (const m of state.models) {
    const st = m.status;
    const right = st === 'ok' ? `${esc(m.meta.res)}${m.id && m.id !== m.meta.ids[0] ? ' · yedek çözünürlük' : ''}` : st === 'error' ? esc(m.error || stText.error) : stText.wait;
    items.push(`<li class="source">${dot(st)}<span class="source__name">${esc(m.meta.label)}${m.meta.core ? '' : ' <span style="color:var(--text-tertiary);font-weight:400">· ek</span>'}<span class="source__org">${esc(m.meta.org)}</span></span><span class="source__state">${right}</span></li>`);
  }
  for (const e of ENSEMBLES) {
    const st = state.ensStatus[e.key] || { status: 'wait' };
    items.push(`<li class="source">${dot(st.status)}<span class="source__name">${esc(e.label)}<span class="source__org">Ensemble · ${e.members} üye</span></span><span class="source__state">${st.status === 'ok' ? `${st.members} üye işlendi` : st.status === 'error' ? esc(st.error) : stText.wait}</span></li>`);
  }
  const mg = state.mgmStatus;
  const mgText = mg.status === 'ok' ? `${esc(state.mgm.station)} · ${mg.via}` : mg.status === 'na' ? 'Yalnızca Türkiye konumları' : mg.status === 'error' ? 'Servis tarayıcı erişimine kapalı' : stText.wait;
  items.push(`<li class="source">${dot(mg.status)}<span class="source__name">MGM<span class="source__org">Meteoroloji Genel Müdürlüğü · gözlem ve resmî tahmin</span></span><span class="source__state">${mgText}</span></li>`);
  $('sources').innerHTML = items.join('');
}

/* ---------- Status line ---------- */

function setStatus(text, kind = 'ok') {
  $('status').innerHTML = `<span class="dot ${kind === 'bad' ? 'dot--bad' : kind === 'wait' ? 'dot--warn' : ''}"></span><span>${esc(text)}</span>`;
}

function updateStatusLine() {
  if (state.loading || !state.lastUpdate) return;
  const okModels = state.models.filter((m) => m.status === 'ok').length;
  const members = Object.values(state.ensStatus).reduce((a, s) => a + (s.members || 0), 0);
  const parts = [`Güncellendi ${fmt.clock(state.lastUpdate)}`, `sonraki ${fmt.clock(state.nextUpdate)}`, `${okModels}/${MODELS.length} model`, `${members} ensemble üyesi`];
  if (state.mgmStatus.status === 'ok') parts.push('MGM');
  setStatus(parts.join(' · '), okModels >= 3 ? 'ok' : 'wait');
}

/* ======================================================================
   Cities (localStorage only)
   ====================================================================== */

const keyOf = (l) => `${l.lat.toFixed(3)},${l.lon.toFixed(3)}`;
const getCities = () => { try { return JSON.parse(localStorage.getItem(STORE_CITIES)) || []; } catch { return []; } };
const setCities = (c) => localStorage.setItem(STORE_CITIES, JSON.stringify(c));
const isSaved = (l) => getCities().some((c) => keyOf(c) === keyOf(l));
const cityTemps = new Map();

function renderCities() {
  const list = getCities();
  $('cities-empty').hidden = list.length > 0;
  $('cities-list').innerHTML = list.map((c) => {
    const t = keyOf(c) === keyOf(state.loc) && isNum(state.base?.current?.temperature_2m) ? state.base.current.temperature_2m : cityTemps.get(keyOf(c));
    return `<li><button class="city-item" type="button" data-key="${keyOf(c)}" aria-current="${keyOf(c) === keyOf(state.loc)}">
      <span class="city-item__name">${esc(c.name)}</span><span class="city-item__temp num">${isNum(t) ? fmt.temp(t) : ''}</span>
      <span class="city-item__sub">${esc(c.admin1 || c.country || '')}</span></button></li>`;
  }).join('');
}

async function refreshCityTemps() {
  const list = getCities().filter((c) => keyOf(c) !== keyOf(state.loc || {}));
  if (!list.length) return;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${list.map((c) => c.lat).join(',')}&longitude=${list.map((c) => c.lon).join(',')}&current=temperature_2m`;
    const res = await fetch(url);
    const data = await res.json();
    const arr = Array.isArray(data) ? data : [data];
    arr.forEach((r, i) => cityTemps.set(keyOf(list[i]), r.current?.temperature_2m));
    renderCities();
  } catch { /* the sidebar is optional */ }
}

$('cities-list').addEventListener('click', (e) => {
  const btn = e.target.closest('.city-item');
  if (!btn) return;
  const c = getCities().find((x) => keyOf(x) === btn.dataset.key);
  if (c) selectPlace(c);
});

$('btn-fav').addEventListener('click', () => {
  if (!state.loc) return;
  let list = getCities();
  if (isSaved(state.loc)) list = list.filter((c) => keyOf(c) !== keyOf(state.loc));
  else list.push({ name: state.loc.name, admin1: state.loc.admin1, country: state.loc.country, countryCode: state.loc.countryCode, lat: state.loc.lat, lon: state.loc.lon });
  setCities(list);
  renderPlaceHeader();
  renderCities();
  navigator.vibrate?.(8);
});

/* ======================================================================
   Search
   ====================================================================== */

const input = $('search-input');
const results = $('search-results');
let searchCtrl = null, searchTimer = 0, options = [], active = -1;

function closeResults() { results.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; }
function setActive(i) {
  active = i;
  [...results.querySelectorAll('[role="option"]')].forEach((n, k) => n.setAttribute('aria-selected', String(k === i)));
  if (i >= 0) { input.setAttribute('aria-activedescendant', `opt-${i}`); results.querySelector(`#opt-${i}`)?.scrollIntoView({ block: 'nearest' }); }
}

input.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = input.value.trim();
  if (q.length < 2) { closeResults(); return; }
  searchTimer = setTimeout(async () => {
    searchCtrl?.abort();
    searchCtrl = new AbortController();
    try {
      options = await searchPlaces(q, searchCtrl.signal);
      results.innerHTML = options.length
        ? options.map((o, i) => `<li class="search__option" role="option" id="opt-${i}" aria-selected="false" data-i="${i}">${ui('location')}<span><span class="search__option-main">${esc(o.name)}</span><br><span class="search__option-sub">${esc([o.admin2, o.admin1, o.country].filter((v, k, a) => v && v !== o.name && a.indexOf(v) === k).join(', '))}${isNum(o.elevation) ? ` · ${fmt.num0(o.elevation)} m` : ''}</span></span></li>`).join('')
        : `<li class="search__note">“${esc(q)}” için sonuç yok. Yazımı kontrol edin veya daha büyük bir yer adı deneyin.</li>`;
      results.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      setActive(options.length ? 0 : -1);
    } catch (e) {
      if (e.name === 'AbortError') return;
      results.innerHTML = '<li class="search__note">Arama şu an yapılamıyor. Bağlantınızı kontrol edin.</li>';
      results.hidden = false;
    }
  }, 220);
});
input.addEventListener('keydown', (e) => {
  if (results.hidden) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(options.length - 1, active + 1)); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(0, active - 1)); }
  else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pickOption(active); }
  else if (e.key === 'Escape') { closeResults(); }
});
results.addEventListener('pointerdown', (e) => {
  const li = e.target.closest('[role="option"]');
  if (li) { e.preventDefault(); pickOption(Number(li.dataset.i)); }
});
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#search')) closeResults(); });
function pickOption(i) {
  const o = options[i];
  if (!o) return;
  input.value = '';
  closeResults();
  input.blur();
  selectPlace(o);
}

function selectPlace(loc) {
  localStorage.setItem(STORE_LAST, JSON.stringify(loc));
  const url = new URL(location.href);
  url.searchParams.set('lat', loc.lat.toFixed(4));
  url.searchParams.set('lon', loc.lon.toFixed(4));
  url.searchParams.set('ad', loc.name);
  if (loc.admin1) url.searchParams.set('il', loc.admin1); else url.searchParams.delete('il');
  if (loc.countryCode) url.searchParams.set('ulke', loc.countryCode); else url.searchParams.delete('ulke');
  history.replaceState(null, '', url);
  window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  loadAll({ ...loc }).then(refreshCityTemps);
}

$('btn-locate').addEventListener('click', () => {
  if (!navigator.geolocation) { toast('Bu tarayıcı konum paylaşmayı desteklemiyor.'); return; }
  const btn = $('btn-locate');
  btn.classList.add('is-spinning');
  navigator.geolocation.getCurrentPosition(async (pos) => {
    const { latitude: lat, longitude: lon } = pos.coords;
    const place = await reverseGeocode(lat, lon);
    btn.classList.remove('is-spinning');
    selectPlace({ ...place, lat, lon });
  }, (err) => {
    btn.classList.remove('is-spinning');
    toast(err.code === 1 ? 'Konum izni verilmedi. Şehri arama kutusundan seçebilirsiniz.' : 'Konum alınamadı. Şehri arama kutusundan seçin.');
  }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 });
});

$('btn-refresh').addEventListener('click', () => { if (state.loc && !state.loading) loadAll(state.loc, { silent: true }); });

/* ======================================================================
   Toast, sheet, segmented controls
   ====================================================================== */

let toastTimer = 0;
function toast(text, retry) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'alert');
  t.innerHTML = `<span>${esc(text)}</span>${retry ? '<button type="button">Tekrar dene</button>' : ''}`;
  if (retry) t.querySelector('button').addEventListener('click', () => { t.remove(); retry(); });
  document.body.appendChild(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 8000);
}

$('btn-method').addEventListener('click', (e) => sheet.show('Nasıl hesaplıyoruz', METHOD_HTML, e.currentTarget));

segmented($('snow-window'), ({ hours }) => { state.windowHours = Number(hours); if (state.d) renderSnow(); });
segmented($('chart-kind'), ({ kind }) => { state.chartKind = kind; if (state.d) renderChartCard(); });
segmented($('models-kind'), ({ kind }) => { state.modelsKind = kind; if (state.d) renderModels(); });

let resizeTimer = 0, lastChartW = 0;
new ResizeObserver(([entry]) => {
  const w = Math.round(entry.contentRect.width);
  if (w === lastChartW) return;   // height changes (text, address bar) never trigger a redraw
  lastChartW = w;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (state.d) { renderChartCard(); renderSnow(); } }, 120);
}).observe($('chart-card'));

/* ======================================================================
   15-minute refresh cycle
   ====================================================================== */

setInterval(() => {
  if (!state.loc || state.loading) return;
  if (document.hidden) return;
  if (Date.now() >= state.nextUpdate) loadAll(state.loc, { silent: true });
}, 30 * 1000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.loc && !state.loading && Date.now() >= state.nextUpdate) loadAll(state.loc, { silent: true });
});

/* ======================================================================
   Boot
   ====================================================================== */

function initialLocation() {
  const p = new URLSearchParams(location.search);
  const lat = Number(p.get('lat')), lon = Number(p.get('lon'));
  if (Number.isFinite(lat) && Number.isFinite(lon) && p.get('lat')) {
    return { name: p.get('ad') || 'Seçilen konum', admin1: p.get('il') || '', country: '', countryCode: p.get('ulke') || '', lat, lon };
  }
  try { const last = JSON.parse(localStorage.getItem(STORE_LAST)); if (last && isNum(last.lat)) return last; } catch { /* ignore */ }
  return DEFAULT_LOC;
}

renderCities();
loadAll(initialLocation()).then(refreshCityTemps);
