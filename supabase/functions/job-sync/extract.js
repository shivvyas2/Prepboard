// Reads the company (and role title, when stated) out of an "application received" email.
import { domainOf, registrable, ATS } from './match.js';

const ATS_NAMES = /^(greenhouse|lever|workday|ashby|linkedin|indeed|icims|smartrecruiters|jobvite|workable|no-?reply|notifications?)$/i;
const TEAM_WORDS = /\b(recruiting|recruitment|careers?|talent|hiring|team|jobs|hr|people|acquisition|no-?reply|notifications?|at)\b/gi;

function clean(s) {
  return String(s || '').replace(/\s+/g, ' ').replace(/^[\s"'“(]+|[\s"'”)!.:,]+$/g, '').trim();
}
function company(s) {
  const cut = String(s || '').split(/[!|,]| [-–—] | for (?:the|our|a) | has been | was /i)[0];
  const c = clean(cut);
  return c && c.length <= 60 ? c : '';
}

export function extractApplication({ subject = '', from = '' } = {}) {
  const s = String(subject || '');
  const fromDomain = registrable(domainOf(from));
  const done = (c, title = '', source = 'gmail') => (c ? { company: c, title: clean(title), source } : null);

  let m = s.match(/application was sent to (.+)$/i);
  if (m && fromDomain === 'linkedin.com') return done(company(m[1]), '', 'linkedin');

  m = s.match(/(?:application|applying|applied) (?:for|to) (?:the |our )?(.+?)(?: role| position| opening)? (?:at|with) (.+)$/i);
  if (m) return done(company(m[2]), m[1]);

  m = s.match(/(?:applying|application|applied) (?:to|at|with) (.+)$/i);
  if (m) return done(company(m[1]));

  const display = clean(String(from || '').split('<')[0].replace(TEAM_WORDS, ' '));
  // With no company in the subject, only an applicant-tracking system's display name is trusted:
  // "We received your application" from a bank or a government office is not a job application.
  if (ATS.has(fromDomain) && display && !display.includes('@') && !ATS_NAMES.test(display)) return done(company(display));
  return null;
}
