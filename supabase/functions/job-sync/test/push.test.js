import test from 'node:test'; import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { newsFrom, sender } from '../push.js';

const roles = [{ id: 'r1', company: 'Stripe', title: 'iOS Engineer' }];

test('a new application and an email about a known one each make a notification', () => {
  const news = newsFrom({
    roles: [...roles, { id: 'gm-m2', company: 'Linear', title: 'Product Engineer' }],
    roleRows: [{ id: 'gm-m2', company: 'Linear', title: 'Product Engineer' }],
    signalRows: [{ id: 'm2', role_id: 'gm-m2', kind: 'received', subject: 'Thanks for applying' },
                 { id: 'm3', role_id: 'r1', kind: 'interview', subject: 'Schedule your interview' },
                 { id: 'm4', role_id: 'r1', kind: 'other', subject: 'Newsletter' }],
  });
  assert.deepEqual(news.map((n) => n.title), ['Application recorded: Linear', 'Stripe: Interview invite']);
  assert.equal(news[1].body, 'iOS Engineer · Schedule your interview');
});

test('the first read of an inbox announces nothing, and a busy run is capped', () => {
  const signalRows = Array.from({ length: 9 }, (_, i) => ({ id: `m${i}`, role_id: 'r1', kind: 'rejected', subject: 's' }));
  assert.deepEqual(newsFrom({ roles, signalRows, first: true }), []);
  const news = newsFrom({ roles, signalRows });
  assert.equal(news.length, 5);
  assert.equal(news[4].title, '5 more updates');
});

function fakeApple(answers) {
  const calls = [];
  return { calls, fetch: async (url, init) => {
    calls.push({ url, init });
    const a = answers[Math.min(calls.length - 1, answers.length - 1)];
    return { status: a.status, json: async () => ({ reason: a.reason }) };
  } };
}
const keyP8 = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const make = (apple) => sender({ keyP8, keyId: 'KEY', teamId: 'TEAM', topic: 'app.id', fetch: apple.fetch });

test('a push is signed and sent to the environment the device is on', async () => {
  const apple = fakeApple([{ status: 200 }]);
  const out = await make(apple)({ token: 'ab'.repeat(32), environment: 'sandbox' }, { title: 'T', body: 'B', role_id: 'r1' });
  assert.deepEqual(out, { result: 'sent', environment: 'sandbox' });
  assert.match(apple.calls[0].url, /^https:\/\/api\.sandbox\.push\.apple\.com\/3\/device\/(ab){32}$/);
  assert.equal(apple.calls[0].init.headers['apns-topic'], 'app.id');
  const [head, claims, sig] = apple.calls[0].init.headers.authorization.replace('bearer ', '').split('.');
  assert.deepEqual(JSON.parse(atob(head.replace(/-/g, '+').replace(/_/g, '/'))), { alg: 'ES256', kid: 'KEY' });
  assert.equal(JSON.parse(atob(claims.replace(/-/g, '+').replace(/_/g, '/'))).iss, 'TEAM');
  assert.ok(sig.length > 60);
  assert.deepEqual(JSON.parse(apple.calls[0].init.body).aps.alert, { title: 'T', body: 'B' });
});

test('a token saved under the wrong environment is retried on the other', async () => {
  const apple = fakeApple([{ status: 400, reason: 'BadDeviceToken' }, { status: 200 }]);
  const out = await make(apple)({ token: 'cd'.repeat(32), environment: 'production' }, { title: 'T', body: 'B' });
  assert.deepEqual(out, { result: 'sent', environment: 'sandbox' });
  assert.match(apple.calls[1].url, /sandbox/);
});

test('a token Apple no longer knows is reported gone; other failures are not', async () => {
  assert.equal((await make(fakeApple([{ status: 410, reason: 'Unregistered' }]))({ token: 'ef'.repeat(32), environment: 'production' }, {})).result, 'gone');
  assert.equal((await make(fakeApple([{ status: 400, reason: 'BadDeviceToken' }]))({ token: 'ef'.repeat(32), environment: 'production' }, {})).result, 'gone');
  assert.deepEqual(await make(fakeApple([{ status: 429, reason: 'TooManyRequests' }]))({ token: 'ef'.repeat(32), environment: 'production' }, {}), { result: 'failed', reason: 'TooManyRequests' });
});
