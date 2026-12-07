// Data layer: every source is fetched independently so one failure never blanks the page.
// Model ids verified against the Open-Meteo source (ForecastapiController.swift).

const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const ENSEMBLE = 'https://ensemble-api.open-meteo.com/v1/ensemble';
const GEOCODE = 'https://geocoding-api.open-meteo.com/v1/search';
const REVERSE = 'https://api.bigdatacloud.net/data/reverse-geocode-client';

/** Deterministic models. `weight` reflects published verification skill (ECMWF leads). */
export const MODELS = [
  { key: 'ecmwf', ids: ['ecmwf_ifs', 'ecmwf_ifs025'], label: 'ECMWF IFS', org: 'Avrupa Orta Vadeli Hava Tahminleri Merkezi', res: '9–25 km', weight: 1.35, core: true },
  { key: 'gfs', ids: ['gfs_seamless'], label: 'GFS', org: 'NOAA NCEP · ABD', res: '13–25 km (HRRR ile)', weight: 1.0, core: true },
  { key: 'icon', ids: ['icon_seamless'], label: 'ICON', org: 'DWD · Almanya', res: '2–13 km', weight: 1.15, core: true },
  { key: 'ukmo', ids: ['ukmo_seamless'], label: 'UKMO', org: 'Met Office · Birleşik Krallık', res: '2–10 km', weight: 1.15, core: true },
  { key: 'gem', ids: ['gem_seamless'], label: 'GEM', org: 'ECCC · Kanada', res: '2,5–15 km', weight: 0.9, core: true },
  { key: 'aifs', ids: ['ecmwf_aifs025_single'], label: 'ECMWF AIFS', org: 'ECMWF yapay zekâ modeli', res: '25 km', weight: 1.1 },
  { key: 'mf', ids: ['meteofrance_seamless'], label: 'Météo-France', org: 'ARPEGE / AROME · Fransa', res: '1,3–25 km', weight: 1.0 },
  { key: 'jma', ids: ['jma_seamless'], label: 'JMA', org: 'Japonya Meteoroloji Ajansı', res: '5–55 km', weight: 0.85 },
];

/** Ensemble systems. Each system gets equal-ish total weight, so 51 ECMWF members don't drown the rest. */
export const ENSEMBLES = [
  { key: 'ecmwf_ens', id: 'ecmwf_ifs025_ensemble', label: 'ECMWF ENS', members: 51, weight: 0.3 },
  { key: 'gefs', id: 'ncep_gefs_seamless', label: 'NOAA GEFS', members: 31, weight: 0.2 },
  { key: 'icon_eps', id: 'icon_seamless_eps', label: 'ICON-EPS', members: 40, weight: 0.2 },
  { key: 'geps', id: 'gem_global_ensemble', label: 'ECCC GEPS', members: 21, weight: 0.15 },
  { key: 'mogreps', id: 'ukmo_global_ensemble_20km', label: 'MOGREPS-G', members: 18, weight: 0.15 },
];

const HOURLY_DET = [
  'temperature_2m', 'relative_humidity_2m', 'dew_point_2m', 'apparent_temperature',
  'precipitation', 'rain', 'showers', 'snowfall', 'snow_depth', 'weather_code',
  'cloud_cover', 'pressure_msl', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m',
  'freezing_level_height', 'soil_temperature_0cm', 'visibility',
];
const HOURLY_ENS = ['temperature_2m', 'dew_point_2m', 'precipitation', 'snowfall'];

async function getJSON(url, { timeout = 15000, signal } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException('timeout', 'TimeoutError')), timeout);
  const onAbort = () => ctrl.abort(signal.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    let res;
    try { res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' }); }
    catch (e) { if (signal?.aborted) throw e; throw new Error(ctrl.signal.aborted ? 'Zaman aşımı' : 'Bağlantı kurulamadı'); }
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = null; }
    if (!res.ok || body?.error) {
      const err = new Error(res.status >= 400 && res.status < 500 ? 'Bu konum model kapsamı dışında' : 'Sunucu yanıt vermedi');
      err.detail = body?.reason;
      err.status = res.status;
      throw err;
    }
    if (body === null) throw new Error('Geçersiz yanıt');
    return body;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)).toString();

const PHOTON = 'https://photon.komoot.io/api/';

const foldTr = (s) => s.replace(/ı/g, 'i').replace(/İ/g, 'I').replace(/ş/g, 's').replace(/Ş/g, 'S')
  .replace(/ğ/g, 'g').replace(/Ğ/g, 'G').replace(/ü/g, 'u').replace(/Ü/g, 'U').replace(/ö/g, 'o').replace(/Ö/g, 'O')
  .replace(/ç/g, 'c').replace(/Ç/g, 'C');
const norm = (s) => foldTr((s || '').toLocaleLowerCase('tr-TR')).normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

function kmBetween(a, b) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function searchOpenMeteo(name, signal) {
  const data = await getJSON(`${GEOCODE}?${qs({ name, count: 10, language: 'tr', format: 'json' })}`, { signal, timeout: 8000 });
  return (data.results || []).map((r) => ({
    name: r.name,
    admin1: r.admin1 || '',
    admin2: r.admin2 || '',
    country: r.country || '',
    countryCode: r.country_code || '',
    lat: r.latitude,
    lon: r.longitude,
    elevation: r.elevation,
    timezone: r.timezone,
    population: r.population,
  }));
}

/** Photon (OpenStreetMap): finds districts, neighbourhoods and towns the GeoNames index misses. */
async function searchPhoton(name, signal) {
  const url = `${PHOTON}?${qs({ q: name, limit: 10, lat: 39.0, lon: 35.0, location_bias_scale: 0.2 })}`
    + ['city', 'district', 'locality', 'county'].map((l) => `&layer=${l}`).join('');
  const data = await getJSON(url, { signal, timeout: 8000 });
  return (data.features || []).map((f) => {
    const p = f.properties || {};
    const [lon, lat] = f.geometry?.coordinates || [];
    const label = p.name || p.city || p.county;
    // In Türkiye OSM stores the province as "state" and the district as "county" or the name itself.
    return {
      name: label,
      admin1: p.state || p.city || '',
      admin2: p.county && p.county !== label ? p.county : '',
      country: p.country || '',
      countryCode: (p.countrycode || '').toUpperCase(),
      lat, lon,
    };
  }).filter((r) => r.name && Number.isFinite(r.lat) && Number.isFinite(r.lon));
}

/**
 * Place search across two geocoders, also retrying Open-Meteo without Turkish letters
 * ("Avcılar" → "Avcilar"). Results are merged, de-duplicated within 3 km, exact matches first.
 */
export async function searchPlaces(name, signal) {
  const folded = foldTr(name);
  const jobs = [searchOpenMeteo(name, signal), searchPhoton(name, signal)];
  if (folded !== name) jobs.push(searchOpenMeteo(folded, signal));
  const settled = await Promise.allSettled(jobs);
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
  if (settled.every((r) => r.status === 'rejected')) throw settled[0].reason;

  const merged = [];
  for (const r of settled) {
    if (r.status !== 'fulfilled') continue;
    for (const p of r.value) {
      const dup = merged.find((m) => kmBetween(m, p) < 3 && (norm(m.name) === norm(p.name) || kmBetween(m, p) < 0.8));
      if (dup) { if (!dup.admin1 && p.admin1) dup.admin1 = p.admin1; if (!Number.isFinite(dup.elevation) && Number.isFinite(p.elevation)) dup.elevation = p.elevation; continue; }
      merged.push({ ...p });
    }
  }
  const q = norm(name);
  const rank = (p) => (norm(p.name) === q ? 0 : norm(p.name).startsWith(q) ? 1 : 2) + (p.countryCode === 'TR' ? 0 : 0.5);
  return merged.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).slice(0, 10).map((x) => x.p);
}

/** Best-effort place name for GPS coordinates. Falls back to coordinates if unavailable. */
export async function reverseGeocode(lat, lon) {
  try {
    const d = await getJSON(`${REVERSE}?${qs({ latitude: lat, longitude: lon, localityLanguage: 'tr' })}`, { timeout: 6000 });
    return {
      name: d.city || d.locality || d.principalSubdivision || 'Konumum',
      admin1: d.principalSubdivision || '',
      country: d.countryName || '',
      countryCode: d.countryCode || '',
    };
  } catch {
    return { name: 'Konumum', admin1: '', country: '', countryCode: '' };
  }
}

/** Current conditions (15-minute resolution), 15-minute nowcast, daily astronomy, best-match hourly. */
export async function fetchBase(loc, signal) {
  const url = `${FORECAST}?${qs({
    latitude: loc.lat, longitude: loc.lon, timezone: 'auto',
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,rain,snowfall,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m',
    minutely_15: 'precipitation,snowfall,temperature_2m',
    forecast_minutely_15: 24,
    hourly: 'weather_code,is_day,uv_index,visibility,snow_depth',
    daily: 'sunrise,sunset,uv_index_max,daylight_duration',
    forecast_days: 10,
  })}`;
  return getJSON(url, { signal });
}

/** One deterministic model. Tries the model's ids in order (e.g. ECMWF 9 km, then 25 km). */
export async function fetchModel(loc, model, signal) {
  let lastErr;
  for (const id of model.ids) {
    try {
      const data = await getJSON(`${FORECAST}?${qs({
        latitude: loc.lat, longitude: loc.lon, timezone: 'auto',
        hourly: HOURLY_DET.join(','), models: id, forecast_days: 10,
      })}`, { signal });
      const h = data.hourly || {};
      const hasData = Array.isArray(h.temperature_2m) && h.temperature_2m.some((v) => v !== null);
      if (!hasData) { lastErr = new Error('Bu konum için veri yok'); continue; }
      return { id, data };
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
    }
  }
  throw lastErr || new Error('Veri yok');
}

/** One ensemble system → { time[], members: [{ temperature_2m[], ... }] } */
export async function fetchEnsemble(loc, ens, signal) {
  const data = await getJSON(`${ENSEMBLE}?${qs({
    latitude: loc.lat, longitude: loc.lon, timezone: 'auto',
    hourly: HOURLY_ENS.join(','), models: ens.id, forecast_days: 7,
  })}`, { signal, timeout: 25000 });
  const h = data.hourly || {};
  const byMember = new Map();
  for (const [key, arr] of Object.entries(h)) {
    if (key === 'time' || !Array.isArray(arr)) continue;
    const m = key.match(/^(.*?)(?:_member(\d+))?$/);
    const variable = m[1];
    if (!HOURLY_ENS.includes(variable)) continue;
    const idx = m[2] ? Number(m[2]) : 0; // 0 = control run
    if (!byMember.has(idx)) byMember.set(idx, {});
    byMember.get(idx)[variable] = arr;
  }
  const members = [...byMember.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v)
    .filter((m) => Array.isArray(m.temperature_2m) && Array.isArray(m.precipitation) && m.temperature_2m.some((x) => x !== null));
  if (!members.length) throw new Error('Bu konum için ensemble verisi yok');
  return { time: h.time, members, utcOffset: data.utc_offset_seconds };
}
