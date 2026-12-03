import test from 'node:test'; import assert from 'node:assert/strict';
import { normalize, matchRoles, domainOf } from '../match.js';
const roles = [
  {id:'r1', company:'Chime', title:'Software Engineer, Growth', link:'https://careers.chime.com/x', stage:'Applied'},
  {id:'r2', company:'Chime', title:'Software Engineer, Lending', link:'', stage:'Applied'},
  {id:'r3', company:'Figma', title:'Software Engineer - Full Stack', link:'https://job-boards.greenhouse.io/figma/jobs/1', stage:'Applied'},
  {id:'r4', company:'Jane Street', title:'Software Engineer', link:'', stage:'Closed'},
];
test('normalize', () => { assert.equal(normalize('Chime Financial, Inc.'), 'chime'); assert.equal(normalize('ŌURA'), 'oura'); });
test('domain match', () => assert.deepEqual(matchRoles(roles, {text:'Interview', domains:['figma.com']}), {roleIds:['r3'], by:'domain'}));
test('subdomain match', () => assert.deepEqual(matchRoles(roles, {text:'', domains:['mail.figma.com']}).roleIds, ['r3']));
test('multi-word company domain', () => assert.deepEqual(matchRoles(roles, {text:'', domains:['janestreet.com']}).roleIds, ['r4']));
test('name match, word boundary', () => assert.deepEqual(matchRoles(roles, {text:'Figma recruiter screen', domains:['gmail.com']}), {roleIds:['r3'], by:'name'}));
test('no match inside another word', () => assert.deepEqual(matchRoles(roles, {text:'Chimera project sync', domains:[]}), {roleIds:[], by:''}));
test('several roles, title narrows', () => assert.deepEqual(matchRoles(roles, {text:'Chime - Software Engineer, Lending interview', domains:[]}).roleIds, ['r2']));
test('several roles, nothing narrows', () => assert.deepEqual(matchRoles(roles, {text:'Chime interview', domains:[]}).roleIds, ['r1','r2']));
test('ATS domains never match', () => assert.deepEqual(matchRoles(roles, {text:'Thanks for applying', domains:['greenhouse.io']}).roleIds, []));
test('ATS link host is not used as a company domain', () => assert.deepEqual(matchRoles(roles, {text:'', domains:['job-boards.greenhouse.io']}).roleIds, []));
test('empty company never matches', () => assert.deepEqual(matchRoles([{id:'x', company:'', title:'', link:''}], {text:'anything at all', domains:['x.com']}).roleIds, []));
test('domainOf', () => { assert.equal(domainOf('Acme Recruiting <jobs@Acme.com>'), 'acme.com'); assert.equal(domainOf('jobs@acme.com'), 'acme.com'); assert.equal(domainOf('nobody'), ''); });
