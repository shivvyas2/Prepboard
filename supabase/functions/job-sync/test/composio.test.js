import test from 'node:test'; import assert from 'node:assert/strict';
import { toMail } from '../composio.js';
test('maps Composio gmail message', () => assert.deepEqual(
  toMail({ messageId: 'a1', subject: 'Hi', sender: 'X <x@y.com>', messageTimestamp: '2026-12-01T10:00:00Z', preview: { body: 'b'.repeat(900) } }),
  { id: 'a1', subject: 'Hi', from: 'X <x@y.com>', snippet: 'b'.repeat(400), date: '2026-12-01T10:00:00.000Z' }));
test('maps epoch millis and tolerates missing fields', () => {
  assert.equal(toMail({ id: 'a2', internalDate: '1796126400000' }).date, new Date(1796126400000).toISOString());
  assert.deepEqual(toMail({}), { id: '', subject: '', from: '', snippet: '', date: '' });
});
