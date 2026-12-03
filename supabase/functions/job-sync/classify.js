// Sorts a job email into a kind by fixed phrases. The snippet is read here and never stored.
const ALERT = /\bnew jobs?\b|\bjob alerts?\b|jobs? (for you|you may|recommended|matching)|recommended for you|\bdigest\b|\bnewsletter\b|\bwebinar\b/;
const KINDS = [
  ['rejected', ['unfortunately', 'not moving forward', 'not to move forward', 'not be moving forward', 'decided not to',
    'other candidates', 'will not be proceeding', 'position has been filled', 'pursue other applicants']],
  ['received', ['received your application', 'thank you for applying', 'thanks for applying', 'application received',
    'we have received', 'your application was sent', 'thank you for your application', 'thank you for your interest']],
  ['assessment', ['assessment', 'hackerrank', 'codesignal', 'coding challenge', 'take-home', 'take home', 'online test']],
  ['interview', ['schedule', 'availability', 'phone screen', 'recruiter screen', 'interview']],
];

export function classify({ subject = '', snippet = '' } = {}) {
  const s = String(subject || '').toLowerCase();
  const b = String(snippet || '').toLowerCase();
  if (ALERT.test(s)) return { kind: 'other', confidence: 'low' };
  for (const [kind, phrases] of KINDS) {
    const inSubject = phrases.some((p) => s.includes(p));
    const inBody = phrases.some((p) => b.includes(p));
    if (!inSubject && !inBody) continue;
    const confidence = inSubject || kind !== 'interview' ? 'high' : 'low';
    return { kind, confidence };
  }
  return { kind: 'other', confidence: 'low' };
}
