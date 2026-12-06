// Matches a calendar event or an email to the applications it is about.
const DROP = new Set(['inc', 'llc', 'ltd', 'corp', 'co', 'financial', 'technologies', 'labs', 'usa']);
// Hosts that send or host on behalf of many companies: never evidence of one company.
export const SHARED = new Set(['greenhouse.io', 'greenhouse-mail.io', 'lever.co', 'ashbyhq.com', 'myworkday.com',
  'workday.com', 'myworkdayjobs.com', 'icims.com', 'smartrecruiters.com', 'jobvite.com', 'workable.com',
  'gmail.com', 'google.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'icloud.com',
  'calendly.com', 'zoom.us', 'linkedin.com', 'indeed.com', 'goodtime.io', 'modernloop.io', 'hackerrank.com',
  'codesignal.com', 'karat.io', 'coderpad.io']);

// Applicant-tracking systems that send on a company's behalf: trusted to be about a real application.
export const ATS = new Set(['greenhouse.io', 'greenhouse-mail.io', 'lever.co', 'ashbyhq.com', 'myworkday.com', 'workday.com',
  'myworkdayjobs.com', 'icims.com', 'smartrecruiters.com', 'jobvite.com', 'workable.com']);

// Words that say nothing about which role is meant.
const GENERIC = new Set(['software', 'engineer', 'engineering', 'developer', 'development', 'senior', 'staff', 'junior',
  'associate', 'principal', 'lead', 'full', 'stack', 'fullstack', 'frontend', 'backend', 'front', 'back', 'team',
  'role', 'position', 'call', 'interview', 'recruiter', 'screen', 'with', 'your', 'from', 'test']);

function plain(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

export function normalize(company) {
  const words = plain(company).split(' ').filter(Boolean);
  const kept = words.filter((w) => !DROP.has(w));
  return (kept.length ? kept : words).join(' ');
}

export function domainOf(from) {
  const m = String(from || '').toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})/);
  return m ? m[1] : '';
}

// "mail.figma.com" -> "figma.com"; "x.co.uk" -> "x.co.uk"
export function registrable(host) {
  const parts = String(host || '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (parts.length < 2) return '';
  const two = parts[parts.length - 1].length === 2 && ['co', 'com', 'org', 'ac', 'net'].includes(parts[parts.length - 2]);
  return parts.slice(two ? -3 : -2).join('.');
}

function hostOf(link) {
  try { return new URL(link).hostname; } catch { return ''; }
}

// True when the company's words appear in the text as whole words, written with a leading capital.
function named(text, company) {
  const want = company.split(' ');
  const words = String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[A-Za-z0-9]+/g) || [];
  for (let i = 0; i + want.length <= words.length; i++) {
    if (want.every((w, k) => words[i + k].toLowerCase() === w) && /[A-Z0-9]/.test(words[i][0])) return true;
  }
  return false;
}

export function matchRoles(roles, { text: rawText = '', domains = [] } = {}) {
  const text = String(rawText).replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  const regs = [...new Set(domains.map(registrable).filter((d) => d && !SHARED.has(d)))];
  const usable = (roles || []).filter((r) => normalize(r.company));
  let by = '';
  let hits = usable.filter((r) => {
    const squashed = normalize(r.company).replace(/ /g, '');
    const linkReg = registrable(hostOf(r.link));
    // "yahooinc.com" is Yahoo's own address.
    return regs.some((d) => d.split('.')[0].replace(/(inc|hq|corp)$/, '') === squashed || d.split('.')[0] === squashed || (linkReg && !SHARED.has(linkReg) && d === linkReg));
  });
  if (hits.length) by = 'domain';
  else {
    hits = usable.filter((r) => named(text, normalize(r.company)));
    if (hits.length) by = 'name';
  }
  if (hits.length > 1) {
    const t = ' ' + plain(text) + ' ';
    const narrowed = hits.filter((r) => plain(r.title) && t.includes(' ' + plain(r.title) + ' '));
    if (narrowed.length) hits = narrowed;
  }
  if (hits.length > 1) {
    const numbered = hits.filter((r) => r.role_number && String(text).includes(r.role_number));
    if (numbered.length) hits = numbered;
  }
  if (hits.length > 1) {
    // "Apple Watch recruiter call" belongs to the one Apple role with "Watch" in its title.
    const said = new Set(plain(text).split(' '));
    const score = (r) => [...new Set(plain(r.title).split(' '))]
      .filter((w) => w.length >= 4 && !GENERIC.has(w) && !normalize(r.company).split(' ').includes(w) && said.has(w)).length;
    const best = Math.max(...hits.map(score));
    const top = hits.filter((r) => score(r) === best);
    if (best > 0 && top.length === 1) hits = top;
    else if (best > 0) {
      // Still tied: the one already in interviews is the one a call is about.
      const live = top.filter((r) => ['Recruiter', 'Technical', 'Onsite', 'Offer'].includes(r.stage));
      if (live.length === 1) hits = live;
    }
  }
  return { roleIds: hits.map((r) => r.id), by };
}
