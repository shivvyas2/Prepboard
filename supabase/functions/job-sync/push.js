// Push notifications to the tracker's iPhone app through Apple's push service.
// `newsFrom` is pure; `sender` takes its key, fetch and clock so it can be tested without a network.

const LABEL = { interview: 'Interview invite', assessment: 'Assessment invite', rejected: 'Rejection', received: 'Application received', offer: 'Offer' };
const cut = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

// One notification per new application and per new email about one. A first read of an inbox announces nothing,
// and a busy run is capped so a phone never gets a wall of alerts.
export function newsFrom({ roleRows = [], signalRows = [], roles = [], first = false, max = 5 }) {
  if (first) return [];
  const byId = new Map(roles.map((r) => [r.id, r]));
  const news = [];
  const fresh = new Set(roleRows.map((r) => r.id));
  for (const r of roleRows) {
    news.push({ title: `Application recorded: ${cut(r.company, 40)}`, body: cut(r.title, 120) || 'Added from your mail.', role_id: r.id });
  }
  for (const s of signalRows) {
    // The confirmation that created an application is already announced above.
    if (s.kind === 'received' && fresh.has(s.role_id)) continue;
    if (s.kind === 'other') continue;
    const role = byId.get(s.role_id);
    const label = LABEL[s.kind] || 'Update';
    news.push({
      title: role ? `${cut(role.company, 40)}: ${label}` : label,
      body: cut([role && role.title, s.subject].filter(Boolean).join(' · '), 160),
      role_id: s.role_id || '',
    });
  }
  if (news.length <= max) return news;
  return [...news.slice(0, max - 1), { title: `${news.length - (max - 1)} more updates`, body: 'Open the tracker to see them all.', role_id: '' }];
}

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const HOST = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };

// Apple accepts one provider token for up to an hour; it is rebuilt after 40 minutes.
export function sender({ keyP8, keyId, teamId, topic, fetch: doFetch = fetch, now = () => Date.now() }) {
  let cached = { token: '', at: 0 };
  async function providerToken() {
    if (cached.token && now() - cached.at < 40 * 60 * 1000) return cached.token;
    const pem = String(keyP8).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
    const head = `${enc({ alg: 'ES256', kid: keyId })}.${enc({ iss: teamId, iat: Math.floor(now() / 1000) })}`;
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(head));
    cached = { token: `${head}.${b64url(sig)}`, at: now() };
    return cached.token;
  }
  async function post(environment, token, note) {
    const res = await doFetch(`${HOST[environment]}/3/device/${token}`, {
      method: 'POST',
      headers: { authorization: `bearer ${await providerToken()}`, 'apns-topic': topic, 'apns-push-type': 'alert', 'apns-priority': '10' },
      body: JSON.stringify({ aps: { alert: { title: note.title, body: note.body }, sound: 'default' }, role_id: note.role_id || '' }),
    });
    const reason = res.status === 200 ? '' : (await res.json().catch(() => ({}))).reason || `HTTP ${res.status}`;
    return { status: res.status, reason };
  }
  // Returns what happened to the device: 'sent', 'gone' (the token should be forgotten), or 'failed'.
  // A token saved under the wrong environment is retried on the other one, and `environment` says which worked.
  return async function send(device, note) {
    let environment = device.environment === 'sandbox' ? 'sandbox' : 'production';
    let r = await post(environment, device.token, note);
    if (r.status === 400 && r.reason === 'BadDeviceToken') {
      environment = environment === 'sandbox' ? 'production' : 'sandbox';
      r = await post(environment, device.token, note);
    }
    if (r.status === 200) return { result: 'sent', environment };
    if (r.status === 410 || r.reason === 'BadDeviceToken' || r.reason === 'Unregistered') return { result: 'gone', reason: r.reason };
    return { result: 'failed', reason: r.reason };
  };
}
