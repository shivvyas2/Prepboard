import test from 'node:test'; import assert from 'node:assert/strict';
import { syncUser, mailQuery } from '../sync.js';
const now = new Date('2026-12-03T12:00:00Z');
function fakeDb(o = {}) {
  const log = { roles: [], events: [], removed: [], signals: [], track: [], state: [], synced: [] };
  return { log,
    roles: async () => o.roles || [], track: async () => [], signalIds: async () => o.seen || [],
    connections: async () => o.connections || [],
    insertRoles: async (_u, rows) => { log.roles.push(...rows); },
    upsertEvents: async (_u, rows) => { log.events.push(...rows); },
    pruneEvents: async (_u, account, from, to, keep) => { log.pruned = { account, from, to, keep }; },
    insertSignals: async (_u, rows) => { log.signals.push(...rows); },
    upsertTrack: async (_u, rows) => { log.track.push(...rows); },
    setState: async (_u, source, account, s) => { log.state.push({ source, account, ...s }); },
    markSynced: async (_u, id) => { log.synced.push(id); },
    nameRoles: async (_u, rows) => { log.named = [...(log.named || []), ...rows]; },
    advanceStages: async (_u, rows) => { log.stages = [...(log.stages || []), ...rows]; },
  };
}
const gmail = { composio_id: 'ca_g', toolkit: 'gmail', synced_once: true };
const cal = { composio_id: 'ca_c', toolkit: 'googlecalendar', synced_once: true };
const confirmation = { id: 'm1', subject: 'Thank you for applying to Stripe', snippet: '', from: 'no-reply@greenhouse-mail.io', date: '2026-12-01T10:00:00Z' };
const stripeCall = { id: 'e1', status: 'confirmed', summary: 'Intro call', start: { dateTime: '2026-12-05T15:00:00Z' }, end: { dateTime: '2026-12-05T16:00:00Z' }, attendees: [{ email: 'r@stripe.com' }] };

test('mail creates an application, then the calendar matches it in the same run', async () => {
  const db = fakeDb({ connections: [cal, gmail] });
  const out = await syncUser({ db, userId: 'u', now, composio: { searchMail: async () => [confirmation], listEvents: async () => [stripeCall] } });
  assert.equal(db.log.roles[0].company, 'Stripe');
  assert.equal(db.log.events[0].role_id, 'gm-m1'); assert.equal(db.log.events[0].account, 'ca_c');
  assert.deepEqual(out.errors, []);
  assert.deepEqual(db.log.state.map((s) => [s.source, s.ok]), [['gmail', true], ['calendar', true]]);
});
test('one source failing does not stop the other, and nothing is deleted', async () => {
  const db = fakeDb({ connections: [gmail, cal], roles: [{ id: 'r', company: 'Stripe', title: '', link: '', stage: 'Applied' }] });
  const out = await syncUser({ db, userId: 'u', now, composio: { searchMail: async () => { throw new Error('Composio 401 for GMAIL_FETCH_EMAILS'); }, listEvents: async () => [stripeCall] } });
  assert.equal(db.log.events.length, 1); assert.equal(out.errors.length, 1);
  const g = db.log.state.find((s) => s.source === 'gmail');
  assert.equal(g.ok, false); assert.match(g.error, /401/);
});
test('mail already turned into a signal is not processed again', async () => {
  const db = fakeDb({ connections: [gmail], seen: ['m1'] });
  await syncUser({ db, userId: 'u', now, composio: { searchMail: async () => [confirmation], listEvents: async () => [] } });
  assert.equal(db.log.roles.length, 0); assert.equal(db.log.signals.length, 0);
});
test('first sync reads 90 days and is then marked done; later syncs read 14', async () => {
  const seen = [];
  const composio = { searchMail: async (a) => { seen.push(a); return []; }, listEvents: async () => [] };
  const db = fakeDb({ connections: [{ ...gmail, synced_once: false }] });
  await syncUser({ db, userId: 'u', now, composio });
  assert.match(seen[0].query, /newer_than:90d/); assert.equal(seen[0].max, 400); assert.deepEqual(db.log.synced, ['ca_g']);
  await syncUser({ db: fakeDb({ connections: [gmail] }), userId: 'u', now, composio });
  assert.match(seen[1].query, /newer_than:14d/); assert.equal(seen[1].max, 100);
});
test('calendar window is 30 days back to 45 days ahead', async () => {
  let args; const db = fakeDb({ connections: [cal] });
  await syncUser({ db, userId: 'u', now, composio: { searchMail: async () => [], listEvents: async (a) => { args = a; return []; } } });
  assert.equal(args.timeMin, '2026-11-03T12:00:00.000Z'); assert.equal(args.timeMax, '2027-01-17T12:00:00.000Z'); assert.equal(args.connectionId, 'ca_c');
});
test('no connections does nothing', async () => {
  const db = fakeDb();
  const out = await syncUser({ db, userId: 'u', now, composio: {} });
  assert.deepEqual(out, { roles: 0, events: 0, signals: 0, skipped: 0, errors: [], news: [] }); assert.equal(db.log.state.length, 0);
});
test('error text stored is short', async () => {
  const db = fakeDb({ connections: [gmail] });
  await syncUser({ db, userId: 'u', now, composio: { searchMail: async () => { throw new Error('x'.repeat(900)); } } });
  assert.ok(db.log.state[0].error.length <= 200);
});
test('mail query excludes promotions', () => assert.match(mailQuery(14), /-category:promotions/));

test('events no longer on the calendar are pruned from the fetched window', async () => {
  const db = fakeDb({ connections: [cal], roles: [{ id: 'r', company: 'Stripe', title: '', link: '', stage: 'Applied' }] });
  await syncUser({ db, userId: 'u', now, composio: { listEvents: async () => [stripeCall] } });
  assert.deepEqual(db.log.pruned, { account: 'ca_c', from: '2026-11-03T12:00:00.000Z', to: '2027-01-17T12:00:00.000Z', keep: ['e1'] });
});
test('a failed calendar fetch prunes nothing', async () => {
  const db = fakeDb({ connections: [cal] });
  await syncUser({ db, userId: 'u', now, composio: { listEvents: async () => { throw new Error('boom'); } } });
  assert.equal(db.log.pruned, undefined);
});

const feed = { composio_id: 'ics-1', toolkit: 'ics', synced_once: true };
test('a calendar added by link is read through the feed reader, not Composio', async () => {
  const db = fakeDb({ connections: [feed], roles: [{ id: 'r', company: 'Stripe', title: '', link: '', stage: 'Applied' }] });
  db.feedUrl = async (_u, id) => (id === 'ics-1' ? 'https://example.org/cal.ics' : '');
  let asked;
  const out = await syncUser({ db, userId: 'u', now,
    composio: { searchMail: async () => [], listEvents: async () => { throw new Error('must not be called'); } },
    feeds: { events: async (a) => { asked = a; return { events: [stripeCall], skipped: 2 }; } } });
  assert.equal(asked.url, 'https://example.org/cal.ics');
  assert.ok(asked.timeMin < asked.timeMax);
  assert.deepEqual(db.log.events.map((e) => [e.id, e.account, e.role_id]), [['e1', 'ics-1', 'r']]);
  assert.equal(db.log.pruned.account, 'ics-1');
  assert.deepEqual(db.log.state.map((s) => [s.source, s.account, s.ok]), [['calendar', 'ics-1', true]]);
  assert.equal(out.events, 1); assert.equal(out.skipped, 2); assert.deepEqual(out.errors, []);
});
test('a calendar link that stops working is recorded and the other calendars still sync', async () => {
  const db = fakeDb({ connections: [feed, cal], roles: [{ id: 'r', company: 'Stripe', title: '', link: '', stage: 'Applied' }] });
  db.feedUrl = async () => 'https://example.org/cal.ics';
  const out = await syncUser({ db, userId: 'u', now,
    composio: { searchMail: async () => [], listEvents: async () => [stripeCall] },
    feeds: { events: async () => { throw new Error('The calendar link answered 404.'); } } });
  assert.deepEqual(db.log.state.map((s) => [s.account, s.ok]), [['ics-1', false], ['ca_c', true]]);
  assert.match(out.errors[0], /404/);
  assert.equal(out.events, 1);
});

test('the first calendar read goes back six months and is then marked done', async () => {
  let args; const db = fakeDb({ connections: [{ ...cal, synced_once: false }] });
  await syncUser({ db, userId: 'u', now, composio: { searchMail: async () => [], listEvents: async (a) => { args = a; return []; } } });
  assert.equal(args.timeMin, '2026-06-06T12:00:00.000Z'); assert.deepEqual(db.log.synced, ['ca_c']);
});
test('an interview on the calendar moves the application on from Applied', async () => {
  const db = fakeDb({ connections: [cal], roles: [{ id: 'r', company: 'Stripe', title: '', link: '', stage: 'Applied' }] });
  await syncUser({ db, userId: 'u', now, composio: { searchMail: async () => [], listEvents: async () => [{ ...stripeCall, summary: 'Stripe technical interview', created: '2026-11-28T09:00:00Z' }] } });
  assert.deepEqual(db.log.stages, [{ id: 'r', stage: 'Technical' }]);
  assert.deepEqual(db.log.track, [{ role_id: 'r', furthest_stage: 'Technical', first_response_at: '2026-11-28T09:00:00.000Z', first_response_kind: 'interview' }]);
});
