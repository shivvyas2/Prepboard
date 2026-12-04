import test from 'node:test'; import assert from 'node:assert/strict';
import { planSync } from '../plan.js';
const roles = [
  {id:'r1', company:'Chime', title:'Software Engineer, Growth', link:'', stage:'Applied'},
  {id:'r2', company:'Chime', title:'Software Engineer, Lending', link:'', stage:'Applied'},
  {id:'r3', company:'Figma', title:'Software Engineer - Full Stack', link:'', stage:'Applied'},
  {id:'r5', company:'Oura', title:'iOS Engineer', link:'', stage:'Technical'},
];
const now = new Date('2026-12-03T12:00:00Z');
const run = (o) => planSync({ roles, track: [], events: [], mails: [], account: '0209', now, ...o });
const ev = (o) => ({ id:'e1', status:'confirmed', summary:'Call', hangoutLink:'https://meet.google.com/abc-defg-hij', start:{dateTime:'2026-12-05T15:00:00Z'}, end:{dateTime:'2026-12-05T16:00:00Z'}, ...o });
const mail = (o) => ({ id:'m1', subject:'', snippet:'', from:'', date:'2026-12-02T10:00:00Z', ...o });

test('event with Meet link and company attendee', () => {
  const r = run({ events: [ev({ hangoutLink:'https://meet.google.com/abc-defg-hij', attendees:[{email:'me@gmail.com', self:true},{email:'sam@figma.com'}] })] });
  assert.equal(r.eventRows.length, 1);
  const e = r.eventRows[0];
  assert.equal(e.role_id, 'r3'); assert.equal(e.matched_by, 'domain'); assert.equal(e.meeting_link, 'https://meet.google.com/abc-defg-hij');
  assert.equal(e.account, '0209'); assert.equal(e.starts_at, '2026-12-05T15:00:00.000Z');
});
test('on-site interview with no link and no company is kept', () => {
  const e = run({ events: [ev({ summary:'Onsite interview', hangoutLink:undefined, location:'1 Main St' })] }).eventRows[0];
  assert.equal(e.meeting_link, ''); assert.equal(e.role_id, ''); assert.equal(e.matched_by, 'keyword'); assert.equal(e.location, '1 Main St');
});
test('unrelated event dropped', () => assert.equal(run({ events: [ev({ summary:'Dentist' })] }).eventRows.length, 0));
test('a link alone is not enough', () => assert.equal(run({ events: [ev({ summary:'Lunch', hangoutLink:'https://meet.google.com/abc-defg-hij' })] }).eventRows.length, 0));
test('all-day event dropped', () => assert.equal(run({ events: [ev({ summary:'Figma interview', start:{date:'2026-12-05'}, end:{date:'2026-12-06'} })] }).eventRows.length, 0));
test('cancelled event is removed', () => {
  const r = run({ events: [ev({ summary:'Figma interview', status:'cancelled' })] });
  assert.deepEqual(r.removeEventIds, ['e1']); assert.equal(r.eventRows.length, 0);
});
test('event matching two roles stays unassigned', () => assert.equal(run({ events: [ev({ summary:'Chime interview' })] }).eventRows[0].role_id, ''));
test('event with a bad date is skipped, others survive', () => {
  const r = run({ events: [ev({ id:'bad', summary:'Figma interview', start:{dateTime:'nope'} }), ev({ id:'ok', summary:'Figma interview' })] });
  assert.deepEqual(r.eventRows.map((e) => e.id), ['ok']);
});
test('ambiguous company mail is a low suggestion with no role', () => {
  const s = run({ mails: [mail({ subject:'Chime interview availability', from:'r@chime.com' })] }).signalRows[0];
  assert.equal(s.role_id, ''); assert.equal(s.confidence, 'low'); assert.equal(s.kind, 'interview');
});
test('interview mail moves furthest stage', () => {
  const r = run({ mails: [mail({ subject:'Interview availability', from:'Sam <sam@figma.com>' })] });
  assert.deepEqual(r.trackRows, [{ role_id:'r3', furthest_stage:'Recruiter', first_response_at:'2026-12-02T10:00:00.000Z', first_response_kind:'interview' }]);
  assert.equal(r.signalRows[0].role_id, 'r3'); assert.equal(r.signalRows[0].confidence, 'high');
});
test('rejection after an interview keeps the furthest stage', () => {
  const r = run({ track:[{role_id:'r3', furthest_stage:'Technical', first_response_at:'2026-11-20T00:00:00.000Z', first_response_kind:'interview'}],
    mails: [mail({ subject:'Update on your application', snippet:'Unfortunately we will not be moving forward', from:'x@figma.com' })] });
  assert.equal(r.signalRows[0].kind, 'rejected');
  assert.ok(r.trackRows.every((t) => t.furthest_stage === 'Technical'));
});
test('interview mail never lowers a stage the role already reached', () => {
  const r = run({ mails: [mail({ subject:'Interview availability', from:'x@oura.com' })] });
  assert.equal(r.trackRows[0].furthest_stage, 'Technical');
});
test('received mail is stored without a track row', () => {
  const r = run({ mails: [mail({ subject:'Thank you for applying to Figma', from:'no-reply@greenhouse-mail.io' })] });
  assert.equal(r.signalRows.length, 1); assert.equal(r.signalRows[0].kind, 'received'); assert.equal(r.trackRows.length, 0); assert.equal(r.roleRows.length, 0);
});
test('sender domain is stored and the snippet never is', () => {
  const r = run({ mails: [mail({ subject:'Interview availability', snippet:'SECRET-BODY-TEXT', from:'Figma Recruiting <jobs@figma.com>' })] });
  assert.equal(r.signalRows[0].from_domain, 'figma.com');
  assert.ok(!JSON.stringify(r).includes('SECRET-BODY-TEXT'));
});
test('unrelated mail is not stored', () => {
  const r = run({ mails: [mail({ subject:'Schedule your dental cleaning', from:'x@smiles.com' }), mail({ id:'m2', subject:'Your receipt', from:'x@shop.com' })] });
  assert.equal(r.signalRows.length, 0); assert.equal(r.roleRows.length, 0);
});
test('confirmation for an unknown company creates an application', () => {
  const r = run({ mails: [mail({ subject:'Thank you for applying to Stripe', from:'no-reply@greenhouse-mail.io' })] });
  assert.deepEqual(r.roleRows, [{ id:'gm-m1', company:'Stripe', title:'', stage:'Applied', source:'gmail', applied_at:'2026-12-02T10:00:00.000Z' }]);
  assert.equal(r.signalRows[0].role_id, 'gm-m1');
});
test('second mail about a new company attaches to the application just created', () => {
  const r = run({ mails: [
    mail({ id:'m2', subject:'Interview availability', from:'r@stripe.com', date:'2026-12-02T12:00:00Z' }),
    mail({ id:'m1', subject:'Thank you for applying to Stripe', from:'no-reply@greenhouse-mail.io', date:'2026-12-01T10:00:00Z' }),
  ] });
  assert.equal(r.roleRows.length, 1);
  assert.equal(r.signalRows.find((s) => s.id === 'm2').role_id, 'gm-m1');
  assert.equal(r.trackRows[0].role_id, 'gm-m1');
});
test('linkedin confirmation is marked linkedin', () => {
  const r = run({ mails: [mail({ subject:'Shiv, your application was sent to Notion', from:'LinkedIn <jobs-noreply@linkedin.com>' })] });
  assert.equal(r.roleRows[0].source, 'linkedin'); assert.equal(r.roleRows[0].company, 'Notion');
});
test('long subject is truncated', () => {
  const r = run({ mails: [mail({ subject:'Interview availability ' + 'x'.repeat(500), from:'a@figma.com' })] });
  assert.ok(r.signalRows[0].subject.length <= 200);
});

// ---- final review fixes ----
test('third-party mail naming a company is never a fact', () => {
  const r = run({ mails: [mail({ subject:'How to prepare for your Figma interview', from:'Glassdoor <noreply@glassdoor.com>' })] });
  assert.equal(r.signalRows[0].confidence, 'low'); assert.equal(r.trackRows.length, 0);
});
test('"unfortunately" about scheduling is not a rejection', () => {
  const r = run({ mails: [mail({ subject:'Re: our call', snippet:'Unfortunately Tuesday no longer works for me', from:'sam@figma.com' })] });
  assert.ok(r.signalRows.every((s) => s.kind !== 'rejected'));
});
test('non-job "received your application" mail creates nothing', () => {
  const r = run({ mails: [mail({ subject:'We have received your application', from:'Chase Card Services <no-reply@chase.com>' }), mail({ id:'m2', subject:'We have received your application', from:'USCIS <noreply@uscis.dhs.gov>' })] });
  assert.equal(r.roleRows.length, 0); assert.equal(r.signalRows.length, 0);
});
test('mail with no readable date is skipped, not stored with a null date', () => {
  const r = run({ mails: [mail({ subject:'Interview availability', from:'a@figma.com', date:'' })] });
  assert.equal(r.signalRows.length, 0);
});
test('company named only in an event description does not make it an interview', () => {
  const r = run({ roles:[{id:'ms', company:'Microsoft', title:'SWE', link:'', stage:'Applied'}], events: [ev({ summary:'Dentist', hangoutLink:undefined, description:'Join Microsoft Teams Meeting' })] });
  assert.equal(r.eventRows.length, 0);
});
test('own prep block and team offsite are not interviews', () => {
  const r = run({ events: [ev({ id:'p', summary:'Prep for Figma interview', hangoutLink:undefined }), ev({ id:'t', summary:'Team onsite planning', attendees:[{email:'x@work.com'}] })] });
  assert.equal(r.eventRows.length, 0);
});
