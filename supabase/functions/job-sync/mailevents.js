// Reads the day, time and meeting link out of an interview email, so an interview that was only ever
// confirmed by mail still shows on the calendar. Pure: the text is read here and never stored.
import { meetingLink } from './links.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ZONES = { e: 'America/New_York', p: 'America/Los_Angeles', c: 'America/Chicago', m: 'America/Denver' };
const ZONE = '((?:Eastern|Pacific|Central|Mountain)(?: Standard| Daylight)? Time|[EPCM][SD]?T|UTC|GMT)';
const TIME = '(\\d{1,2})(?::(\\d{2}))?\\s*([AP]M)';
const RANGE = new RegExp(`(\\d{1,2})(?::(\\d{2}))?\\s*([AP]M)?\\s*(?:to|-|–|—)\\s*${TIME}\\s*\\(?${ZONE}`, 'i');
const SINGLE = new RegExp(`${TIME}\\s*\\(?${ZONE}`, 'i');
const DATE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/gi;
const CODING = /coderpad|hackerrank|codesignal|coding|technical (interview|screen)/i;

export function plainText(html) {
  return String(html || '').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

// The UTC instant of a wall-clock time in a named zone.
function inZone(y, mo, d, h, mi, zone) {
  const guess = Date.UTC(y, mo, d, h, mi);
  if (!zone) return guess;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(new Date(guess)).map((x) => [x.type, Number(x.value)]));
  return guess - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - guess);
}
const hour = (h, ap) => (Number(h) % 12) + (/pm/i.test(ap) ? 12 : 0);

// { starts, ends, link, coding } or null when the mail does not state a day, a time and a time zone.
export function readInterview(html, receivedIso) {
  const text = plainText(html);
  const range = text.match(RANGE);
  const single = range ? null : text.match(SINGLE);
  const hit = range || single;
  if (!hit) return null;
  const dates = [...text.matchAll(DATE)];
  if (!dates.length) return null;
  // The day written closest to the time is the day it is on.
  const day = dates.reduce((a, b) => (Math.abs(b.index - hit.index) < Math.abs(a.index - hit.index) ? b : a));
  const received = new Date(receivedIso);
  const zoneWord = (range ? range[7] : single[4]).toLowerCase();
  const zone = /^(utc|gmt)$/.test(zoneWord) ? '' : ZONES[zoneWord[0]];
  const mo = MONTHS.indexOf(day[1].toLowerCase());
  let y = day[3] ? Number(day[3]) : received.getUTCFullYear();
  const at = (h, mi) => inZone(y, mo, Number(day[2]), h, mi, zone);
  const from = range ? [hour(range[1], range[3] || range[6]), Number(range[2] || 0)] : [hour(single[1], single[3]), Number(single[2] || 0)];
  if (!day[3] && at(...from) < received.getTime() - 86400000) y += 1;
  const starts = at(...from);
  let ends = range ? at(hour(range[4], range[6]), Number(range[5] || 0)) : starts + 3600000;
  if (ends <= starts) ends = starts + 3600000;
  if (!Number.isFinite(starts)) return null;
  return { starts: new Date(starts).toISOString(), ends: new Date(ends).toISOString(), link: meetingLink({ description: html }), coding: CODING.test(text) };
}

const ORDER = ['Saved', 'Applied', 'Recruiter', 'Technical', 'Onsite', 'Offer'];
const later = (a, b) => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b);
const NEAR = 45 * 60000;

// signals: sure interview signals with a role. bodies: Map of mail id -> { html, threadId }.
// events: what is already stored (id, role_id, starts_at), used to avoid a second copy of a calendar entry.
export function planMailEvents({ signals = [], bodies = new Map(), roles = [], track = [], events = [], account = '', nowIso = '' } = {}) {
  const rows = new Map();
  const tracks = new Map(track.map((t) => [t.role_id, { ...t }]));
  const touched = new Set();
  for (const s of signals) {
    const body = bodies.get(s.id);
    const info = body && readInterview(body.html, s.received_at);
    if (!info) continue;
    const t0 = Date.parse(info.starts);
    const onCalendar = events.some((e) => !String(e.id).startsWith('gm-') && (!e.role_id || e.role_id === s.role_id) && Math.abs(Date.parse(e.starts_at) - t0) < NEAR);
    if (onCalendar) continue;
    // One row per conversation: a reminder or a new time in the same thread replaces the first.
    rows.set(`gm-${body.threadId || s.id}`, {
      id: `gm-${body.threadId || s.id}`, account, role_id: s.role_id,
      title: String(s.subject || 'Interview').replace(/^((re|fwd?):\s*)+/i, '').slice(0, 200),
      starts_at: info.starts, ends_at: info.ends, meeting_link: info.link, location: '',
      organizer_domain: s.from_domain || '', matched_by: 'mail', updated_at: nowIso,
    });
    const role = roles.find((r) => r.id === s.role_id);
    const reached = ORDER.includes(role?.stage) ? role.stage : 'Applied';
    const earlier = events.some((e) => e.role_id === s.role_id && String(e.starts_at).slice(0, 10) < info.starts.slice(0, 10));
    const stage = info.coding || earlier ? 'Technical' : 'Recruiter';
    const t = tracks.get(s.role_id) || { role_id: s.role_id, furthest_stage: reached, first_response_at: s.received_at, first_response_kind: 'interview' };
    const next = later(later(t.furthest_stage, reached), stage);
    if (next !== t.furthest_stage || !tracks.has(s.role_id)) touched.add(s.role_id);
    t.furthest_stage = next;
    tracks.set(s.role_id, t);
  }
  const trackRows = [...touched].map((id) => tracks.get(id));
  const stageRows = trackRows.filter((t) => {
    const at = ORDER.indexOf(roles.find((r) => r.id === t.role_id)?.stage);
    return at >= 1 && at < ORDER.indexOf(t.furthest_stage);
  }).map((t) => ({ id: t.role_id, stage: t.furthest_stage }));
  return { eventRows: [...rows.values()], trackRows, stageRows };
}
