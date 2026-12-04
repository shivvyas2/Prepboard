import test from 'node:test'; import assert from 'node:assert/strict';
import { parseIcs, feedUrl } from '../ics.js';

const wrap = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flat(), 'END:VCALENDAR'].join('\r\n');
const ev = (lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
const win = { from: '2026-12-01T00:00:00Z', to: '2027-01-15T00:00:00Z' };

test('a UTC event becomes a Google-shaped event', () => {
  const [e] = parseIcs(wrap(ev(['UID:abc-1', 'SUMMARY:Stripe interview', 'DTSTART:20261204T200000Z', 'DTEND:20261204T210000Z',
    'LOCATION:https://zoom.us/j/123', 'DESCRIPTION:Join here\\, on time', 'ORGANIZER;CN=Ann:mailto:ann@stripe.com', 'ATTENDEE;CN=Me:mailto:me@gmail.com'])), win).events;
  assert.equal(e.id, 'abc-1');
  assert.equal(e.summary, 'Stripe interview');
  assert.equal(e.start.dateTime, '2026-12-04T20:00:00.000Z');
  assert.equal(e.end.dateTime, '2026-12-04T21:00:00.000Z');
  assert.equal(e.location, 'https://zoom.us/j/123');
  assert.equal(e.description, 'Join here, on time');
  assert.equal(e.organizer.email, 'ann@stripe.com');
  assert.deepEqual(e.attendees, [{ email: 'me@gmail.com' }]);
});

test('a time with a zone name is converted, in winter and in summer', () => {
  const out = parseIcs(wrap(
    ev(['UID:w', 'SUMMARY:Winter', 'DTSTART;TZID=America/New_York:20261204T150000', 'DTEND;TZID=America/New_York:20261204T160000']),
    ev(['UID:s', 'SUMMARY:Summer', 'DTSTART;TZID=America/New_York:20260704T150000', 'DTEND;TZID=America/New_York:20260704T160000']),
  ), { from: '2026-01-01T00:00:00Z', to: '2027-01-01T00:00:00Z' }).events;
  assert.equal(out.find((e) => e.id === 'w').start.dateTime, '2026-12-04T20:00:00.000Z');
  assert.equal(out.find((e) => e.id === 's').start.dateTime, '2026-07-04T19:00:00.000Z');
});

test('Outlook zone names are understood', () => {
  const [e] = parseIcs(wrap(ev(['UID:o', 'SUMMARY:Call', 'DTSTART;TZID=Pacific Standard Time:20261204T100000', 'DTEND;TZID=Pacific Standard Time:20261204T103000'])), win).events;
  assert.equal(e.start.dateTime, '2026-12-04T18:00:00.000Z');
});

test('an unknown zone is skipped and reported, never guessed', () => {
  const out = parseIcs(wrap(ev(['UID:x', 'SUMMARY:Call', 'DTSTART;TZID=Mars/Olympus:20261204T100000', 'DTEND;TZID=Mars/Olympus:20261204T103000'])), win);
  assert.equal(out.events.length, 0);
  assert.equal(out.skipped, 1);
});

test('folded lines are joined and a missing end defaults to one hour', () => {
  const [e] = parseIcs(wrap(ev(['UID:f', 'SUMMARY:Figma techni', ' cal interview', 'DTSTART:20261205T170000Z'])), win).events;
  assert.equal(e.summary, 'Figma technical interview');
  assert.equal(e.end.dateTime, '2026-12-05T18:00:00.000Z');
});

test('all-day, out-of-window and cancelled events', () => {
  const out = parseIcs(wrap(
    ev(['UID:day', 'SUMMARY:Holiday', 'DTSTART;VALUE=DATE:20261225', 'DTEND;VALUE=DATE:20261226']),
    ev(['UID:old', 'SUMMARY:Old interview', 'DTSTART:20250101T100000Z', 'DTEND:20250101T110000Z']),
    ev(['UID:gone', 'SUMMARY:Cancelled interview', 'STATUS:CANCELLED', 'DTSTART:20261206T100000Z', 'DTEND:20261206T110000Z']),
  ), win).events;
  assert.deepEqual(out.map((e) => [e.id, e.status]), [['gone', 'cancelled']]);
});

test('a weekly repeat yields the occurrences inside the window', () => {
  const out = parseIcs(wrap(ev(['UID:r', 'SUMMARY:Recruiter sync', 'DTSTART:20261130T150000Z', 'DTEND:20261130T153000Z', 'RRULE:FREQ=WEEKLY;COUNT=4'])), win).events;
  assert.deepEqual(out.map((e) => e.start.dateTime), ['2026-12-07T15:00:00.000Z', '2026-12-14T15:00:00.000Z', '2026-12-21T15:00:00.000Z']);
  assert.equal(new Set(out.map((e) => e.id)).size, 3);
});

test('text that is not a calendar is refused', () => {
  assert.throws(() => parseIcs('<html>Sign in</html>', win), /not a calendar/i);
});

test('feedUrl accepts calendar links and refuses unsafe ones', () => {
  assert.equal(feedUrl('webcal://p12-caldav.icloud.com/published/2/abc'), 'https://p12-caldav.icloud.com/published/2/abc');
  assert.equal(feedUrl(' https://outlook.office365.com/owa/calendar/x/y/calendar.ics '), 'https://outlook.office365.com/owa/calendar/x/y/calendar.ics');
  for (const bad of ['http://example.com/a.ics', 'https://localhost/a.ics', 'https://127.0.0.1/a.ics', 'https://10.0.0.5/a.ics', 'https://[::1]/a.ics',
    'https://foo.internal/a.ics', 'https://user:pw@example.com/a.ics', 'ftp://example.com/a.ics', 'not a url', '', 'https://example.com:8443/a.ics']) {
    assert.equal(feedUrl(bad), '', bad);
  }
});
