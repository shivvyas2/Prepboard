// The only file that talks to Composio.
//
// From docs.composio.dev (read 2026-12-03):
//   POST {BASE}/connected_accounts/link   {auth_config_id, user_id, callback_url} -> {redirect_url, connected_account_id}
//   GET  {BASE}/connected_accounts/{id}   -> {id, status}  ("ACTIVE" once the user finishes Google's consent)
//   DELETE {BASE}/connected_accounts/{id}
//   POST {BASE}/tools/execute/{TOOL_SLUG} {connected_account_id, user_id, arguments} -> {data, error, successful}
//   Header: x-api-key
// NOT YET VERIFIED against a live key: the tool slugs GMAIL_FETCH_EMAILS / GOOGLECALENDAR_EVENTS_LIST, their
// argument names and the exact shape of `data`. The mappers below accept the shapes Composio has used
// (messages[].messageId/sender/messageTimestamp/preview, items[] of Google event objects). Check on first run.
const BASE = 'https://backend.composio.dev/api/v3.1';

async function call(apiKey, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Composio ${method} ${path.split('?')[0].replace(/ca_[\w-]+/, 'ca_…')} failed: ${res.status}`);
  return res.status === 204 ? {} : await res.json().catch(() => ({}));
}

async function execute(apiKey, slug, { userId, connectionId, args }) {
  const out = await call(apiKey, 'POST', `/tools/execute/${slug}`, { user_id: userId, connected_account_id: connectionId, arguments: args });
  if (out.successful === false) throw new Error(`Composio ${slug} failed: ${String(out.error || 'unknown').slice(0, 120)}`);
  return out.data?.response_data || out.data || {};
}

export function client(apiKey) {
  return {
    async createLink({ authConfigId, userId, callbackUrl }) {
      const out = await call(apiKey, 'POST', '/connected_accounts/link', { auth_config_id: authConfigId, user_id: userId, callback_url: callbackUrl });
      return { id: out.connected_account_id, redirectUrl: out.redirect_url };
    },
    async status(id) {
      return (await call(apiKey, 'GET', `/connected_accounts/${encodeURIComponent(id)}`)).status || '';
    },
    async remove(id) {
      try { await call(apiKey, 'DELETE', `/connected_accounts/${encodeURIComponent(id)}`); } catch (e) {
        if (!/failed: 404$/.test(e.message)) throw e;
      }
    },
    async listEvents({ userId, connectionId, timeMin, timeMax }) {
      const events = [];
      let pageToken;
      for (let page = 0; page < 12; page++) {
        const data = await execute(apiKey, 'GOOGLECALENDAR_EVENTS_LIST', {
          userId, connectionId,
          args: { calendarId: 'primary', timeMin, timeMax, singleEvents: true, showDeleted: true, maxResults: 250, ...(pageToken ? { pageToken } : {}) },
        });
        events.push(...(data.items || data.events || []));
        pageToken = data.nextPageToken;
        if (!pageToken) break;
      }
      return events;
    },
    // The full text of one message, for reading an interview's day and time.
    async readMail({ userId, connectionId, id }) {
      const data = await execute(apiKey, 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID', { userId, connectionId, args: { message_id: id, format: 'full' } });
      return { html: String(data.messageText || ''), threadId: String(data.threadId || '') };
    },
    async searchMail({ userId, connectionId, query, max }) {
      const mails = [];
      let pageToken;
      while (mails.length < max) {
        const data = await execute(apiKey, 'GMAIL_FETCH_EMAILS', {
          userId, connectionId,
          args: { query, max_results: Math.min(100, max - mails.length), include_payload: false, verbose: false, ...(pageToken ? { page_token: pageToken } : {}) },
        });
        const batch = data.messages || data.emails || [];
        mails.push(...batch.map(toMail).filter((m) => m.id));
        pageToken = data.nextPageToken || data.next_page_token;
        if (!pageToken || !batch.length) break;
      }
      return mails;
    },
  };
}

export function toMail(m) {
  const raw = m.messageTimestamp ?? m.internalDate ?? m.date ?? '';
  const ms = /^\d+$/.test(String(raw)) ? Number(raw) : Date.parse(raw);
  return {
    id: m.messageId || m.id || '',
    subject: m.subject || m.preview?.subject || '',
    from: m.sender || m.from || '',
    snippet: String(m.preview?.body || m.snippet || m.messageText || '').slice(0, 400),
    date: Number.isFinite(ms) ? new Date(ms).toISOString() : '',
  };
}
