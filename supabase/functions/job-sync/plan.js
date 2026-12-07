// Turns raw calendar events and mail into the rows the sync writes. Pure: no network, no clock.
import { meetingLink } from './links.js';
import { matchRoles, normalize, domainOf, registrable, ATS } from './match.js';
import { classify } from './classify.js';
import { extractApplication } from './extract.js';

const ORDER = ['Saved', 'Applied', 'Recruiter', 'Technical', 'Onsite', 'Offer'];
const INTERVIEW_WORDS = /\binterview|phone screen|recruit(er|ing) (screen|call|chat)|technical screen|hiring manager|coding (round|screen|challenge)/i;
// The user's own preparation time is not the interview.
const PREP_WORDS = /\b(prep|prepare|preparation|practice|study|review|mock)\b/i;
// How far an interview on the calendar shows an application has got.
function stageOf(title) {
  const t = String(title || '');
  if (/\bon-?site\b|\bfinal (round|interview)|\bloop\b/i.test(t)) return 'Onsite';
  if (/technical|coding|coderpad|hackerrank|codesignal|system design|pair(ing)? programming/i.test(t)) return 'Technical';
  return 'Recruiter';
}
const cut = (s, n = 200) => String(s || '').slice(0, n);
const iso = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toISOString(); };
const later = (a, b) => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b);

function planEvents(roles, track, events, account, nowIso, priorEvents = []) {
  const eventRows = [];
  const created = new Map();
  const removeEventIds = [];
  for (const e of events || []) {
    if (!e || !e.id) continue;
    if (e.status === 'cancelled') { removeEventIds.push(e.id); continue; }
    const starts = e.start?.dateTime ? iso(e.start.dateTime) : '';
    const ends = e.end?.dateTime ? iso(e.end.dateTime) : '';
    if (!starts || !ends) continue; // all-day or unreadable
    // A time the user is only holding for a company (the phone app writes these) is not booked yet.
    if (/^\s*hold\b/i.test(e.summary || '') || /efmb-hold:/.test(e.description || '')) continue;
    const others = (e.attendees || []).filter((a) => !a.self).map((a) => domainOf(a.email));
    const organizer = e.organizer?.self ? '' : domainOf(e.organizer?.email);
    // Only the title and who is invited count: a company named in a description (a "Microsoft Teams"
    // footer) is not evidence. A title-only match also needs somewhere to be: a link, a place or a guest.
    const m = matchRoles(roles, { text: e.summary || '', domains: [...others, organizer].filter(Boolean) });
    const keyword = INTERVIEW_WORDS.test(e.summary || '');
    if (!m.roleIds.length && !keyword) continue;
    const somewhere = meetingLink(e) || String(e.location || '').trim() || others.length > 0;
    // An interview the user wrote down themselves ("Apple recruiter call") needs nothing else.
    const ownNote = keyword && !PREP_WORDS.test(e.summary || '');
    if (m.by !== 'domain' && !ownNote && !somewhere) continue;
    created.set(e.id, iso(e.created));
    eventRows.push({
      id: e.id, account,
      role_id: m.roleIds.length === 1 ? m.roleIds[0] : '',
      title: cut(e.summary), starts_at: starts, ends_at: ends,
      meeting_link: meetingLink(e), location: cut(e.location),
      organizer_domain: organizer, matched_by: m.by || 'keyword', updated_at: nowIso,
    });
  }
  // An interview on the calendar for one known application is a fact: it moves that application on.
  const tracks = new Map((track || []).map((t) => [t.role_id, { ...t }]));
  const perDay = new Map();
  for (const e of eventRows) {
    if (!e.role_id) continue;
    const day = `${e.role_id} ${e.starts_at.slice(0, 10)}`;
    perDay.set(day, (perDay.get(day) || 0) + 1);
  }
  // The days each application already had an interview on, from earlier runs and from this one.
  const days = new Map();
  for (const e of [...(priorEvents || []), ...eventRows]) {
    if (!e.role_id || !e.starts_at) continue;
    if (!days.has(e.role_id)) days.set(e.role_id, new Set());
    days.get(e.role_id).add(iso(e.starts_at).slice(0, 10));
  }
  const touched = new Set();
  for (const e of [...eventRows].sort((a, b) => (a.starts_at < b.starts_at ? -1 : 1))) {
    if (!e.role_id) continue;
    const role = (roles || []).find((r) => r.id === e.role_id);
    const reached = ORDER.includes(role?.stage) ? role.stage : 'Applied';
    // Three or more interviews with one company on one day is an on-site loop, whatever it is called.
    let stage = perDay.get(`${e.role_id} ${e.starts_at.slice(0, 10)}`) >= 3 ? 'Onsite' : stageOf(e.title);
    // A second conversation on a later day is past the first recruiter call.
    if (stage === 'Recruiter' && [...days.get(e.role_id)].some((d) => d < e.starts_at.slice(0, 10))) stage = 'Technical';
    const t = tracks.get(e.role_id) || { role_id: e.role_id, furthest_stage: reached, first_response_at: null, first_response_kind: '' };
    const before = `${t.furthest_stage}|${t.first_response_at}`;
    t.furthest_stage = later(later(t.furthest_stage, reached), stage);
    if (!t.first_response_at) { t.first_response_at = created.get(e.id) || e.starts_at; t.first_response_kind = 'interview'; }
    tracks.set(e.role_id, t);
    if (before !== `${t.furthest_stage}|${t.first_response_at}`) touched.add(e.role_id);
  }
  const eventTrackRows = [...touched].map((id) => {
    const t = tracks.get(id);
    return { role_id: t.role_id, furthest_stage: t.furthest_stage, first_response_at: t.first_response_at, first_response_kind: t.first_response_kind };
  });
  // Applications still sitting in "Applied" move to the stage their interviews show.
  const stageRows = eventTrackRows
    .filter((t) => (roles || []).find((r) => r.id === t.role_id)?.stage === 'Applied' && t.furthest_stage !== 'Applied')
    .map((t) => ({ id: t.role_id, stage: t.furthest_stage }));
  return { eventRows, removeEventIds, eventTrackRows, stageRows };
}

const threadKey = (subject) => String(subject || '').replace(/^((re|fwd?):\s*)+/i, '').toLowerCase().replace(/\s+/g, ' ').trim();
const DAY = 86400000;

function planMails(roles, track, mails, account, priorSignals = []) {
  // Which application a conversation is about, so a bare "Re:" that names no role still lands on it.
  const threads = new Map();
  for (const s of priorSignals || []) if (s.role_id && threadKey(s.subject).length > 8 && !threads.has(threadKey(s.subject))) threads.set(threadKey(s.subject), s.role_id);
  const known = [...(roles || [])];
  const tracks = new Map((track || []).map((t) => [t.role_id, { ...t }]));
  const touched = new Set();
  const signalRows = [];
  const roleRows = [];
  const roleUpdates = [];
  const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const inBatch = new Set((mails || []).map((m) => `gm-${m?.id}`));
  const sorted = [...(mails || [])].filter((m) => m && m.id).sort((a, b) => (iso(a.date) < iso(b.date) ? -1 : 1));

  for (const m of sorted) {
    const { kind, confidence } = classify(m);
    const fromDomain = domainOf(m.from);
    const hit = matchRoles(known, { text: `${m.subject || ''} ${m.snippet || ''}`, domains: [fromDomain].filter(Boolean) });
    const at = iso(m.date);
    if (!at) continue;
    let roleId = hit.roleIds.length === 1 ? hit.roleIds[0] : '';
    const found = kind === 'received' ? extractApplication(m) : null;
    const add = () => {
      const role = { id: `gm-${m.id}`, company: found.company, title: found.title, role_number: found.number || '', stage: 'Applied', source: found.source, applied_at: at };
      roleRows.push(role);
      known.push({ ...role, link: '' });
      roleId = role.id;
    };

    if (found && (found.title || found.number)) {
      // A confirmation that names its role: each role at a company is its own application.
      const same = known.filter((r) => normalize(r.company) === normalize(found.company));
      // The same title under a different role number is a different opening.
      const exact = same.find((r) => (found.number && r.role_number === found.number)
        || (found.title && key(r.title) === key(found.title) && !(found.number && r.role_number && r.role_number !== found.number)));
      // The mail that created an application names it; otherwise the oldest unnamed one is taken.
      const unnamed = (r) => key(r.title).length < 3 && !r.role_number && String(r.id).startsWith('gm-');
      const blank = same.find((r) => r.id === `gm-${m.id}` && unnamed(r)) || same.find((r) => unnamed(r) && !inBatch.has(r.id));
      if (exact) roleId = exact.id; // the same role confirmed twice
      else if (blank) {
        // An application recorded before its role was known takes this one's name.
        blank.title = found.title; blank.role_number = found.number || '';
        const pending = roleRows.find((r) => r.id === blank.id);
        if (pending) { pending.title = blank.title; pending.role_number = blank.role_number; }
        else roleUpdates.push({ id: blank.id, title: blank.title, role_number: blank.role_number });
        roleId = blank.id;
      } else add();
    } else if (!hit.roleIds.length) {
      // Mail about no known application is kept only when it is a confirmation that names a company.
      if (!found) continue;
      add();
    } else if (kind === 'other' && hit.by !== 'domain') {
      continue; // a company's name in passing is not a signal
    } else if (hit.by !== 'domain' && !ATS.has(registrable(fromDomain)) && (kind === 'interview' || kind === 'assessment')
      && !/interview|assessment|phone screen/i.test(m.subject || '')) {
      continue; // a newsletter that mentions a company and the word "availability"
    }

    const tk = threadKey(m.subject);
    if (!roleId && hit.roleIds.length > 1 && hit.roleIds.includes(threads.get(tk))) roleId = threads.get(tk);
    if (roleId && tk.length > 8 && !threads.has(tk)) threads.set(tk, roleId);
    // Fact only when the sender is the company itself or an applicant-tracking system writing for it.
    const trusted = hit.by === 'domain' || ATS.has(registrable(fromDomain)) || roleId === `gm-${m.id}`;
    // An assessment request from the company that names no role covers every application just sent there.
    let all = roleId ? [roleId] : [''];
    if (!roleId && kind === 'assessment' && confidence === 'high' && hit.by === 'domain') {
      const recent = known.filter((r) => hit.roleIds.includes(r.id) && r.stage === 'Applied' && r.applied_at
        && Date.parse(at) - Date.parse(r.applied_at) >= 0 && Date.parse(at) - Date.parse(r.applied_at) < 30 * DAY);
      if (recent.length > 1 && recent.length <= 8) all = recent.map((r) => r.id);
    }
    for (const [n, target] of all.entries()) {
    roleId = target;
    const sure = roleId && confidence === 'high' && trusted;
    signalRows.push({
      id: n === 0 ? m.id : `${m.id}~${roleId}`, account, role_id: roleId, kind, subject: cut(m.subject), from_domain: fromDomain,
      received_at: at, confidence: sure ? 'high' : 'low',
    });

    if (sure && (kind === 'interview' || kind === 'assessment')) {
      const role = known.find((r) => r.id === roleId);
      const reached = ORDER.includes(role?.stage) ? role.stage : 'Applied';
      const t = tracks.get(roleId) || { role_id: roleId, furthest_stage: reached, first_response_at: null, first_response_kind: '' };
      t.furthest_stage = later(later(t.furthest_stage, reached), kind === 'interview' ? stageOf(`${m.subject || ''} ${m.snippet || ''}`) : 'Applied');
      if (!t.first_response_at) { t.first_response_at = at; t.first_response_kind = kind; }
      tracks.set(roleId, t);
      touched.add(roleId);
    }
    }
  }
  const trackRows = [...touched].map((id) => {
    const t = tracks.get(id);
    return { role_id: t.role_id, furthest_stage: t.furthest_stage, first_response_at: t.first_response_at, first_response_kind: t.first_response_kind };
  });
  return { signalRows, roleRows, roleUpdates, trackRows };
}

export function planSync({ roles = [], track = [], events = [], mails = [], account = '', now = new Date(), priorSignals = [], priorEvents = [] } = {}) {
  const mail = planMails(roles, track, mails, account, priorSignals);
  // Events build on whatever the mail in the same run already established.
  const merged = new Map((track || []).map((t) => [t.role_id, t]));
  for (const t of mail.trackRows) merged.set(t.role_id, t);
  const cal = planEvents(roles, [...merged.values()], events, account, iso(now), priorEvents);
  const trackRows = new Map(mail.trackRows.map((t) => [t.role_id, t]));
  for (const t of cal.eventTrackRows) trackRows.set(t.role_id, t);
  // A sure interview, by mail or on the calendar, moves an application out of "Applied".
  const stageRows = [];
  for (const t of trackRows.values()) {
    if (t.furthest_stage === 'Applied') continue;
    const fresh = mail.roleRows.find((r) => r.id === t.role_id);
    if (fresh) fresh.stage = t.furthest_stage;
    else {
      // Forward only, and never out of Saved or Closed.
      const at = ORDER.indexOf(roles.find((r) => r.id === t.role_id)?.stage);
      if (at >= 1 && at < ORDER.indexOf(t.furthest_stage)) stageRows.push({ id: t.role_id, stage: t.furthest_stage });
    }
  }
  return {
    eventRows: cal.eventRows, removeEventIds: cal.removeEventIds, stageRows,
    signalRows: mail.signalRows, roleRows: mail.roleRows, roleUpdates: mail.roleUpdates, trackRows: [...trackRows.values()],
  };
}
