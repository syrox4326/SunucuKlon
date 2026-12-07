// Shared formatters. Views never format numbers or dates by hand.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const DAYS = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
const DAYS_SHORT = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];
const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const DIRS = ['K', 'KKD', 'KD', 'DKD', 'D', 'DGD', 'GD', 'GGD', 'G', 'GGB', 'GB', 'BGB', 'B', 'BKB', 'KB', 'KKB'];
const DIRS_LONG = ['kuzey', 'kuzey-kuzeydoğu', 'kuzeydoğu', 'doğu-kuzeydoğu', 'doğu', 'doğu-güneydoğu', 'güneydoğu', 'güney-güneydoğu', 'güney', 'güney-güneybatı', 'güneybatı', 'batı-güneybatı', 'batı', 'batı-kuzeybatı', 'kuzeybatı', 'kuzey-kuzeybatı'];

// Typographic minus (U+2212) instead of a hyphen, as Apple's type guidelines require for numerals.
const minus = (str) => str.replace(/^-/, '\u2212');
const _nf0 = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 0 });
const _nf1 = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1, minimumFractionDigits: 0 });
const nf0 = { format: (v) => minus(_nf0.format(v)) };
const nf1 = { format: (v) => minus(_nf1.format(v)) };

export const fmt = {
  temp: (v) => (isNum(v) ? `${nf0.format(Math.round(v) === 0 ? 0 : Math.round(v))}°` : '–'),
  num0: (v) => (isNum(v) ? nf0.format(Math.round(v)) : '–'),
  num1: (v) => (isNum(v) ? nf1.format(Math.round(v * 10) / 10) : '–'),
  /** cm with sensible precision: <1 cm shown as "<1" */
  cm: (v) => (!isNum(v) ? '–' : v < 0.5 ? '0' : v < 1 ? '<1' : nf0.format(Math.round(v))),
  cmRange: (a, b) => {
    const lo = isNum(a) ? Math.round(a) : 0, hi = isNum(b) ? Math.round(b) : 0;
    if (hi < 1) return '0';
    if (lo === hi || hi - lo < 1) return `${fmt.cm(b)}`;
    return `${lo < 1 ? '<1' : lo}–${hi}`;
  },
  mm: (v) => (isNum(v) ? (v > 0 && v < 0.1 ? '<0,1' : nf1.format(Math.round(v * 10) / 10)) : '–'),
  pct: (p) => (isNum(p) ? `%${nf0.format(Math.round(p * 100))}` : '–'),
  /** Rounded to 10 % steps for glanceable probabilities (as forecasters publish them) */
  pop: (p) => (isNum(p) ? `%${Math.round(p * 10) * 10}` : ''),
  dir: (deg) => (isNum(deg) ? DIRS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16] : '–'),
  dirLong: (deg) => (isNum(deg) ? DIRS_LONG[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16] : ''),
  hour: (iso) => iso.slice(11, 13),
  time: (iso) => iso.slice(11, 16),
  dayName: (iso, todayIso) => {
    if (todayIso && iso.slice(0, 10) === todayIso.slice(0, 10)) return 'Bugün';
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
    return DAYS[new Date(y, m - 1, d).getDay()];
  },
  dayShort: (iso, todayIso) => {
    if (todayIso && iso.slice(0, 10) === todayIso.slice(0, 10)) return 'Bugün';
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
    return DAYS_SHORT[new Date(y, m - 1, d).getDay()];
  },
  dateLong: (iso) => {
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
    return `${d} ${MONTHS[m - 1]} ${DAYS[new Date(y, m - 1, d).getDay()]}`;
  },
  /** "Salı 21:00" or "bu gece 03:00" relative to the location's now */
  when: (iso, nowIso) => {
    const day = iso.slice(0, 10), today = nowIso.slice(0, 10);
    const h = Number(iso.slice(11, 13));
    const part = h < 6 ? 'gece' : h < 12 ? 'sabah' : h < 18 ? 'öğleden sonra' : 'akşam';
    const [y, m, d] = today.split('-').map(Number);
    const tomorrow = new Date(y, m - 1, d + 1);
    const tIso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
    if (day === today) return h < 6 ? `bu gece ${iso.slice(11, 16)}` : `bugün ${part} ${iso.slice(11, 16)}`;
    if (day === tIso) return `yarın ${part} ${iso.slice(11, 16)}`;
    return `${fmt.dayName(iso)} ${part} ${iso.slice(11, 16)}`;
  },
  ago: (ms) => {
    const s = Math.round((Date.now() - ms) / 1000);
    if (s < 45) return 'az önce';
    const m = Math.round(s / 60);
    if (m < 60) return `${m} dk önce`;
    return `${Math.round(m / 60)} sa önce`;
  },
  clock: (ms) => new Date(ms).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }),
};

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Location-local "now" as an ISO hour string ("2026-12-07T14:00"). */
export function localNowIso(utcOffsetSeconds) {
  const d = new Date(Date.now() + utcOffsetSeconds * 1000);
  return d.toISOString().slice(0, 16);
}

/** Temperature → colour stop, for the daily range bars. */
export function tempColor(t) {
  const stops = [[-15, [106, 160, 255]], [-5, [106, 196, 255]], [3, [120, 220, 220]], [10, [158, 228, 147]], [18, [255, 214, 10]], [27, [255, 159, 10]], [35, [255, 105, 97]]];
  if (t <= stops[0][0]) return `rgb(${stops[0][1]})`;
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t1, c1] = stops[i - 1], [t2, c2] = stops[i];
      const k = (t - t1) / (t2 - t1);
      return `rgb(${c1.map((v, j) => Math.round(v + (c2[j] - v) * k)).join(',')})`;
    }
  }
  return `rgb(${stops[stops.length - 1][1]})`;
}
