// Snow science. Every step here is documented in the "Nasıl hesaplıyoruz" sheet.
//
// 1. Precipitation type   → wet-bulb temperature (Stull 2011) + freezing level above ground
//                            + the model's own snow/rain split, blended.
// 2. Snow amount           → liquid precipitation × snow-to-liquid ratio (SLR) that depends
//                            on temperature (Kuchera-style curve, colder = fluffier).
// 3. Ground retention      → how much of the falling snow survives first contact, from
//                            ground/soil temperature and snowfall rate.
// 4. Snowpack evolution    → hourly melt (degree-hour + rain-on-snow + warm ground) and
//                            settling (fresh snow compacts ~8–10 % a day).
// 5. Probability           → the same model run on every ensemble member (~160), weighted
//                            per system; probabilities are member fractions.

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const logistic = (x) => 1 / (1 + Math.exp(-x));

/** Relative humidity (%) from temperature and dew point (Magnus). */
export function rhFromDew(t, td) {
  if (!isNum(t) || !isNum(td)) return null;
  const a = 17.625, b = 243.04;
  return clamp(100 * Math.exp((a * td) / (b + td) - (a * t) / (b + t)), 1, 100);
}

/** Wet-bulb temperature (°C), Stull 2011. Valid for RH 5–99 %, T −20…50 °C. */
export function wetBulb(t, rh) {
  if (!isNum(t) || !isNum(rh)) return t;
  const r = clamp(rh, 5, 99);
  return t * Math.atan(0.151977 * Math.sqrt(r + 8.313659))
    + Math.atan(t + r) - Math.atan(r - 1.676331)
    + 0.00391838 * Math.pow(r, 1.5) * Math.atan(0.023101 * r)
    - 4.686035;
}

/**
 * Fraction (0–1) of precipitation that reaches the ground as snow.
 * 50 % point at wet-bulb ≈ 1.1 °C, which matches surface rain/snow climatology.
 */
export function snowFraction({ t, rh, freezingLevel, elevation, precip, modelSnowfall }) {
  if (!isNum(t)) return 0;
  const tw = wetBulb(t, isNum(rh) ? rh : 85);
  let frac = logistic(-(tw - 1.1) / 0.38);

  if (isNum(freezingLevel) && isNum(elevation)) {
    // Snow survives roughly 250–300 m below the 0 °C level.
    const margin = freezingLevel - elevation;
    const fl = logistic(-(margin - 280) / 110);
    frac = 0.65 * frac + 0.35 * fl;
  }
  if (isNum(modelSnowfall) && isNum(precip) && precip >= 0.1) {
    // Open-Meteo's snowfall is water equivalent × 7 (cm per mm), so this recovers the model's split.
    const modelFrac = clamp(modelSnowfall / (precip * 0.7), 0, 1);
    frac = 0.55 * frac + 0.45 * modelFrac;
  }
  if (t >= 5) frac = 0;
  return clamp(frac, 0, 1);
}

/** Snow-to-liquid ratio by 2 m temperature (piecewise linear, Kuchera-like). */
const SLR_POINTS = [[3, 5], [1, 7], [0, 9], [-2, 10.5], [-5, 13], [-8, 15.5], [-12, 17], [-18, 15], [-25, 13]];
export function snowToLiquid(t) {
  if (!isNum(t)) return 10;
  if (t >= SLR_POINTS[0][0]) return SLR_POINTS[0][1];
  for (let i = 1; i < SLR_POINTS.length; i++) {
    const [t1, r1] = SLR_POINTS[i - 1];
    const [t2, r2] = SLR_POINTS[i];
    if (t >= t2) return r1 + ((t - t1) / (t2 - t1)) * (r2 - r1);
  }
  return SLR_POINTS[SLR_POINTS.length - 1][1];
}

/**
 * Run the snowpack model over a series.
 * @param {object} s  arrays: temp, rh|dew, precip, snowfall?, freezing?, soilT?, cloud?, hour (0–23)
 * @param {object} o  { elevation, initialDepth (cm), start, end }
 */
export function runSnowModel(s, o = {}) {
  const n = s.temp.length;
  const start = o.start ?? 0;
  const end = Math.min(o.end ?? n, n);
  const newSnow = new Array(n).fill(0);
  const depth = new Array(n).fill(null);
  const frac = new Array(n).fill(0);
  let d = isNum(o.initialDepth) ? o.initialDepth : 0;
  let groundT = null; // smoothed ground temperature estimate when soil data is missing

  for (let i = start; i < end; i++) {
    const t = s.temp[i];
    if (!isNum(t)) { depth[i] = d; continue; }
    const rh = s.rh ? s.rh[i] : rhFromDew(t, s.dew ? s.dew[i] : null);
    const p = isNum(s.precip[i]) ? Math.max(0, s.precip[i]) : 0;

    // --- precipitation type & fresh snow (cm)
    const f = p > 0 ? snowFraction({
      t, rh, precip: p,
      freezingLevel: s.freezing ? s.freezing[i] : null,
      elevation: o.elevation,
      modelSnowfall: s.snowfall ? s.snowfall[i] : null,
    }) : 0;
    frac[i] = f;
    const fresh = (p * f * snowToLiquid(t)) / 10;
    newSnow[i] = fresh;

    // --- ground temperature: soil data if present, else a lagged blend of air temperature
    const soil = s.soilT ? s.soilT[i] : null;
    if (isNum(soil)) groundT = soil;
    else groundT = groundT === null ? t + 1.5 : groundT + (t + 1 - groundT) * 0.12;
    if (d > 2) groundT = Math.min(groundT, 0.5); // an existing snowpack insulates & keeps the surface at ~0 °C

    // --- retention: share of fresh snow that survives contact with the ground
    let retain = logistic(-(groundT - 0.8) / 0.55);
    const rate = fresh; // cm/h
    retain = retain + (1 - retain) * Math.min(1, rate / 2.5) * 0.8; // heavy rates overwhelm warm ground
    if (t >= 2) retain *= 0.45;
    if (d > 0.5) retain = Math.max(retain, logistic(-(t - 1.2) / 0.5)); // snow on snow sticks easily

    // --- melt (cm of pack per hour)
    let melt = 0;
    if (t > 0) melt += 0.12 * t;                                  // degree-hour melt of fresh pack
    const hour = s.hour ? s.hour[i] : 12;
    const cloud = s.cloud && isNum(s.cloud[i]) ? s.cloud[i] : 70;
    if (hour >= 10 && hour <= 15) melt += 0.07 * (1 - cloud / 100) * (t > -4 ? 1 : 0.3); // midday sun
    melt += p * (1 - f) * 0.12;                                   // rain-on-snow
    if (isNum(soil) && soil > 0 && d > 0) melt += 0.03 * soil;     // warm ground from below

    // --- settle & update
    d = d * (d > 0 ? 0.9965 : 1) + fresh * retain - melt;
    if (d < 0.05) d = 0;
    depth[i] = d;
  }
  return { newSnow, depth, frac };
}

const sum = (a, s, e) => { let x = 0; for (let i = s; i < e; i++) x += a[i] || 0; return x; };
const max = (a, s, e) => { let m = 0, at = -1; for (let i = s; i < e; i++) if (isNum(a[i]) && a[i] > m) { m = a[i]; at = i; } return { m, at }; };

/** Weighted percentile; values & weights arrays. */
export function wPercentile(values, weights, p) {
  const idx = values.map((v, i) => i).filter((i) => isNum(values[i])).sort((a, b) => values[a] - values[b]);
  if (!idx.length) return null;
  const total = idx.reduce((s, i) => s + weights[i], 0);
  let acc = 0;
  for (const i of idx) {
    acc += weights[i];
    if (acc / total >= p) return values[i];
  }
  return values[idx[idx.length - 1]];
}

/**
 * Run all ensemble members through the snow model.
 * ensembles: [{ meta, time[], members[] }], axis: master time array, startIdx: "now" on axis.
 */
export function analyseEnsembles(ensembles, { axis, startIdx, elevation, initialDepth }) {
  const runs = [];
  const systems = [];
  const totalW = ensembles.reduce((s, e) => s + e.meta.weight, 0) || 1;
  const axisIndex = new Map(axis.map((t, i) => [t, i]));

  for (const e of ensembles) {
    const off = axisIndex.get(e.time[0]);
    if (off === undefined) continue;
    const memberW = e.meta.weight / totalW / e.members.length;
    const hour = e.time.map((t) => Number(t.slice(11, 13)));
    const localStart = Math.max(0, startIdx - off);
    for (const m of e.members) {
      const res = runSnowModel({
        temp: m.temperature_2m, dew: m.dew_point_2m, precip: m.precipitation, snowfall: m.snowfall, hour,
      }, { elevation, initialDepth, start: localStart });
      runs.push({ system: e.meta.key, offset: off, weight: memberW, precip: m.precipitation, temp: m.temperature_2m, ...res });
    }
    systems.push({ key: e.meta.key, label: e.meta.label, members: e.members.length, offset: off, length: e.time.length });
  }
  return { runs, systems };
}

/** Summaries over an axis window [s, e) for the ensemble run set. */
export function summariseEnsembleWindow(ens, s, e, initialDepth = 0) {
  if (!ens || !ens.runs.length) return null;
  const totals = [], peaks = [], gains = [], weights = [];
  let wSnow = 0, wStick = 0, wPrecip = 0, wAll = 0;
  for (const r of ens.runs) {
    const ls = Math.max(0, s - r.offset), le = Math.min(r.temp.length, e - r.offset);
    if (le <= ls) continue;
    const total = sum(r.newSnow, ls, le);
    const peak = max(r.depth, ls, le).m;
    const gain = Math.max(0, peak - initialDepth);
    const pr = sum(r.precip, ls, le);
    totals.push(total); peaks.push(peak); gains.push(gain); weights.push(r.weight);
    wAll += r.weight;
    if (total >= 0.5) wSnow += r.weight;
    if (gain >= 1) wStick += r.weight;
    if (pr >= 0.2) wPrecip += r.weight;
  }
  if (!wAll) return null;
  return {
    members: totals.length,
    pSnow: wSnow / wAll,
    pStick: wStick / wAll,
    pPrecip: wPrecip / wAll,
    total: { p10: wPercentile(totals, weights, 0.1), p50: wPercentile(totals, weights, 0.5), p90: wPercentile(totals, weights, 0.9) },
    peak: { p10: wPercentile(peaks, weights, 0.1), p50: wPercentile(peaks, weights, 0.5), p90: wPercentile(peaks, weights, 0.9) },
    gain: { p50: wPercentile(gains, weights, 0.5), p90: wPercentile(gains, weights, 0.9) },
  };
}

/** Hour-by-hour ensemble statistics on the axis: precip probability, temp & depth percentiles. */
export function ensembleHourly(ens, axisLen) {
  const out = {
    pPrecip: new Array(axisLen).fill(null), pSnow: new Array(axisLen).fill(null),
    t10: new Array(axisLen).fill(null), t25: new Array(axisLen).fill(null), t50: new Array(axisLen).fill(null), t75: new Array(axisLen).fill(null), t90: new Array(axisLen).fill(null),
    d10: new Array(axisLen).fill(null), d50: new Array(axisLen).fill(null), d90: new Array(axisLen).fill(null),
    p50: new Array(axisLen).fill(null), p90: new Array(axisLen).fill(null),
  };
  if (!ens || !ens.runs.length) return out;
  for (let i = 0; i < axisLen; i++) {
    const tv = [], dv = [], pv = [], w = [], wd = [], dvv = [];
    let wp = 0, ws = 0, wa = 0;
    for (const r of ens.runs) {
      const j = i - r.offset;
      if (j < 0 || j >= r.temp.length || !isNum(r.temp[j])) continue;
      tv.push(r.temp[j]); pv.push(r.precip[j] ?? 0); w.push(r.weight);
      if (r.depth[j] !== null) { dvv.push(r.depth[j]); wd.push(r.weight); }
      wa += r.weight;
      if ((r.precip[j] ?? 0) >= 0.1) wp += r.weight;
      if (r.newSnow[j] >= 0.1) ws += r.weight;
    }
    if (!wa) continue;
    out.pPrecip[i] = wp / wa; out.pSnow[i] = ws / wa;
    out.t10[i] = wPercentile(tv, w, 0.1); out.t25[i] = wPercentile(tv, w, 0.25); out.t50[i] = wPercentile(tv, w, 0.5);
    out.t75[i] = wPercentile(tv, w, 0.75); out.t90[i] = wPercentile(tv, w, 0.9);
    out.p50[i] = wPercentile(pv, w, 0.5); out.p90[i] = wPercentile(pv, w, 0.9);
    if (dvv.length) { out.d10[i] = wPercentile(dvv, wd, 0.1); out.d50[i] = wPercentile(dvv, wd, 0.5); out.d90[i] = wPercentile(dvv, wd, 0.9); }
    void dv;
  }
  return out;
}

/** Weighted multi-model consensus for one variable, plus spread (weighted std). */
export function consensus(models, variable, axisLen) {
  const mean = new Array(axisLen).fill(null);
  const spread = new Array(axisLen).fill(null);
  for (let i = 0; i < axisLen; i++) {
    let ws = 0, s = 0;
    const vals = [];
    for (const m of models) {
      const v = m.series[variable]?.[i];
      if (!isNum(v)) continue;
      ws += m.meta.weight; s += v * m.meta.weight; vals.push([v, m.meta.weight]);
    }
    if (!ws) continue;
    const mu = s / ws;
    mean[i] = mu;
    spread[i] = Math.sqrt(vals.reduce((a, [v, w]) => a + w * (v - mu) ** 2, 0) / ws);
  }
  return { mean, spread };
}

/** Condition family for icons/sky from consensus values. */
export function condition({ precip, snowFrac, cloud, code, isDay, visibility }) {
  const day = isDay ? 'day' : 'night';
  if (isNum(code) && code >= 95) return { icon: 'thunder', sky: `storm-${day}`, text: 'Gök gürültülü sağanak' };
  if (isNum(precip) && precip >= 0.1) {
    const heavy = precip >= 2.5;
    if (snowFrac >= 0.7) return heavy ? { icon: 'heavy-snow', sky: `snow-${day}`, text: 'Yoğun kar' } : { icon: 'snow', sky: `snow-${day}`, text: precip < 0.5 ? 'Hafif kar' : 'Kar' };
    if (snowFrac >= 0.3) return { icon: 'sleet', sky: `snow-${day}`, text: 'Karla karışık yağmur' };
    if (precip < 0.4) return { icon: 'drizzle', sky: `rain-${day}`, text: 'Çisenti' };
    return heavy ? { icon: 'heavy-rain', sky: `rain-${day}`, text: 'Kuvvetli yağmur' } : { icon: 'rain', sky: `rain-${day}`, text: 'Yağmur' };
  }
  if (isNum(visibility) && visibility < 1000) return { icon: 'fog', sky: `fog-${day}`, text: 'Sis' };
  if (isNum(code) && (code === 45 || code === 48)) return { icon: 'fog', sky: `fog-${day}`, text: 'Sis' };
  const c = isNum(cloud) ? cloud : 0;
  if (c < 20) return { icon: `clear-${day}`, sky: `clear-${day}`, text: isDay ? 'Güneşli' : 'Açık' };
  if (c < 60) return { icon: `partly-${day}`, sky: `partly-${day}`, text: 'Parçalı bulutlu' };
  if (c < 88) return { icon: 'cloudy', sky: `cloudy-${day}`, text: 'Çok bulutlu' };
  return { icon: 'cloudy', sky: `cloudy-${day}`, text: 'Kapalı' };
}

export { isNum, clamp, sum, max };
