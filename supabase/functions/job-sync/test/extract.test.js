import test from 'node:test'; import assert from 'node:assert/strict';
import { extractApplication } from '../extract.js';
const x = (subject, from = 'no-reply@us.greenhouse-mail.io') => extractApplication({ subject, from });
test('applying to', () => assert.deepEqual(x('Thank you for applying to Chime'), {company:'Chime', title:'', number:'', source:'gmail'}));
test('trailing punctuation', () => assert.equal(x('Thank you for applying to Affirm!').company, 'Affirm'));
test('title at company', () => assert.deepEqual(x('Your application for Software Engineer, iOS at Ramp'), {company:'Ramp', title:'Software Engineer, iOS', number:'', source:'gmail'}));
test('the … role at', () => assert.deepEqual(x('We received your application for the Software Engineer role at MongoDB'), {company:'MongoDB', title:'Software Engineer', number:'', source:'gmail'}));
test('application to company', () => assert.equal(x('Thank you for your application to Asana').company, 'Asana'));
test('company then dash', () => assert.equal(x('Thanks for applying to Roblox - Software Engineer').company, 'Roblox'));
test('company for the role', () => assert.equal(x('Thank you for applying to Jane Street for the SWE role').company, 'Jane Street'));
test('linkedin', () => assert.deepEqual(x('Shiv, your application was sent to Notion', 'LinkedIn <jobs-noreply@linkedin.com>'), {company:'Notion', title:'', number:'', source:'linkedin'}));
test('ATS sender shows the company as its display name', () => assert.equal(x('Application received', 'Stripe Recruiting <no-reply@us.greenhouse-mail.io>').company, 'Stripe'));
test('company-domain sender with no naming subject creates nothing', () => assert.equal(x('Application received', 'Chase Card Services <no-reply@chase.com>'), null));
test('applying to the role at company', () => assert.deepEqual(x('Thanks for applying to the Software Engineer role at Stripe'), {company:'Stripe', title:'Software Engineer', number:'', source:'gmail'}));
test('trailing name is cut', () => assert.equal(x('Thank you for applying to Stripe, Shiv').company, 'Stripe'));
test('has been received is cut', () => assert.equal(x('Your application to Notion has been received').company, 'Notion'));
test('shared sender, no company', () => assert.equal(x('Application received'), null));
test('ATS display name is not a company', () => assert.equal(x('Application received', 'Greenhouse <no-reply@greenhouse.io>'), null));
test('absurdly long capture is refused', () => assert.equal(x('Thank you for applying to ' + 'a'.repeat(90)), null));
test('company name is cleaned of a leading "the" and trailing brackets', () => {
  const x = (subject) => extractApplication({ subject, from: 'Careers <no-reply@example.com>' });
  assert.equal(x('Thank you for applying to the Metropolitan Transportation Authority').company, 'Metropolitan Transportation Authority');
  assert.equal(x('Thank you for applying to Apple.(SR 123)').company, 'Apple');
});

test('role titles are read from the body, whatever the wording', async () => {
  const { extractRole } = await import('../extract.js');
  const t = (subject, snippet, company = '') => extractRole({ subject, snippet }, company).title;
  assert.equal(t('Thank you for applying to Roblox!', 'Hi, Thank you for applying to Roblox! We&#39;ve received your application for our Software Engineer, Discovery UX role and are'), 'Software Engineer, Discovery UX');
  assert.equal(t('Thank you for Applying to Betterment!', 'Hi Shiv, Thank you for applying to our Mobile Engineer position! We'), 'Mobile Engineer');
  assert.equal(t('Thank you for your application to Kindred!', 'This email is to confirm your application for Full-Stack Engineer has been received. Our'), 'Full-Stack Engineer');
  assert.equal(t('Thank you for applying to LangChain', 'Thank you for your application for Frontend Engineer, AI Obervability &amp; Evals Platform. Our team'), 'Frontend Engineer, AI Obervability & Evals Platform');
  assert.equal(t("Your application for Citadel's UI Engineer – CES Client Platforms role has been received", '', 'Citadel'), 'UI Engineer – CES Client Platforms');
  assert.equal(t('Thank you for applying to MongoDB', 'We&#39;ve received your application and if it seems like a good fit'), '');
});
test('a company writing from its own careers address is an application; a landlord is not', () => {
  const x = (subject, from, snippet = '') => extractApplication({ subject, from, snippet });
  assert.deepEqual(x('Shiv, we have received your application for Software Engineer 5 - iOS', 'Careers Netflix <careers@jobs.netflix.com>'), { company:'Netflix', title:'Software Engineer 5 - iOS', number:'', source:'gmail' });
  assert.equal(x('Thank you for your interest in joining Reddit', 'no-reply@us.greenhouse-mail.io', 'We have received your application for our Frontend Engineer, Ads role and').company, 'Reddit');
  assert.equal(x('505 Summit #404 - Application Received & Next Steps', '505 Summit Leasing <505summitleasing@greystar.com>'), null);
});
