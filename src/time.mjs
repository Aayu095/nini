// Rolling-midnight engine. All maths is real IANA timezone maths via Intl —
// no hardcoded offsets for people, no fake countdowns.

export function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; }
  catch { return false; }
}

export function listTimeZones() {
  try { return Intl.supportedValuesOf('timeZone'); }
  catch { return ['UTC', 'Asia/Kolkata', 'Europe/London', 'America/New_York', 'Pacific/Auckland']; }
}

const dtfCache = new Map();
function dtf(tz) {
  if (!dtfCache.has(tz)) {
    dtfCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return dtfCache.get(tz);
}

// Wall-clock parts of an instant in a timezone.
export function localParts(tz, date = new Date()) {
  const p = Object.fromEntries(dtf(tz).formatToParts(date).map(x => [x.type, x.value]));
  return {
    year: +p.year, month: +p.month, day: +p.day,
    hour: +p.hour % 24, minute: +p.minute, second: +p.second,
  };
}

// Offset (minutes east of UTC) of a timezone at an instant.
export function offsetMinutes(tz, date = new Date()) {
  const p = localParts(tz, date);
  const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUTC - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

// The UTC instant of local midnight (00:00) on a given local date in tz.
// Iterates because the offset itself depends on the instant (DST edges).
export function zonedMidnightUTC(tz, year, month, day) {
  let guess = Date.UTC(year, month - 1, day);
  for (let i = 0; i < 3; i++) {
    const off = offsetMinutes(tz, new Date(guess));
    const next = Date.UTC(year, month - 1, day) - off * 60000;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

function addDays(year, month, day, n) {
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

// Next local midnight strictly after `from` in tz.
export function nextLocalMidnight(tz, from = new Date()) {
  const p = localParts(tz, from);
  let cand = zonedMidnightUTC(tz, p.year, p.month, p.day);
  if (cand.getTime() <= from.getTime()) {
    const t = addDays(p.year, p.month, p.day, 1);
    cand = zonedMidnightUTC(tz, t.year, t.month, t.day);
  }
  return cand;
}

// Next delivery instant for a person: local midnight at the START of their
// occasion date in their timezone. occasion: 'MM-DD' (annual) or 'YYYY-MM-DD'.
export function nextOccasionMidnight(tz, occasion, from = new Date()) {
  if (!occasion) return nextLocalMidnight(tz, from);
  const annual = /^(\d{2})-(\d{2})$/.exec(occasion);
  const once = /^(\d{4})-(\d{2})-(\d{2})$/.exec(occasion);
  if (once) return zonedMidnightUTC(tz, +once[1], +once[2], +once[3]);
  if (!annual) return nextLocalMidnight(tz, from);
  const month = +annual[1], day = +annual[2];
  const here = localParts(tz, from);
  for (const year of [here.year - 1, here.year, here.year + 1]) {
    // Feb 29 occasions land on Feb 28 in common years rather than vanishing.
    const d = (month === 2 && day === 29 && new Date(Date.UTC(year, 1, 29)).getUTCMonth() !== 1) ? 28 : day;
    const cand = zonedMidnightUTC(tz, year, month, d);
    if (cand.getTime() > from.getTime()) return cand;
  }
  return nextLocalMidnight(tz, from);
}

export function formatInZone(tz, date) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, weekday: 'short', day: 'numeric', month: 'short',
    hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(date);
}

export function offsetLabel(minutes) {
  const sign = minutes < 0 ? '−' : '+';
  const a = Math.abs(minutes);
  const h = Math.floor(a / 60), m = a % 60;
  return `UTC${sign}${h}${m ? ':' + String(m).padStart(2, '0') : ''}`;
}

// The 37 rolling midnights: every UTC offset step Earth actually uses for a
// New Year, first (Kiribati) to last (Baker Island), with a representative place.
export const MIDNIGHT_OFFSETS = [
  [840, 'Kiritimati, Kiribati'], [825, 'Chatham Islands'], [780, 'Apia, Samoa'],
  [720, 'Auckland'], [660, 'Nouméa'],
  [630, 'Lord Howe Island'], [600, 'Sydney'], [570, 'Adelaide'],
  [540, 'Tokyo'], [525, 'Eucla'], [480, 'Singapore'], [420, 'Bangkok'],
  [390, 'Yangon'], [360, 'Dhaka'], [345, 'Kathmandu'], [330, 'Meerut, India'],
  [300, 'Karachi'], [270, 'Kabul'], [240, 'Dubai'], [210, 'Tehran'],
  [180, 'Nairobi'], [120, 'Cairo'], [60, 'Berlin'], [0, 'London'],
  [-60, 'Azores'], [-120, 'Fernando de Noronha'], [-180, 'São Paulo'],
  [-210, "St. John's"], [-240, 'Halifax'], [-300, 'New York'],
  [-360, 'Chicago'], [-420, 'Denver'], [-480, 'Los Angeles'],
  [-540, 'Anchorage'], [-600, 'Honolulu'], [-660, 'Pago Pago'],
  [-720, 'Baker Island'],
].map(([minutes, place]) => ({ minutes, place, label: offsetLabel(minutes) }));

// When each of the 37 midnights next happens, relative to `from`.
export function midnightTimeline(from = new Date()) {
  const utcMidnight = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  return MIDNIGHT_OFFSETS.map(o => {
    let t = utcMidnight - o.minutes * 60000;
    while (t <= from.getTime()) t += 86400000;
    while (t - 86400000 > from.getTime()) t -= 86400000;
    // Label from the representative zone's actual offset at that instant
    // (DST), not the nominal step: Auckland is UTC+13 in January.
    const tz = MIDNIGHT_ZONES[o.minutes];
    const actualOffsetMinutes = tz ? offsetMinutes(tz, new Date(t)) : o.minutes;
    return { ...o, timezone: tz, actualOffsetMinutes,
      label: offsetLabel(actualOffsetMinutes),
      at: new Date(t).toISOString(), inMs: t - from.getTime() };
  }).sort((a, b) => a.inMs - b.inMs);
}

// Representative IANA zone per offset step, so a given year's timeline uses
// real zone rules (DST, date-line moves) instead of frozen offset maths.
export const MIDNIGHT_ZONES = {
  840: 'Pacific/Kiritimati', 825: 'Pacific/Chatham', 780: 'Pacific/Apia',
  720: 'Pacific/Auckland', 660: 'Pacific/Noumea', 630: 'Australia/Lord_Howe',
  600: 'Australia/Sydney', 570: 'Australia/Adelaide', 540: 'Asia/Tokyo',
  525: 'Australia/Eucla', 480: 'Asia/Singapore', 420: 'Asia/Bangkok',
  390: 'Asia/Yangon', 360: 'Asia/Dhaka', 345: 'Asia/Kathmandu',
  330: 'Asia/Kolkata', 300: 'Asia/Karachi', 270: 'Asia/Kabul',
  240: 'Asia/Dubai', 210: 'Asia/Tehran', 180: 'Africa/Nairobi',
  120: 'Africa/Cairo', 60: 'Europe/Berlin', 0: 'Europe/London',
  '-60': 'Atlantic/Azores', '-120': 'America/Noronha', '-180': 'America/Sao_Paulo',
  '-210': 'America/St_Johns', '-240': 'America/Halifax', '-300': 'America/New_York',
  '-360': 'America/Chicago', '-420': 'America/Denver', '-480': 'America/Los_Angeles',
  '-540': 'America/Anchorage', '-600': 'Pacific/Honolulu', '-660': 'Pacific/Pago_Pago',
  '-720': 'Etc/GMT+12',
};

// The 37 midnights of a specific New Year: local 00:00 on Jan 1 of `year`
// in each representative zone, in the order Earth actually reaches them.
export function newYearTimeline(year) {
  return MIDNIGHT_OFFSETS.map(o => {
    const tz = MIDNIGHT_ZONES[o.minutes];
    const at = zonedMidnightUTC(tz, year, 1, 1);
    const actualOffsetMinutes = offsetMinutes(tz, at);
    return { ...o, timezone: tz, at: at.toISOString(), actualOffsetMinutes,
      label: offsetLabel(actualOffsetMinutes) };
  }).sort((a, b) => a.at.localeCompare(b.at));
}

// Which of this year's 37 midnights have already passed at `from`, and
// which is next — the honest catch-up view after the Sprite slept.
export function midnightProgress(from = new Date()) {
  // Target the upcoming New Year: once this year's midnights have all
  // passed (most of the year), progress is about next Jan 1, never a
  // stale 37/37 for a New Year that is already over.
  let year = from.getUTCFullYear();
  let tl = newYearTimeline(year);
  if (tl.every(x => new Date(x.at) <= from)) { year += 1; tl = newYearTimeline(year); }
  const passed = tl.filter(x => new Date(x.at) <= from);
  const upcoming = tl.filter(x => new Date(x.at) > from);
  return { year, total: tl.length, passed: passed.length, remaining: upcoming.length,
    lastPassed: passed.at(-1) || null, next: upcoming[0] || null, timeline: tl };
}

export function isMissed(dueAt, now = new Date(), graceMs = 12 * 3600 * 1000) {
  return now.getTime() - new Date(dueAt).getTime() > graceMs;
}
export function latenessMs(dueAt, now = new Date()) {
  return Math.max(0, now.getTime() - new Date(dueAt).getTime());
}
