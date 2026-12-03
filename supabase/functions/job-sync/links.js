// Finds the link to click to join an interview from a Google Calendar event.
const HOSTS = ['zoom.us', 'meet.google.com', 'teams.microsoft.com', 'teams.live.com', 'webex.com', 'whereby.com',
  'chime.aws', 'bluejeans.com', 'gotomeeting.com', 'codesignal.com', 'coderpad.io', 'hackerrank.com', 'karat.io',
  'brighthire.ai'];

function https(u) {
  try { return new URL(u).protocol === 'https:'; } catch { return false; }
}
function known(u) {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return HOSTS.some((k) => h === k || h.endsWith('.' + k));
  } catch { return false; }
}
function urls(text) {
  return (String(text || '').replace(/&amp;/g, '&').match(/https:\/\/[^\s"'<>]+/g) || [])
    .map((u) => u.replace(/[.,)\]]+$/, ''));
}

export function meetingLink(event) {
  const e = event || {};
  if (e.hangoutLink && https(e.hangoutLink)) return e.hangoutLink;
  const video = (e.conferenceData?.entryPoints || []).find((p) => p.entryPointType === 'video' && https(p.uri));
  if (video) return video.uri;
  for (const text of [e.location, e.description]) {
    const hit = urls(text).find((u) => https(u) && known(u));
    if (hit) return hit;
  }
  return '';
}
