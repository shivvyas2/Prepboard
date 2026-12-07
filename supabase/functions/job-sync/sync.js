// Runs one user's sync: mail first (it can create applications), then calendars (interviews move them on).
// `db` and `composio` are passed in so this can be tested without a network.
import { planSync } from './plan.js';
import { parseIcs, fetchFeed } from './ics.js';
import { newsFrom } from './push.js';
import { planMailEvents } from './mailevents.js';

// Calendars added by link (Apple, Outlook, any .ics address).
const liveFeeds = { events: async ({ url, timeMin, timeMax }) => parseIcs(await fetchFeed(url), { from: timeMin, to: timeMax }) };

const DAY = 24 * 3600 * 1000;

export function mailQuery(days) {
  return `newer_than:${days}d -from:me -category:promotions -category:social `
    + '(subject:(application OR applying OR applied OR interview OR assessment OR candidacy OR availability OR '
    + '"next steps" OR "your interest" OR position OR opportunity) OR '
    // A recruiter writing first often uses none of those words in the subject.
    + '"your availability" OR "phone screen" OR "schedule a call" OR '
    + 'from:(greenhouse OR lever OR ashbyhq OR workday OR icims OR smartrecruiters OR jobvite OR linkedin))';
}

export async function syncUser({ db, composio, userId, now = new Date(), feeds = liveFeeds }) {
  // `news` is what the phone should be told about; the caller sends it and does not return it to the browser.
  const out = { roles: 0, events: 0, signals: 0, skipped: 0, errors: [], news: [] };
  const connections = await db.connections(userId);
  if (!connections.length) return out;
  const roles = [...await db.roles(userId)];
  const track = [...await db.track(userId)];
  // Keeps the in-memory picture current so a later source in the same run builds on an earlier one.
  const remember = (rows) => { for (const t of rows) { const i = track.findIndex((x) => x.role_id === t.role_id); if (i === -1) track.push(t); else track[i] = t; } };
  const priorSignals = db.signals ? await db.signals(userId) : (await db.signalIds(userId)).map((id) => ({ id }));
  const seen = new Set(priorSignals.map((x) => x.id));
  const stored = db.events ? [...await db.events(userId)] : [];
  const order = [...connections].sort((a, b) => (a.toolkit === 'gmail' ? 0 : 1) - (b.toolkit === 'gmail' ? 0 : 1));

  for (const c of order) {
    const source = c.toolkit === 'gmail' ? 'gmail' : 'calendar';
    const at = now.toISOString();
    try {
      if (source === 'gmail') {
        const first = !c.synced_once;
        const fetched = await composio.searchMail({ userId, connectionId: c.composio_id, query: mailQuery(first ? 90 : 14), max: first ? 400 : 100 });
        const mails = fetched.filter((m) => m && m.id && !seen.has(m.id));
        const plan = planSync({ roles, track, mails, account: c.composio_id, now, priorSignals });
        if (plan.roleRows.length) { await db.insertRoles(userId, plan.roleRows); roles.push(...plan.roleRows.map((r) => ({ ...r, link: '' }))); }
        if (plan.roleUpdates.length) await db.nameRoles(userId, plan.roleUpdates);
        if (plan.stageRows.length) {
          await db.advanceStages(userId, plan.stageRows);
          for (const s of plan.stageRows) { const r = roles.find((x) => x.id === s.id); if (r) r.stage = s.stage; }
        }
        if (plan.signalRows.length) await db.insertSignals(userId, plan.signalRows);
        if (plan.trackRows.length) { await db.upsertTrack(userId, plan.trackRows); remember(plan.trackRows); }
        plan.signalRows.forEach((s) => seen.add(s.id));
        // An interview confirmed only by mail: read its day and time so it shows on the calendar.
        const invites = plan.signalRows.filter((s) => s.kind === 'interview' && s.confidence === 'high' && s.role_id && !s.id.includes('~')).slice(-8);
        if (invites.length && composio.readMail) {
          const bodies = new Map();
          for (const s of invites) {
            try { bodies.set(s.id, await composio.readMail({ userId, connectionId: c.composio_id, id: s.id })); } catch { /* the signal is kept; only the calendar entry is missed */ }
          }
          const made = planMailEvents({ signals: invites, bodies, roles, track, events: stored, account: c.composio_id, nowIso: at });
          if (made.eventRows.length) { await db.upsertEvents(userId, made.eventRows); stored.push(...made.eventRows); out.events += made.eventRows.length; }
          if (made.trackRows.length) { await db.upsertTrack(userId, made.trackRows); remember(made.trackRows); }
          if (made.stageRows.length) {
            await db.advanceStages(userId, made.stageRows);
            for (const x of made.stageRows) { const r = roles.find((y) => y.id === x.id); if (r) r.stage = x.stage; }
          }
        }
        out.roles += plan.roleRows.length; out.signals += plan.signalRows.length;
        out.news.push(...newsFrom({ roleRows: plan.roleRows, signalRows: plan.signalRows, roles, first }));
        if (first) await db.markSynced(userId, c.composio_id);
      } else {
        // The first read goes back six months so past interviews show; later reads keep the last month fresh.
        const first = !c.synced_once;
        const timeMin = new Date(now.getTime() - (first ? 180 : 30) * DAY).toISOString();
        const timeMax = new Date(now.getTime() + 45 * DAY).toISOString();
        let events;
        if (c.toolkit === 'ics') {
          const url = await db.feedUrl(userId, c.composio_id);
          if (!url) throw new Error('The calendar link is missing. Remove this calendar and add it again.');
          const read = await feeds.events({ url, timeMin, timeMax });
          events = read.events; out.skipped += read.skipped || 0;
        } else {
          events = await composio.listEvents({ userId, connectionId: c.composio_id, timeMin, timeMax });
        }
        const plan = planSync({ roles, track, events, account: c.composio_id, now, priorEvents: stored });
        if (plan.eventRows.length) await db.upsertEvents(userId, plan.eventRows);
        // The calendar's own entry replaces one that was read out of a mail.
        const twins = stored.filter((m) => String(m.id).startsWith('gm-') && plan.eventRows.some((e) => (!e.role_id || e.role_id === m.role_id) && Math.abs(Date.parse(e.starts_at) - Date.parse(m.starts_at)) < 45 * 60000)).map((m) => m.id);
        if (twins.length && db.removeEvents) await db.removeEvents(userId, twins);
        // Anything in the window that this run did not keep was cancelled, deleted, moved or renamed.
        await db.pruneEvents(userId, c.composio_id, timeMin, timeMax, plan.eventRows.map((e) => e.id));
        if (plan.trackRows.length) { await db.upsertTrack(userId, plan.trackRows); remember(plan.trackRows); }
        if (plan.stageRows.length) {
          await db.advanceStages(userId, plan.stageRows);
          for (const s of plan.stageRows) { const r = roles.find((x) => x.id === s.id); if (r) r.stage = s.stage; }
        }
        out.events += plan.eventRows.length;
        if (first) await db.markSynced(userId, c.composio_id);
      }
      await db.setState(userId, source, c.composio_id, { ok: true, error: '', at });
    } catch (e) {
      const error = String(e?.message || e).slice(0, 200);
      out.errors.push(`${source}: ${error}`);
      await db.setState(userId, source, c.composio_id, { ok: false, error, at });
    }
  }
  return out;
}
