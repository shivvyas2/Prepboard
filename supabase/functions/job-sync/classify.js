// Sorts a job email into a kind by fixed phrases. The snippet is read here and never stored.
const ALERT = /\bnew jobs?\b|\bjob alerts?\b|jobs? (for you|you may|recommended|matching)|recommended for you|\bdigest\b|\bnewsletter\b|\bwebinar\b/;
const KINDS = [
  ['rejected', ['not moving forward', 'not to move forward', 'not be moving forward', 'decided not to',
    'other candidates', 'will not be proceeding', 'position has been filled', 'pursue other applicants']],
  ['received', ['received your application', 'thank you for applying', 'thanks for applying', 'application received',
    'we have received', 'your application was sent', 'thank you for your application', 'thank you for your interest', 'thanks for your interest', 'received your resume']],
  ['assessment', ['assessment', 'hackerrank', 'codesignal', 'coding challenge', 'take-home', 'take home', 'online test']],
  ['interview', ['schedule', 'availability', 'phone screen', 'recruiter screen', 'interview']],
];

export function classify({ subject = '', snippet = '' } = {}) {
  const s = String(subject || '').toLowerCase();
  const b = String(snippet || '').toLowerCase();
  if (ALERT.test(s)) return { kind: 'other', confidence: 'low' };
  // A rejection anywhere wins. After that the subject decides: "[Update] Your Assessment Request"
  // is an assessment even when the body opens with "thank you for applying".
  const NO = /not (be )?(moving|proceeding|progressing)( you| your application| your candidacy)? forward|not (be )?moving (you )?forward/;
  if (KINDS[0][1].some((p) => s.includes(p) || b.includes(p)) || NO.test(s) || NO.test(b)) return { kind: 'rejected', confidence: 'high' };
  for (const [kind, phrases] of KINDS) {
    if (phrases.some((p) => s.includes(p))) return { kind, confidence: 'high' };
  }
  for (const [kind, phrases] of KINDS) {
    if (phrases.some((p) => b.includes(p))) return { kind, confidence: kind !== 'interview' ? 'high' : 'low' };
  }
  return { kind: 'other', confidence: 'low' };
}
