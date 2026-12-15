// Optional permissions: when INFRA refuses one (Kora's app doesn't allow it),
// Kora leaves out only that one for a day, so the rest (proofs, phone check,
// trusted details) are still asked for.
const request = require('supertest');
const config = require('../server/config');
const { createApp } = require('../server/app');
const { createInfraClient } = require('../server/infra/client');
const { fakeInfra } = require('./fake-infra');
beforeEach(() => require('../server/infra/proof-permissions')._reset());

test('the sign-in address asks for the optional permissions and the portal\'s proofs, except the skipped ones', () => {
  const url = new URL(createInfraClient().authorizeUrl({ state: 's', codeChallenge: 'c', skip: ['proof:age_over_21'], extra: ['proof:age_over_18', 'proof:age_over_21'] }));
  const scopes = url.searchParams.get('scope').split(' ');
  expect(scopes).toContain('proof:age_over_18');
  expect(scopes).toContain('phone:match');
  expect(scopes).not.toContain('proof:age_over_21');
});

test('INFRA refuses one named permission: only that one is left out next time', async () => {
  const agent = request.agent(createApp({ infra: fakeInfra() }));
  await agent.get('/login');
  const back = await agent.get('/callback?error=invalid_scope&error_description=' +
    encodeURIComponent("The OAuth 2.0 Client is not allowed to request scope 'proof:age_over_21'."));
  expect(back.headers.location).toBe('/login');
  const again = await agent.get('/login');
  expect(again.headers.location).toContain('optional=1');
  expect(decodeURIComponent(again.headers.location)).toContain('skip=proof:age_over_21');
});

test('a refusal that names a permission Kora never asks for as optional falls back to leaving all optional out', async () => {
  const agent = request.agent(createApp({ infra: fakeInfra() }));
  await agent.get('/login');
  await agent.get('/callback?error=invalid_scope&error_description=' + encodeURIComponent("not allowed to request scope 'profile:read'"));
  expect((await agent.get('/login')).headers.location).not.toContain('optional=1');
});

test('proofs are never required, so they never stop sign-in', () => {
  expect(config.oauth.scopes).not.toMatch(/proof:/);
});
