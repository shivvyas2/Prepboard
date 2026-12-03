// Turns raw calendar events and mail into the rows the sync writes. Pure: no network, no clock.
import { meetingLink } from './links.js';
import { matchRoles, domainOf } from './match.js';
import { classify } from './classify.js';
import { extractApplication } from './extract.js';

const ORDER = ['Saved', 'Applied', 'Recruiter', 'Technical', 'Onsite', 'Offer'];
const INTERVIEW_WORDS = /\binterview|phone screen|recruiter|\bon-?site\b|technical screen|hiring manager|coding (round|screen|challenge)/i;
const cut = (s, n = 200) => String(s || '').slice(0, n);
const text = (html) => String(html || '').replace(/<[^>]+>/g, ' ');
const iso = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toISOString(); };
const later = (a, b) => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b);

function planEvents(roles, events, account, nowIso) {
  const eventRows = [];
  const removeEventIds = [];
  for (const e of events || []) {
    if (!e || !e.id) continue;
    if (e.status === 'cancelled') { removeEventIds.push(e.id); continue; }
    const starts = e.start?.dateTime ? iso(e.start.dateTime) : '';
    const ends = e.end?.dateTime ? iso(e.end.dateTime) : '';
    if (!starts || !ends) continue; // all-day or unreadable
    const others = (e.attendees || []).filter((a) => !a.self).map((a) => domainOf(a.email));
    const organizer = e.organizer?.self ? '' : domainOf(e.organizer?.email);
    const m = matchRoles(roles, { text: `${e.summary || ''} ${text(e.description)}`, domains: [...others, organizer].filter(Boolean) });
    const keyword = INTERVIEW_WORDS.test(e.summary || '');
    if (!m.roleIds.length && !keyword) continue;
    eventRows.push({
      id: e.id, account,
      role_id: m.roleIds.length === 1 ? m.roleIds[0] : '',
      title: cut(e.summary), starts_at: starts, ends_at: ends,
      meeting_link: meetingLink(e), location: cut(e.location),
      organizer_domain: organizer, matched_by: m.by || 'keyword', updated_at: nowIso,
    });
  }
  return { eventRows, removeEventIds };
}

function planMails(roles, track, mails, account) {
  const known = [...(roles || [])];
  const tracks = new Map((track || []).map((t) => [t.role_id, { ...t }]));
  const touched = new Set();
  const signalRows = [];
  const roleRows = [];
  const sorted = [...(mails || [])].filter((m) => m && m.id).sort((a, b) => (iso(a.date) < iso(b.date) ? -1 : 1));

  for (const m of sorted) {
    const { kind, confidence } = classify(m);
    const fromDomain = domainOf(m.from);
    const hit = matchRoles(known, { text: `${m.subject || ''} ${m.snippet || ''}`, domains: [fromDomain].filter(Boolean) });
    const at = iso(m.date);
    let roleId = hit.roleIds.length === 1 ? hit.roleIds[0] : '';

    if (!hit.roleIds.length) {
      // Mail about no known application is kept only when it is a confirmation that names a company.
      const found = kind === 'received' ? extractApplication(m) : null;
      if (!found || !at) continue;
      const role = { id: `gm-${m.id}`, company: found.company, title: found.title, stage: 'Applied', source: found.source, applied_at: at };
      roleRows.push(role);
      known.push({ ...role, link: '' });
      roleId = role.id;
    } else if (kind === 'other' && hit.by !== 'domain') {
      continue; // a company's name in passing is not a signal
    }

    const sure = roleId && confidence === 'high';
    signalRows.push({
      id: m.id, account, role_id: roleId, kind, subject: cut(m.subject), from_domain: fromDomain,
      received_at: at || null, confidence: sure ? 'high' : 'low',
    });

    if (sure && (kind === 'interview' || kind === 'assessment')) {
      const role = known.find((r) => r.id === roleId);
      const reached = ORDER.includes(role?.stage) ? role.stage : 'Applied';
      const t = tracks.get(roleId) || { role_id: roleId, furthest_stage: reached, first_response_at: null, first_response_kind: '' };
      t.furthest_stage = later(later(t.furthest_stage, reached), kind === 'interview' ? 'Recruiter' : 'Applied');
      if (!t.first_response_at) { t.first_response_at = at; t.first_response_kind = kind; }
      tracks.set(roleId, t);
      touched.add(roleId);
    }
  }
  const trackRows = [...touched].map((id) => {
    const t = tracks.get(id);
    return { role_id: t.role_id, furthest_stage: t.furthest_stage, first_response_at: t.first_response_at, first_response_kind: t.first_response_kind };
  });
  return { signalRows, roleRows, trackRows };
}

export function planSync({ roles = [], track = [], events = [], mails = [], account = '', now = new Date() } = {}) {
  return { ...planEvents(roles, events, account, iso(now)), ...planMails(roles, track, mails, account) };
}
