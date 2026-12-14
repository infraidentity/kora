// "Trusted details, opened only by Kora": INFRA sends identity numbers, the
// date of birth and the home address encrypted to Kora's key (as INFRA's
// jwe-encryption.service does). Kora opens them, shows them partly hidden,
// and keeps nothing.
const { generateKeyPair, exportPKCS8, EncryptJWT } = require('jose');
const db = require('../server/db');
const config = require('../server/config');
const trusted = require('../server/infra/trusted');
const { signedIn } = require('./helpers');

let publicKey;
let otherPublicKey;
beforeAll(async () => {
  const mine = await generateKeyPair('ECDH-ES+A256KW', { crv: 'P-256', extractable: true });
  publicKey = mine.publicKey;
  otherPublicKey = (await generateKeyPair('ECDH-ES+A256KW', { crv: 'P-256' })).publicKey;
  Object.assign(config.trusted, { code: 'trusted-code-1', privateKeyPem: await exportPKCS8(mine.privateKey), enabled: true });
  trusted._resetForTests();
});
afterAll(() => Object.assign(config.trusted, { code: '', privateKeyPem: '', enabled: false }));
beforeEach(() => db.db.exec('DELETE FROM sessions; DELETE FROM trades; DELETE FROM offers; DELETE FROM partner_checks; DELETE FROM merchant_checks; DELETE FROM users;'));

// Exactly how INFRA locks a detail for an app.
const lock = (claims, { key = publicKey, aud = config.oauth.clientId, exp = '1h' } = {}) =>
  new EncryptJWT({ ...claims, key_version: 2 })
    .setProtectedHeader({ alg: 'ECDH-ES+A256KW', enc: 'A256GCM', kid: 'kid-1' })
    .setIssuedAt().setIssuer('infra').setAudience(aud).setExpirationTime(exp)
    .encrypt(key);

const ADDRESS = { street: '12 Admiralty Way', town: 'Lekki', state: 'Lagos', postal_code: '106104', country: 'NG' };
async function infra(overrides = {}) {
  const calls = [];
  const fake = {
    sensitiveDocuments: async (...a) => { calls.push(['documents', ...a]); return { ok: true, status: 200, data: { documents: [{ document_type: 'national_id', identifier_type: 'nin', key_version: 2, jwe_token: await lock({ user_id: 'u', document_type: 'national_id', identifier_type: 'nin', value: '12345678901' }) }] } }; },
    dateOfBirth: async () => ({ ok: true, status: 200, data: { key_version: 2, jwe_token: await lock({ user_id: 'u', date_of_birth: '1994-03-02' }) } }),
    homeAddress: async () => ({ ok: true, status: 200, data: { key_version: 2, jwe_token: await lock({ user_id: 'u', address: ADDRESS }) } }),
    phone: async () => ({ ok: true, status: 200, data: { key_version: 2, phone_verified: true, jwe_token: await lock({ user_id: 'u', phone_number: '+2348012345678', phone_verified: true }) } }),
    ...overrides,
  };
  return { fake, calls };
}

test('opens each detail with Kora\'s key and shows it partly hidden', async () => {
  const { fake } = await infra();
  const { agent } = await signedIn(fake);
  const res = await agent.post('/trusted/demo').send({});
  expect(res.headers['cache-control']).toBe('no-store');
  expect(res.body.ok).toBe(true);
  expect(res.body.opened).toBe(4);
  const by = Object.fromEntries(res.body.items.map((i) => [i.kind, i]));
  expect(by.identity).toMatchObject({ status: 'opened', label: 'National Identification Number (NIN)', shown: '•••••••8901' });
  expect(by.dob).toMatchObject({ status: 'opened', shown: '2 March 1994' });
  expect(by.address.shown).toBe('1• A•••••••• W••, Lekki, Lagos, 106104, NG');
  expect(by.phone).toMatchObject({ status: 'opened', label: 'Phone number', shown: '••••••••5678 · confirmed by INFRA' });
  // The full number and street never leave Kora's server.
  expect(JSON.stringify(res.body)).not.toContain('12345678901');
  expect(JSON.stringify(res.body)).not.toContain('Admiralty');
  expect(JSON.stringify(res.body)).not.toContain('2348012345678');
});

test('keeps nothing: not in the database, not in the session', async () => {
  const { fake } = await infra();
  const { agent } = await signedIn(fake);
  await agent.post('/trusted/demo').send({});
  const rows = JSON.stringify([db.db.prepare('SELECT * FROM users').all(), db.db.prepare('SELECT * FROM sessions').all()]);
  expect(rows).not.toContain('12345678901');
  expect(rows).not.toContain('2348012345678');
  expect(rows).not.toContain('1994-03-02');
  expect(rows).not.toContain('Admiralty');
});

test('refuses a detail locked to another key, made for another app, or expired', async () => {
  const { fake } = await infra({
    sensitiveDocuments: async () => ({ ok: true, status: 200, data: { documents: [{ identifier_type: 'nin', jwe_token: await lock({ value: '1' }, { key: otherPublicKey }) }] } }),
    dateOfBirth: async () => ({ ok: true, status: 200, data: { jwe_token: await lock({ date_of_birth: '1994-03-02' }, { aud: 'another_app' }) } }),
    homeAddress: async () => ({ ok: true, status: 200, data: { jwe_token: await lock({ address: ADDRESS }, { exp: Math.floor(Date.now() / 1000) - 10 }) } }),
    phone: async () => ({ ok: true, status: 200, data: { jwe_token: await lock({ phone_number: '+2348012345678' }, { key: otherPublicKey }) } }),
  });
  const { agent } = await signedIn(fake);
  const res = await agent.post('/trusted/demo').send({});
  expect(res.body.opened).toBe(0);
  expect(res.body.items.map((i) => i.status)).toEqual(['failed', 'failed', 'failed', 'failed']);
});

test('sends the trusted code on every trusted call', async () => {
  const seen = [];
  const http = { request: async (req) => { seen.push(req.headers['X-Trusted-Code']); return { status: 403, data: { success: false, error: { code: 'INSUFFICIENT_SCOPE' } } }; } };
  const client = require('../server/infra/client').createInfraClient({ http });
  await client.sensitiveDocuments('t', 'u');
  await client.dateOfBirth('t', 'u');
  await client.homeAddress('t', 'u');
  await client.phone('t', 'u');
  expect(seen).toEqual(['trusted-code-1', 'trusted-code-1', 'trusted-code-1', 'trusted-code-1']);
});

test('explains each problem in plain words', async () => {
  const { fake } = await infra({
    sensitiveDocuments: async () => ({ ok: false, status: 403, code: 'INSUFFICIENT_SCOPE' }),
    dateOfBirth: async () => ({ ok: false, status: 403, code: 'IDENTIFIER_NOT_APPROVED' }),
    homeAddress: async () => ({ ok: false, status: 404, code: 'NO_VERIFIED_ADDRESS' }),
    phone: async () => ({ ok: false, status: 404, code: 'NO_PHONE_NUMBER' }),
  });
  const { agent } = await signedIn(fake);
  const res = await agent.post('/trusted/demo').send({});
  expect(res.body.items.map((i) => i.status)).toEqual(['no_permission', 'not_approved', 'none', 'none']);
});

test('without the trusted code and key, the card says it isn\'t set up', async () => {
  const saved = { ...config.trusted };
  Object.assign(config.trusted, { enabled: false });
  try {
    const { fake } = await infra();
    const { agent } = await signedIn(fake);
    expect((await agent.post('/trusted/demo').send({})).body).toMatchObject({ ok: false, available: false });
  } finally {
    Object.assign(config.trusted, saved);
  }
});

test('masking', () => {
  expect(trusted.maskNumber('A12345678')).toBe('•••••5678');
  expect(trusted.maskNumber('123')).toBe('•••');
  expect(trusted.formatDate('2001-12-31')).toBe('31 December 2001');
});
