// Reads the company (and role title, when stated) out of an "application received" email.
import { domainOf, registrable, ATS, SHARED } from './match.js';

const ATS_NAMES = /^(greenhouse|lever|workday|ashby|linkedin|indeed|icims|smartrecruiters|jobvite|workable|no-?reply|notifications?)$/i;
const TEAM_WORDS = /\b(human resources|worldwide|recruiting|recruitment|careers?|talent|hiring|team|jobs|hr|people|acquisition|no-?reply|notifications?|at)\b/gi;

function clean(s) {
  return String(s || '').replace(/\s+/g, ' ').replace(/^[\s"'“(]+|[\s"'”)!.:,]+$/g, '').trim();
}
function company(s) {
  const cut = String(s || '').split(/[!|,(\[]| [-–—] | for (?:the|our|a) | has been | was /i)[0];
  const c = clean(cut).replace(/^the\s+/i, '');
  return c && c.length <= 60 ? c : '';
}

const decode = (s) => String(s || '').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/[‘’]/g, "'");
const NUMBER = /(?:\b(?:job|req(?:uisition)?|role|position)\s*(?:number|no\.?|id|#)?\s*[:#]?\s*)(\d{6,12})\b/i;
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

function tidyTitle(raw, company) {
  let t = decode(raw).replace(/\s+/g, ' ').trim()
    .replace(/\s*\((?:job|req|requisition|id|ref)\b[^)]*\)?\s*$/i, '') // "(ID: 3177934)", "(Job number #200040449"
    .replace(/^(?:position|role) of\s+/i, '')
    .replace(/\s+and (?:will|are|we|our)\b.*$/i, '')
    .replace(/\s*[-–—]?\s*\d{6,12}$/, '');
  if (company) t = t.replace(new RegExp(`\\s+(?:at|with) (?:the )?${String(company).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b.*$`, 'i'), '');
  t = t.replace(/^[\s"'“]+|[\s"'”!.:,]+$/g, '');
  if ((t.match(/\(/g) || []).length > (t.match(/\)/g) || []).length) t += ')';
  const co = String(company || '').trim();
  if (co && t.toLowerCase().startsWith(co.toLowerCase())) t = t.slice(co.length).replace(/^('s)?\s+(for (the |our )?)?/i, '');
  t = t.trim();
  if (t.length < 3 || t.length > 90 || !/[A-Z]/.test(t)) return '';
  if (co && squash(t) === squash(co)) return '';
  if (/^(a|an|the|this|that|your|our|one of)\b/i.test(t) && t.split(' ').length < 2) return '';
  return t;
}

// The role an email is about: its title and, when the company states one, its requisition number.
export function extractRole({ subject = '', snippet = '' } = {}, company = '') {
  const texts = [decode(subject), decode(snippet)];
  for (const t of texts) {
    // Apple: "for the following role: Xcode Source Editor Engineer 200694580." / "about the X - 200675289 role"
    let m = t.match(/following role:\s*(.+?)\s+(\d{6,12})\b/i) || t.match(/about the (.+?)\s*[-–—]\s*(\d{6,12}) role\b/i);
    if (m && tidyTitle(m[1], company)) return { title: tidyTitle(m[1], company), number: m[2] };
  }
  const number = (texts.join(' ').match(NUMBER) || [])[1] || '';
  for (const t of texts) {
    for (const m of t.matchAll(/(?:application|applying|applied) (?:for|to) (?:the |our |a )?([^.!?]{3,110}?)\s+(?:role|position|opening)\b/gi)) {
      const title = tidyTitle(m[1], company);
      if (title) return { title, number };
    }
  }
  for (const [i, t] of texts.entries()) {
    // A snippet is cut off mid-sentence, so only a subject may end the title by simply ending.
    const m = t.match(/application (?:for|to) (?:the |our )?([^.!?]{3,110}?) (?:at|with) [A-Z]/)
      || t.match(i === 0 ? /your application for (?:the |our )?([^.!?]{3,110}?)(?: has been\b|[.!]|$)/i
        : /your application for (?:the |our )?([^.!?]{3,110}?)(?: has been\b| and will\b|[.!])/i);
    const title = m ? tidyTitle(m[1], company) : '';
    if (title) return { title, number };
  }
  return { title: '', number };
}

const JOBISH = /\b(careers?|jobs?|recruit\w*|talent|hiring)\b/i;

export function extractApplication(mail = {}) {
  const found = findCompany(mail);
  if (!found) return null;
  const role = extractRole(mail, found.company);
  return { company: found.company, title: role.title || tidyTitle(found.title, found.company), number: role.number, source: found.source };
}

function findCompany({ subject = '', from = '', snippet = '' } = {}) {
  const s = decode(subject);
  const fromDomain = registrable(domainOf(from));
  const done = (c, title = '', source = 'gmail') => (c ? { company: c, title: clean(title), source } : null);

  let m = s.match(/application was sent to (.+)$/i);
  if (m && fromDomain === 'linkedin.com') return done(company(m[1]), '', 'linkedin');

  m = s.match(/(?:application|applying|applied) (?:for|to) (?:the |our )?(.+?)(?: role| position| opening)? (?:at|with) (.+)$/i);
  if (m) return done(company(m[2]), m[1]);

  m = s.match(/(?:applying|application|applied) (?:to|at|with) (.+)$/i);
  if (m) return done(company(m[1]));

  m = s.match(/your interest in (?:joining )?(.+)$/i);
  if (m && !/\b(role|position|opportunity|opening|job)\b/i.test(m[1])) return done(company(m[1]));

  const display = clean(String(from || '').split('<')[0].replace(TEAM_WORDS, ' '));
  // With no company in the subject, only an applicant-tracking system's display name is trusted:
  // "We received your application" from a bank or a government office is not a job application.
  if (ATS.has(fromDomain) && display && !display.includes('@') && !ATS_NAMES.test(display)) return done(company(display));
  // A company writing from its own address counts when the mail is plainly about a job:
  // a careers/jobs sender, "job application" in the subject, or a role it names.
  if (fromDomain && !SHARED.has(fromDomain)) {
    const jobish = JOBISH.test(from) || /\bjob application\b/i.test(s) || extractRole({ subject, snippet }).title;
    if (jobish) {
      const label = fromDomain.split('.')[0];
      const fromName = display && !display.includes('@') && !ATS_NAMES.test(display) ? company(display) : '';
      return done(fromName || label.charAt(0).toUpperCase() + label.slice(1));
    }
  }
  return null;
}
