import test from 'node:test'; import assert from 'node:assert/strict';
import { readInterview, planMailEvents } from '../mailevents.js';
import { planSync } from '../plan.js';
import { classify } from '../classify.js';

const invite = '<b>Friday, November 20, 2026</b><p>01:00 PM to 02:00 PM Pacific Standard Time</p><a href="https://acme.webex.com/j.php?MTID=m2">Link</a> CoderPad';
test('an interview mail gives its day, time, link and whether it is a coding round', () => {
  assert.deepEqual(readInterview(invite, '2026-11-16T23:24:06Z'), { starts: '2026-11-20T21:00:00.000Z', ends: '2026-11-20T22:00:00.000Z', link: 'https://acme.webex.com/j.php?MTID=m2', coding: true });
  assert.equal(readInterview('interview on 3:00 PM EDTTue, Sep 29, 2026', '2026-09-28T10:00:00Z').starts, '2026-09-29T19:00:00.000Z');
  assert.equal(readInterview('let me know your availability next week', '2026-09-28T10:00:00Z'), null);
});
const roles = [
  { id: 'a', company: 'Acme', title: 'Engineer, Shortcuts', stage: 'Recruiter', applied_at: '2026-10-28T00:00:00Z' },
  { id: 'b', company: 'Acme', title: 'Engineer, Wallet', stage: 'Applied', applied_at: '2026-12-02T00:00:00Z' },
  { id: 'c', company: 'Acme', title: 'Engineer, Maps', stage: 'Applied', applied_at: '2026-12-02T00:00:00Z' }];
test('a mail-only interview becomes a calendar entry on its role and moves the role on', () => {
  const s = { id: 'm9', role_id: 'a', subject: 'Re: Acme Interview', from_domain: 'acme.com', received_at: '2026-11-16T23:24:06Z', kind: 'interview' };
  const made = planMailEvents({ signals: [s], bodies: new Map([['m9', { html: invite, threadId: 't9' }]]), roles, events: [], account: 'g' });
  assert.equal(made.eventRows[0].id, 'gm-t9'); assert.equal(made.eventRows[0].role_id, 'a'); assert.equal(made.eventRows[0].title, 'Acme Interview');
  assert.deepEqual(made.stageRows, [{ id: 'a', stage: 'Technical' }]);
  const dup = planMailEvents({ signals: [s], bodies: new Map([['m9', { html: invite, threadId: 't9' }]]), roles, events: [{ id: 'cal1', role_id: 'a', starts_at: '2026-11-20T21:00:00Z' }], account: 'g' });
  assert.equal(dup.eventRows.length, 0);
});
test('a reply that names no role stays with the role its conversation is about', () => {
  const p = planSync({ roles, priorSignals: [{ id: 'x', subject: 'Acme Interview - Tuesday', role_id: 'a' }], mails: [{ id: 'm1', subject: 'Re: Acme Interview - Tuesday', snippet: 'following up on your interview', from: 's@acme.com', date: '2026-11-10T15:00:00Z' }] });
  assert.equal(p.signalRows[0].role_id, 'a'); assert.equal(p.signalRows[0].confidence, 'high');
});
test('an assessment request that names no role is logged on each recent application there', () => {
  const p = planSync({ roles, mails: [{ id: 'm2', subject: 'Your Acme Assessment Request', snippet: '', from: 'no-reply@acme.com', date: '2026-12-03T20:00:00Z' }] });
  assert.deepEqual(p.signalRows.map((s) => [s.id, s.role_id]), [['m2', 'b'], ['m2~c', 'c']]);
  assert.deepEqual(p.trackRows.map((t) => t.first_response_kind), ['assessment', 'assessment']);
});
test('a second interview on a later day is past the recruiter stage', () => {
  const e = { id: 'e2', summary: 'Acme Shortcuts interview', start: { dateTime: '2026-11-20T15:00:00Z' }, end: { dateTime: '2026-11-20T16:00:00Z' }, attendees: [{ email: 'r@acme.com' }] };
  const p = planSync({ roles, events: [e], priorEvents: [{ id: 'e1', role_id: 'a', starts_at: '2026-11-10T15:00:00Z' }] });
  assert.deepEqual(p.stageRows, [{ id: 'a', stage: 'Technical' }]);
});
test('an assessment result that turns the candidate down is a rejection', () => {
  assert.equal(classify({ subject: 'Online assessment: Status update', snippet: 'we will not be moving you forward' }).kind, 'rejected');
});
test('the same title under a new role number is its own application', () => {
  const had = [{ id: 'x1', company: 'Apple', title: 'Xcode Source Editor Engineer', role_number: '200693792', stage: 'Applied' }];
  const p = planSync({ roles: had, mails: [{ id: 'm5', subject: 'Thanks for your interest in Apple.', snippet: 'We just received your resume for the following role: Xcode Source Editor Engineer 200694580. Thanks', from: 'a@email.apple.com', date: '2026-12-01T21:05:00Z' }] });
  assert.equal(p.roleRows.length, 1); assert.equal(p.roleRows[0].role_number, '200694580');
});
