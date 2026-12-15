// Kora offers every way INFRA quotes (Base, and Robinhood Chain when INFRA adds it),
// and the payer picks one in the page. The server keeps the first as the default.
const db = require('../server/db');
const { fail } = require('./fake-infra');
const { signedIn } = require('./helpers');

beforeEach(() => db.db.exec('DELETE FROM sessions; DELETE FROM trades; DELETE FROM offers; DELETE FROM partner_checks; DELETE FROM merchant_checks; DELETE FROM users;'));

const WALLET = '0x' + 'ab'.repeat(20);
const json = (req) => req.set('Accept', 'application/json');

const BASE = { scheme: 'exact', network: 'eip155:84532', amount: '950000', payTo: '0x000000000000000000000000000000000000dEaD', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', maxTimeoutSeconds: 300, extra: { name: 'USDC', version: '2' } };
const ROBINHOOD = { scheme: 'exact', network: 'eip155:46630', amount: '950000', payTo: '0x000000000000000000000000000000000000dEaD', asset: '0x8be9442b64c227a3b24e10a28e9a196bac9cd718', maxTimeoutSeconds: 300, extra: { name: 'Mock USDG', version: '1' } };

const quoteBody = (extra = {}) => ({
  payment_request_id: 'pr_1', amount_display: '0.95', asset_symbol: 'USDC', payer_requirement: 'any',
  x402Version: 2, resource: { url: 'https://api.infraidentity.com/api/v1/payv/verification' },
  accepts: [BASE, ROBINHOOD], ...extra,
});

async function startCheck(agent) {
  const start = await agent.post('/merchant/start').type('form').send({ code: 'CNX-WXYZ-2345' });
  return Number(start.headers.location.split('/').pop());
}

test('with two offered networks the quote lists both, Base first as the default', async () => {
  const { agent } = await signedIn({
    payvVerification: async () => fail(402, 'PAYMENT_REQUIRED', 'Payment is required', quoteBody({ accepts_symbols: ['USDC', 'mUSDG'] })),
  });
  const id = await startCheck(agent);
  const quote = await json(agent.post(`/merchant/pay/${id}/quote`)).send({ address: WALLET });

  expect(quote.body.ok).toBe(true);
  expect(quote.body.requirements).toEqual(BASE);
  expect(quote.body.options).toEqual([
    { requirements: BASE, asset_symbol: 'USDC' },
    { requirements: ROBINHOOD, asset_symbol: 'mUSDG' },
  ]);
  expect(db.getMerchantCheckById(id).payment_request_id).toBe('pr_1');
});

test('without symbols from INFRA every option falls back to the quote\'s own symbol', async () => {
  const { agent } = await signedIn({
    payvVerification: async () => fail(402, 'PAYMENT_REQUIRED', 'Payment is required', quoteBody()),
  });
  const id = await startCheck(agent);
  const quote = await json(agent.post(`/merchant/pay/${id}/quote`)).send({ address: WALLET });
  expect(quote.body.options.map((o) => o.asset_symbol)).toEqual(['USDC', 'USDC']);
});

test('a quote with one network still gives one option, so nothing changes for Base only', async () => {
  const { agent } = await signedIn();
  const id = await startCheck(agent);
  const quote = await json(agent.post(`/merchant/pay/${id}/quote`)).send({ address: WALLET });
  expect(quote.body.options).toHaveLength(1);
  expect(quote.body.options[0].requirements).toEqual(quote.body.requirements);
});

test('the pay page has a place for the network choice, hidden until there is a choice', async () => {
  const { agent } = await signedIn();
  const id = await startCheck(agent);
  const page = (await agent.get(`/merchant/pay/${id}`)).text;
  expect(page).toContain('id="network-choice" hidden');
});
