// Reads a calendar shared as a link (.ics): Apple iCloud "Public Calendar", Outlook "Publish calendar",
// Google's "secret address", and most others. Events come out in the shape Google Calendar uses, so the
// rest of the sync treats every calendar the same. Pure functions plus one fetch helper.

// Outlook writes Windows zone names instead of IANA ones.
const WINDOWS_ZONES = {
  'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago', 'Mountain Standard Time': 'America/Denver',
  'US Mountain Standard Time': 'America/Phoenix', 'Pacific Standard Time': 'America/Los_Angeles', 'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu', 'Atlantic Standard Time': 'America/Halifax', 'Newfoundland Standard Time': 'America/St_Johns',
  'GMT Standard Time': 'Europe/London', 'Greenwich Standard Time': 'Atlantic/Reykjavik', 'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest', 'Central European Standard Time': 'Europe/Warsaw', 'Romance Standard Time': 'Europe/Paris',
  'E. Europe Standard Time': 'Europe/Chisinau', 'FLE Standard Time': 'Europe/Kiev', 'GTB Standard Time': 'Europe/Bucharest',
  'Israel Standard Time': 'Asia/Jerusalem', 'Turkey Standard Time': 'Europe/Istanbul', 'Arabian Standard Time': 'Asia/Dubai',
  'India Standard Time': 'Asia/Kolkata', 'Singapore Standard Time': 'Asia/Singapore', 'China Standard Time': 'Asia/Shanghai',
  'Tokyo Standard Time': 'Asia/Tokyo', 'Korea Standard Time': 'Asia/Seoul', 'AUS Eastern Standard Time': 'Australia/Sydney',
  'New Zealand Standard Time': 'Pacific/Auckland', 'E. South America Standard Time': 'America/Sao_Paulo', 'UTC': 'UTC',
};

function zone(tzid) {
  const name = WINDOWS_ZONES[tzid] || tzid;
  try { new Intl.DateTimeFormat('en-US', { timeZone: name }); return name; } catch { return ''; }
}

// How far `timeZone` is ahead of UTC at the instant `ms`, in milliseconds.
function offsetAt(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(ms));
  const n = (t) => Number(parts.find((p) => p.type === t).value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(ms / 1000) * 1000;
}

// A wall-clock time in a zone -> the instant, in milliseconds.
function wallToMs(w, timeZone) {
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
  if (timeZone === 'UTC') return asUtc;
  const first = asUtc - offsetAt(asUtc, timeZone);
  return asUtc - offsetAt(first, timeZone);
}

// "20261204T150000Z" with optional TZID -> { wall, tz } ; all-day or unreadable -> null ; unknown zone -> { unknown: true }
function readTime(prop) {
  if (!prop) return null;
  if (/VALUE=DATE(?!-TIME)/i.test(prop.params)) return null;
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(prop.value.trim());
  if (!m) return null;
  const wall = { y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5], s: +m[6] };
  if (m[7]) return { wall, tz: 'UTC' };
  const tzid = (/TZID=("?)([^";:]+)\1/i.exec(prop.params) || [])[2];
  if (!tzid) return { wall, tz: 'UTC' }; // a "floating" time has no zone; UTC is the least wrong reading
  const tz = zone(tzid.trim());
  return tz ? { wall, tz } : { unknown: true };
}

const text = (v) => String(v || '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim();
const mail = (v) => (/mailto:([^\s;]+)/i.exec(v || '') || [])[1]?.toLowerCase() || '';

function readEvent(lines) {
  const props = {};
  const attendees = [];
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const head = line.slice(0, colon), value = line.slice(colon + 1);
    const semi = head.indexOf(';');
    const name = (semi < 0 ? head : head.slice(0, semi)).toUpperCase();
    const params = semi < 0 ? '' : head.slice(semi + 1);
    // A quoted parameter may itself contain a colon (rare); TZID names never do, so this split is enough here.
    if (name === 'ATTENDEE') { const email = mail(value); if (email) attendees.push({ email }); } else if (!(name in props) || name === 'EXDATE') {
      if (name === 'EXDATE') (props.EXDATE ||= []).push({ params, value }); else props[name] = { params, value };
    }
  }
  return { props, attendees };
}

function occurrences(start, rule, exdates, win) {
  const r = Object.fromEntries(String(rule || '').split(';').map((kv) => kv.split('=')).filter((kv) => kv.length === 2).map(([k, v]) => [k.toUpperCase(), v]));
  const first = wallToMs(start.wall, start.tz);
  const stepDays = r.FREQ === 'DAILY' ? 1 : r.FREQ === 'WEEKLY' ? 7 : 0;
  const manyDays = (r.BYDAY || '').split(',').filter(Boolean).length > 1;
  if (!stepDays || manyDays) return [{ ms: first, repeat: false }];
  const interval = Math.max(1, parseInt(r.INTERVAL || '1', 10) || 1);
  const count = r.COUNT ? parseInt(r.COUNT, 10) : Infinity;
  const untilM = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?/.exec(r.UNTIL || '');
  const until = untilM ? Date.UTC(+untilM[1], +untilM[2] - 1, +untilM[3], +(untilM[4] || 23), +(untilM[5] || 59), +(untilM[6] || 59)) : Infinity;
  const skip = new Set(exdates);
  const out = [];
  for (let i = 0; i < Math.min(count, 1000); i++) {
    // Step the wall-clock date so the meeting stays at the same local hour across daylight-saving changes.
    const w = { ...start.wall, d: start.wall.d + i * stepDays * interval };
    const ms = wallToMs(w, start.tz);
    if (ms > until || ms > win.to) break;
    if (ms >= win.from && !skip.has(ms)) out.push({ ms, repeat: true });
  }
  return out;
}

export function parseIcs(raw, { from, to }) {
  const body = String(raw || '');
  if (!/BEGIN:VCALENDAR/i.test(body)) throw new Error('That link is not a calendar.');
  const win = { from: new Date(from).getTime(), to: new Date(to).getTime() };
  const lines = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const events = [];
  let skipped = 0, current = null;
  for (const line of lines) {
    if (/^BEGIN:VEVENT/i.test(line)) { current = []; continue; }
    if (!/^END:VEVENT/i.test(line)) { if (current) current.push(line); continue; }
    const { props, attendees } = readEvent(current || []);
    current = null;
    const start = readTime(props.DTSTART);
    if (!start || !props.UID) continue;
    const end = readTime(props.DTEND);
    if (start.unknown || end?.unknown) { skipped += 1; continue; }
    const startMs = wallToMs(start.wall, start.tz);
    const length = end ? Math.max(0, wallToMs(end.wall, end.tz) - startMs) : 3600000;
    const exdates = (props.EXDATE || []).flatMap((x) => x.value.split(',').map((v) => readTime({ params: x.params, value: v }))).filter((t) => t && !t.unknown).map((t) => wallToMs(t.wall, t.tz));
    const uid = props.UID.value.trim();
    const override = props['RECURRENCE-ID'] ? '_' + props['RECURRENCE-ID'].value.trim() : '';
    for (const o of props.RRULE && !override ? occurrences(start, props.RRULE.value, exdates, win) : [{ ms: startMs, repeat: false }]) {
      if (o.ms < win.from || o.ms > win.to) continue;
      const organizer = mail(props.ORGANIZER?.value);
      events.push({
        id: (uid + override + (o.repeat ? '_' + new Date(o.ms).toISOString().replace(/[-:.]/g, '').slice(0, 15) + 'Z' : '')).slice(0, 300),
        status: /CANCELLED/i.test(props.STATUS?.value || '') ? 'cancelled' : 'confirmed',
        summary: text(props.SUMMARY?.value), description: text(props.DESCRIPTION?.value).slice(0, 4000),
        location: text(props.LOCATION?.value) || (/^https:\/\//i.test(props.URL?.value || '') ? props.URL.value.trim() : ''),
        start: { dateTime: new Date(o.ms).toISOString() }, end: { dateTime: new Date(o.ms + length).toISOString() },
        attendees, ...(organizer ? { organizer: { email: organizer } } : {}),
      });
    }
  }
  return { events, skipped };
}

// Returns a safe https address for a pasted calendar link, or '' when it must not be fetched.
export function feedUrl(input) {
  const raw = String(input || '').trim().replace(/^webcals?:\/\//i, 'https://');
  if (!raw || raw.length > 2000) return '';
  let u;
  try { u = new URL(raw); } catch { return ''; }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return '';
  if (!host.includes('.') || host.startsWith('[') || /^[\d.]+$/.test(host)) return '';
  if (/(^|\.)(localhost|local|internal|lan|home|corp|intranet|test|invalid|example)$/.test(host)) return '';
  return u.toString();
}

// Downloads a calendar link. Follows redirects only to addresses that pass feedUrl, and stops at 3 MB.
export async function fetchFeed(url, fetcher = fetch) {
  let at = feedUrl(url);
  for (let hop = 0; hop < 4 && at; hop++) {
    const res = await fetcher(at, { redirect: 'manual', headers: { Accept: 'text/calendar, text/plain;q=0.8' }, signal: AbortSignal.timeout(15000) });
    if (res.status >= 300 && res.status < 400) { at = feedUrl(new URL(res.headers.get('location') || '', at).toString()); continue; }
    if (!res.ok) throw new Error(`The calendar link answered ${res.status}.`);
    const body = await res.text();
    if (body.length > 3_000_000) throw new Error('That calendar is too large to read.');
    return body;
  }
  throw new Error('The calendar link could not be followed.');
}
