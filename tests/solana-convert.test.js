const request = require('supertest');
const db = require('../server/db');
const { createApp } = require('../server/app');
const { fakeInfra, fail } = require('./fake-infra');
const { signedIn } = require('./helpers');

beforeEach(() => db.db.exec('DELETE FROM sessions; DELETE FROM trades; DELETE FROM offers; DELETE FROM partner_checks; DELETE FROM merchant_checks; DELETE FROM users;'));

const SOL_WALLET = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const json = (req) => req.set('Accept', 'application/json');

async function startCheck(agent) {
  const start = await agent.post('/merchant/start').type('form').send({ code: 'CNX-WXYZ-2345' });
  return Number(start.headers.location.split('/').pop());
}

test('GET /solana-tokens renders the public CoinGecko Solana conversion board without login', async () => {
  const infra = fakeInfra();
  const app = createApp({ infra });
  const res = await request(app).get('/solana-tokens?mints=7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');
  expect(res.status).toBe(200);
  expect(res.text).toContain('Pay for identity verification with any Solana token');
  expect(res.text).toContain('CoinGecko API');
  expect(res.text).toContain('SAMO');
  expect(infra.calls.some((c) => c.name === 'payvSolanaCatalog')).toBe(true);
});

test('GET /solana-tokens.json returns live CoinGecko token data as JSON', async () => {
  const app = createApp({ infra: fakeInfra() });
  const res = await request(app).get('/solana-tokens.json?network=mainnet');
  expect(res.status).toBe(200);
  expect(res.body.ok).toBe(true);
  expect(res.body.tokens.map((t) => t.symbol)).toEqual(['USDC', 'SOL', 'SAMO']);
});

test('POST /merchant/pay/:id/solana/tokens validates wallet address and returns CoinGecko-scored wallet balances', async () => {
  const { agent } = await signedIn();
  const id = await startCheck(agent);

  const bad = await json(agent.post(`/merchant/pay/${id}/solana/tokens`)).send({ wallet_address: '0x1234' });
  expect(bad.status).toBe(400);

  const okRes = await json(agent.post(`/merchant/pay/${id}/solana/tokens`)).send({ wallet_address: SOL_WALLET, network: 'mainnet' });
  expect(okRes.status).toBe(200);
  expect(okRes.body.ok).toBe(true);
  expect(okRes.body.tokens[0].symbol).toBe('SOL');
  expect(okRes.body.tokens[0].can_afford).toBe(true);
});

test('POST /merchant/pay/:id/solana/convert-quote returns live quote and maps CoinGecko spread errors cleanly', async () => {
  const { agent } = await signedIn();
  const id = await startCheck(agent);

  const okRes = await json(agent.post(`/merchant/pay/${id}/solana/convert-quote`)).send({
    input_mint: SOL_MINT,
    network: 'mainnet',
    slippage_bps: 100,
  });
  expect(okRes.status).toBe(200);
  expect(okRes.body.ok).toBe(true);
  expect(okRes.body.input_amount_display).toBe('0.005025');
  expect(okRes.body.swap_executable).toBe(true);

  const blocked = await signedIn({
    payvSolanaConvertQuote: async () => fail(422, 'SPREAD_TOO_HIGH', 'Spread too high'),
  });
  const id2 = await startCheck(blocked.agent);
  const errRes = await json(blocked.agent.post(`/merchant/pay/${id2}/solana/convert-quote`)).send({
    input_mint: SOL_MINT,
    network: 'mainnet',
  });
  expect(errRes.status).toBe(422);
  expect(errRes.body.ok).toBe(false);
  expect(errRes.body.code).toBe('SPREAD_TOO_HIGH');
  expect(errRes.body.message).toContain('CoinGecko spot price');
});

test('POST /merchant/pay/:id/solana/swap-tx returns serialized Jupiter swap transaction', async () => {
  const { agent } = await signedIn();
  const id = await startCheck(agent);

  const res = await json(agent.post(`/merchant/pay/${id}/solana/swap-tx`)).send({
    user_public_key: SOL_WALLET,
    jupiter_quote: { inputMint: SOL_MINT, outputMint: USDC_MINT, inAmount: '5025000', outAmount: '950000' },
  });
  expect(res.status).toBe(200);
  expect(res.body.ok).toBe(true);
  expect(res.body.swap_transaction).toBe('AQABAgMEBQ==');
});

test('pay page renders Solana multi-token panel hidden until a Solana wallet connects', async () => {
  const { agent } = await signedIn();
  const id = await startCheck(agent);
  const page = (await agent.get(`/merchant/pay/${id}`)).text;
  expect(page).toContain('id="solana-token-panel"');
  expect(page).toContain('CoinGecko API');
});

test('Solana RPC proxy endpoints (blockhash, send-tx, tx-status) forward cleanly via INFRA', async () => {
  const { agent } = await signedIn();
  const id = await startCheck(agent);
  const sig = '5' + 'A'.repeat(87);

  const bh = await json(agent.get(`/merchant/pay/${id}/solana/blockhash?network=mainnet`));
  expect(bh.status).toBe(200);
  expect(bh.body.ok).toBe(true);
  expect(bh.body.blockhash).toBe('GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi');

  const sent = await json(agent.post(`/merchant/pay/${id}/solana/send-tx`)).send({
    signed_transaction: 'AQABAgMEBQ==',
    network: 'mainnet',
  });
  expect(sent.status).toBe(200);
  expect(sent.body.signature).toBe(sig);

  const st = await json(agent.post(`/merchant/pay/${id}/solana/tx-status`)).send({
    signature: sig,
    network: 'mainnet',
  });
  expect(st.status).toBe(200);
  expect(st.body.confirmed).toBe(true);
  expect(st.body.err).toBeNull();
});
