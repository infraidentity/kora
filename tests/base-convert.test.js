const request = require('supertest');
const db = require('../server/db');
const { createApp } = require('../server/app');
const { fakeInfra, fail } = require('./fake-infra');
const { signedIn } = require('./helpers');

beforeEach(() => db.db.exec('DELETE FROM sessions; DELETE FROM trades; DELETE FROM offers; DELETE FROM partner_checks; DELETE FROM merchant_checks; DELETE FROM users;'));

const BASE_WALLET = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const ETH_NATIVE = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';
const TX_HASH = '0x' + 'a'.repeat(64);
const json = (req) => req.set('Accept', 'application/json');

async function startCheck(agent) {
  const start = await agent.post('/merchant/start').type('form').send({ code: 'CNX-WXYZ-2345' });
  return Number(start.headers.location.split('/').pop());
}

test('GET /base-tokens renders the public CoinGecko + 0x Base conversion board without login', async () => {
  const infra = fakeInfra();
  const app = createApp({ infra });
  const res = await request(app).get('/base-tokens?network=mainnet');
  expect(res.status).toBe(200);
  expect(res.text).toContain('Pay for identity verification with any Base token');
  expect(res.text).toContain('CoinGecko API');
  expect(res.text).toContain('AERO');
  expect(infra.calls.some((c) => c.name === 'payvBaseCatalog')).toBe(true);
});

test('GET /base-tokens.json returns live CoinGecko Base token data as JSON', async () => {
  const app = createApp({ infra: fakeInfra() });
  const res = await request(app).get('/base-tokens.json?network=mainnet');
  expect(res.status).toBe(200);
  expect(res.body.ok).toBe(true);
  expect(res.body.tokens.map((t) => t.symbol)).toEqual(['USDC', 'ETH', 'AERO']);
});

test('POST /merchant/pay/:id/base/tokens validates EVM wallet address and returns CoinGecko-scored balances', async () => {
  const { agent } = await signedIn();
  const id = await startCheck(agent);

  const bad = await json(agent.post(`/merchant/pay/${id}/base/tokens`)).send({ wallet_address: 'not-an-evm-address' });
  expect(bad.status).toBe(400);

  const okRes = await json(agent.post(`/merchant/pay/${id}/base/tokens`)).send({ wallet_address: BASE_WALLET, network: 'mainnet' });
  expect(okRes.status).toBe(200);
  expect(okRes.body.ok).toBe(true);
  expect(okRes.body.tokens[0].symbol).toBe('ETH');
  expect(okRes.body.tokens[0].can_afford).toBe(true);
});

test('POST /merchant/pay/:id/base/convert-quote returns 0x v2 quote and maps CoinGecko spread errors cleanly', async () => {
  const { agent } = await signedIn();
  const id = await startCheck(agent);

  const okRes = await json(agent.post(`/merchant/pay/${id}/base/convert-quote`)).send({
    input_token: ETH_NATIVE,
    taker: BASE_WALLET,
    network: 'mainnet',
    slippage_bps: 100,
  });
  expect(okRes.status).toBe(200);
  expect(okRes.body.ok).toBe(true);
  expect(okRes.body.swap_executable).toBe(true);
  expect(okRes.body.transaction.to).toBe('0xDeF1C0ded9bec7F1a1670819833240f027b25EfF');

  const blocked = await signedIn({
    payvBaseConvertQuote: async () => fail(422, 'SPREAD_TOO_HIGH', 'Spread too high'),
  });
  const id2 = await startCheck(blocked.agent);
  const errRes = await json(blocked.agent.post(`/merchant/pay/${id2}/base/convert-quote`)).send({
    input_token: ETH_NATIVE,
    taker: BASE_WALLET,
    network: 'mainnet',
  });
  expect(errRes.status).toBe(422);
  expect(errRes.body.ok).toBe(false);
  expect(errRes.body.code).toBe('SPREAD_TOO_HIGH');
});

test('POST /merchant/pay/:id/base/tx-status validates hash and forwards confirmation status', async () => {
  const { agent } = await signedIn();
  const id = await startCheck(agent);

  const bad = await json(agent.post(`/merchant/pay/${id}/base/tx-status`)).send({ tx_hash: '0x123' });
  expect(bad.status).toBe(400);

  const okRes = await json(agent.post(`/merchant/pay/${id}/base/tx-status`)).send({ tx_hash: TX_HASH, network: 'mainnet' });
  expect(okRes.status).toBe(200);
  expect(okRes.body.ok).toBe(true);
  expect(okRes.body.confirmed).toBe(true);
});
