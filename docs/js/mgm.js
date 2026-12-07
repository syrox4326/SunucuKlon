// Meteoroloji Genel Müdürlüğü (MGM): official Turkish observations and forecasts.
// MGM's service has no public CORS policy for third-party sites, so the request is tried
// directly first, then through public CORS relays. The UI always says which path worked.

const BASE = 'https://servis.mgm.gov.tr/web';
const RELAYS = [
  (u) => u,
  (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
  (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
];

/** MGM weather phenomenon codes → Turkish text + our condition family. */
export const HADISE = {
  A: ['Açık', 'clear'], AB: ['Az bulutlu', 'partly'], PB: ['Parçalı bulutlu', 'partly'], CB: ['Çok bulutlu', 'cloudy'],
  HY: ['Hafif yağmurlu', 'rain'], Y: ['Yağmurlu', 'rain'], KY: ['Kuvvetli yağmurlu', 'rain'],
  KKY: ['Karla karışık yağmurlu', 'sleet'], HKY: ['Hafif kar yağışlı', 'snow'], K: ['Kar yağışlı', 'snow'], YKY: ['Yoğun kar yağışlı', 'snow'],
  HSY: ['Hafif sağanak yağışlı', 'rain'], SY: ['Sağanak yağışlı', 'rain'], KSY: ['Kuvvetli sağanak yağışlı', 'rain'], MSY: ['Mevzi sağanak yağışlı', 'rain'],
  DY: ['Dolu', 'storm'], GSY: ['Gök gürültülü sağanak yağışlı', 'storm'], KGSY: ['Kuvvetli gök gürültülü sağanak yağışlı', 'storm'],
  SIS: ['Sisli', 'fog'], PUS: ['Puslu', 'fog'], DMN: ['Dumanlı', 'fog'], KF: ['Toz veya kum fırtınası', 'cloudy'],
  R: ['Rüzgârlı', 'partly'], GKR: ['Güneyli kuvvetli rüzgâr', 'partly'], KKR: ['Kuzeyli kuvvetli rüzgâr', 'partly'],
  SCK: ['Sıcak', 'clear'], SGK: ['Soğuk', 'clear'], HHY: ['Yağışlı', 'rain'],
};
export const isSnowHadise = (c) => ['KKY', 'HKY', 'K', 'YKY'].includes(c);

async function getVia(url, timeout = 9000) {
  let lastErr;
  for (let i = 0; i < RELAYS.length; i++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(RELAYS[i](url), { signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return { data, via: i === 0 ? 'doğrudan' : 'aktarıcı' };
    } catch (e) {
      lastErr = e;
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr || new Error('Erişilemedi');
}

const trUpper = (s) => (s || '').toLocaleUpperCase('tr-TR');
const sameName = (a, b) => trUpper(a).replace(/\s+/g, '') === trUpper(b).replace(/\s+/g, '');

/** Only meaningful inside Türkiye. Returns null outside. */
export async function fetchMGM(loc) {
  if (loc.countryCode && loc.countryCode.toUpperCase() !== 'TR') return null;
  const province = loc.admin1 || loc.name;
  // District first (finer), then the province centre.
  const attempts = [];
  if (loc.name && !sameName(loc.name, province)) attempts.push(`${BASE}/merkezler?il=${encodeURIComponent(province)}&ilce=${encodeURIComponent(loc.name)}`);
  attempts.push(`${BASE}/merkezler?il=${encodeURIComponent(province)}`);

  let centre = null, via = '';
  for (const url of attempts) {
    try {
      const r = await getVia(url);
      const list = Array.isArray(r.data) ? r.data : [r.data];
      centre = list.find((c) => c && c.merkezId) || null;
      via = r.via;
      if (centre) break;
    } catch { /* try next */ }
  }
  if (!centre) throw new Error('MGM istasyonu bulunamadı veya servis erişime kapalı');

  const [obs, daily, hourly] = await Promise.allSettled([
    getVia(`${BASE}/sondurumlar?merkezid=${centre.merkezId}`),
    centre.gunlukTahminIstNo ? getVia(`${BASE}/tahminler/gunluk?istno=${centre.gunlukTahminIstNo}`) : Promise.reject(new Error('yok')),
    centre.saatlikTahminIstNo ? getVia(`${BASE}/tahminler/saatlik?istno=${centre.saatlikTahminIstNo}`) : Promise.reject(new Error('yok')),
  ]);

  const out = {
    via,
    station: `${centre.ilce && centre.ilce !== centre.il ? `${centre.ilce}, ` : ''}${centre.il}`,
    elevation: centre.yukseklik,
    observation: null,
    days: [],
    hours: [],
  };

  if (obs.status === 'fulfilled') {
    const o = (Array.isArray(obs.value.data) ? obs.value.data[0] : obs.value.data) || null;
    if (o && o.sicaklik !== undefined && o.sicaklik > -9999) {
      out.observation = {
        time: o.veriZamani,
        temp: o.sicaklik,
        code: o.hadiseKodu,
        humidity: o.nem,
        wind: o.ruzgarHiz,
        pressure: o.denizeIndirgenmisBasinc,
        snowDepth: o.karYukseklik > 0 ? o.karYukseklik : 0,
      };
    }
  }
  if (daily.status === 'fulfilled') {
    const d = Array.isArray(daily.value.data) ? daily.value.data[0] : daily.value.data;
    if (d) {
      for (let i = 1; i <= 5; i++) {
        const date = d[`tarihGun${i}`];
        if (!date) continue;
        out.days.push({
          date: String(date).slice(0, 10),
          min: d[`enDusukGun${i}`],
          max: d[`enYuksekGun${i}`],
          code: d[`hadiseGun${i}`],
          wind: d[`ruzgarHizGun${i}`],
        });
      }
    }
  }
  if (hourly.status === 'fulfilled') {
    const h = Array.isArray(hourly.value.data) ? hourly.value.data[0] : hourly.value.data;
    for (const t of h?.tahmin || []) {
      out.hours.push({ time: t.tarih, temp: t.sicaklik, code: t.hadise, wind: t.ruzgarHizi, gust: t.maksimumRuzgarHizi });
    }
  }
  return out;
}
