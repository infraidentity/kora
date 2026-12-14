const request = require('supertest');
const db = require('../server/db');
const { createApp } = require('../server/app');
const { fakeInfra } = require('./fake-infra');

// The phone number is trusted data: Kora never keeps it. It notes only
// whether INFRA confirmed a number (the phone_verified fact), and checks a
// number the trader types with phone:match (match or not, never the number).

beforeEach(() => db.db.exec('DELETE FROM sessions; DELETE FROM trades; DELETE FROM offers; DELETE FROM partner_checks; DELETE FROM merchant_checks; DELETE FROM users;'));

async function signIn(infra) {
  const agent = request.agent(createApp({ infra }));
  const login = await agent.get('/login');
  const state = new URL(login.headers.location).searchParams.get('state');
  await agent.get(`/callback?code=abc&state=${state}`);
  return { agent, login };
}

test('sign-in notes only that INFRA confirmed a number; the number is never fetched or shown', async () => {
  const infra = fakeInfra();
  infra.user.phone = { phone_number: '+2348012345678', phone_verified: true };
  infra.user.claims.push({ claim_type: 'phone_verified', provider: 'persona', proof_hash: '0xp3', expires_at: null });
  const { agent } = await signIn(infra);
  expect(infra.calls.some((c) => c.name === 'phone')).toBe(false);
  expect(db.getUser(infra.user.id).phone).toEqual({ verified: true });
  const page = await agent.get('/account');
  expect(page.text).toContain('Confirmed by INFRA');
  expect(page.text).toContain("Kora doesn't keep your number");
  expect(page.text).not.toContain('2348012345678');
});

test('no confirmed number: sign-in still works and the page says so', async () => {
  const infra = fakeInfra();
  const { agent } = await signIn(infra);
  expect(db.getUser(infra.user.id).phone).toBeNull();
  expect((await agent.get('/account')).text).toContain('No confirmed number');
});

test("Kora's app doesn't allow an optional permission yet: it signs in again without it", async () => {
  const agent = request.agent(createApp({ infra: fakeInfra() }));
  const first = await agent.get('/login');
  expect(first.headers.location).toContain('optional=1');
  const back = await agent.get('/callback?error=invalid_scope');
  expect(back.status).toBe(302);
  expect(back.headers.location).toBe('/login');
  const again = await agent.get('/login');
  expect(again.headers.location).not.toContain('optional=1');
});

test('phone:match is the optional permission; phone:read is only asked for with trusted access', () => {
  const config = require('../server/config');
  expect(config.oauth.optionalScopes.split(' ')).toContain('phone:match');
  expect(config.trusted.scopes.split(' ')).toContain('phone:read');
  if (!config.trusted.enabled) expect(config.oauth.optionalScopes).not.toContain('phone:read');
});

test('the "access allowed" notice keeps only whether the number is confirmed, even if a number is sent', async () => {
  const { applyEvent } = require('../server/routes/webhooks');
  const infra = fakeInfra();
  await signIn(infra);
  const outcome = applyEvent('consent_granted', { user_id: infra.user.id, phone: { phone_number: '+2348099999999', phone_verified: true } });
  expect(outcome).toContain('confirmed');
  expect(db.getUser(infra.user.id).phone).toEqual({ verified: true });
  expect(JSON.stringify(db.db.prepare('SELECT * FROM users').all())).not.toContain('2348099999999');
});

describe('Check a phone number', () => {
  test('a match, with whether INFRA confirmed it and checks left; nothing kept', async () => {
    const infra = fakeInfra();
    infra.user.phone = { phone_number: '+2348012345678', phone_verified: true };
    const { agent } = await signIn(infra);
    const res = await agent.post('/phone/check').send({ phone_number: '+234 801 234 5678' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ ok: true, result: 'match', phone_verified: true, tries_left_today: 4 });
    const rows = JSON.stringify([db.db.prepare('SELECT * FROM users').all(), db.db.prepare('SELECT * FROM sessions').all()]);
    expect(rows).not.toContain('2348012345678');
  });

  test('a different number is no match', async () => {
    const infra = fakeInfra();
    infra.user.phone = { phone_number: '+2348012345678', phone_verified: true };
    const { agent } = await signIn(infra);
    expect((await agent.post('/phone/check').send({ phone_number: '+2348000000000' })).body).toMatchObject({ ok: true, result: 'no_match' });
  });

  test('explains missing permission and the daily limit in plain words', async () => {
    const infra = fakeInfra({ phoneMatch: async () => ({ ok: false, status: 403, code: 'INSUFFICIENT_SCOPE' }) });
    const { agent } = await signIn(infra);
    expect((await agent.post('/phone/check').send({ phone_number: '+2348000000000' })).body.message).toMatch(/permission/);

    const limited = fakeInfra({ phoneMatch: async () => ({ ok: false, status: 429, code: 'TOO_MANY_ATTEMPTS' }) });
    const s2 = await signIn(limited);
    const r = await s2.agent.post('/phone/check').send({ phone_number: '+2348000000000' });
    expect(r.status).toBe(429);
    expect(r.body.message).toMatch(/tomorrow/);
  });

  test('an empty number is refused before asking INFRA', async () => {
    const infra = fakeInfra();
    const { agent } = await signIn(infra);
    const res = await agent.post('/phone/check').send({ phone_number: '  ' });
    expect(res.status).toBe(400);
    expect(infra.calls.some((c) => c.name === 'phoneMatch')).toBe(false);
  });
});
