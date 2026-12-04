// Runs one user's sync: mail first (it can create applications), then calendars.
// `db` and `composio` are passed in so this can be tested without a network.
import { planSync } from './plan.js';

const DAY = 24 * 3600 * 1000;

export function mailQuery(days) {
  return `newer_than:${days}d -category:promotions -category:social `
    + '(subject:(application OR applying OR applied OR interview OR assessment OR candidacy OR availability OR '
    + '"next steps" OR "your interest" OR position OR opportunity) OR '
    + 'from:(greenhouse OR lever OR ashbyhq OR workday OR icims OR smartrecruiters OR jobvite OR linkedin))';
}

export async function syncUser({ db, composio, userId, now = new Date() }) {
  const out = { roles: 0, events: 0, signals: 0, errors: [] };
  const connections = await db.connections(userId);
  if (!connections.length) return out;
  const roles = [...await db.roles(userId)];
  const track = await db.track(userId);
  const seen = new Set(await db.signalIds(userId));
  const order = [...connections].sort((a, b) => (a.toolkit === 'gmail' ? 0 : 1) - (b.toolkit === 'gmail' ? 0 : 1));

  for (const c of order) {
    const source = c.toolkit === 'gmail' ? 'gmail' : 'calendar';
    const at = now.toISOString();
    try {
      if (source === 'gmail') {
        const first = !c.synced_once;
        const fetched = await composio.searchMail({ userId, connectionId: c.composio_id, query: mailQuery(first ? 90 : 14), max: first ? 400 : 100 });
        const mails = fetched.filter((m) => m && m.id && !seen.has(m.id));
        const plan = planSync({ roles, track, mails, account: c.composio_id, now });
        if (plan.roleRows.length) { await db.insertRoles(userId, plan.roleRows); roles.push(...plan.roleRows.map((r) => ({ ...r, link: '' }))); }
        if (plan.signalRows.length) await db.insertSignals(userId, plan.signalRows);
        if (plan.trackRows.length) await db.upsertTrack(userId, plan.trackRows);
        plan.signalRows.forEach((s) => seen.add(s.id));
        out.roles += plan.roleRows.length; out.signals += plan.signalRows.length;
        if (first) await db.markSynced(userId, c.composio_id);
      } else {
        const timeMin = new Date(now.getTime() - DAY).toISOString();
        const timeMax = new Date(now.getTime() + 45 * DAY).toISOString();
        const events = await composio.listEvents({ userId, connectionId: c.composio_id, timeMin, timeMax });
        const plan = planSync({ roles, track, events, account: c.composio_id, now });
        if (plan.eventRows.length) await db.upsertEvents(userId, plan.eventRows);
        // Anything in the window that this run did not keep was cancelled, deleted, moved or renamed.
        await db.pruneEvents(userId, c.composio_id, timeMin, timeMax, plan.eventRows.map((e) => e.id));
        out.events += plan.eventRows.length;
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
