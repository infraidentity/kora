# Kora: an example app built on INFRA

> **Demo app.** Trades are simulated: no dollars or USDC change hands in a
> trade. The optional **merchant badge** on the hosted Kora costs 0.95 USDC,
> paid with free test USDC on a test network, so no real money moves (see
> [Pay with any Solana token](#pay-with-any-solana-token)). Kora exists to show
> how an app uses [INFRA](https://infraidentity.com) for sign-in, verified
> details, proofs, payments, live updates and data deletion. Copy whatever
> helps you.

## Start here

### 1. Try it live (2 minutes, nothing to install)

1. Open **https://kora.infraidentity.com**.
2. Tap **Continue with INFRA** and create an INFRA account (free).
3. Verify your identity when INFRA asks. INFRA is in testing, so the ID check
   runs in test mode: don't use a real ID, use the test options shown on
   screen.
4. Watch Kora react by itself: your trading limit goes up, your verified name
   shows on trades, and each trade gets an INFRA proof.
5. Optional: get the merchant badge with free test USDC (Solana Devnet or
   Base Sepolia, free from https://faucet.circle.com). See
   [Pay with any Solana token](#pay-with-any-solana-token).
6. To see your data deleted, remove Kora in INFRA Accounts → Connected apps.
   Kora deletes what it holds about you and signs you out.

### Pay with any Solana token

The merchant badge costs **0.95 USDC**. The hosted Kora settles it on a test
network with free test USDC, so no real money moves. Paying with almost any
token (not just USDC) works on **Solana mainnet**, where the token swaps exist:
run your own copy on an app INFRA has opened live payments for to try it. The
steps are the same either way:

1. Sign in and verify (steps 1 to 3 above), then open **Merchant badge** and
   start the badge. INFRA asks you to approve it with your Connect code.
2. On the payment page press **Connect wallet** and pick **Phantom** or
   **Solflare** (a Solana wallet).
3. Kora shows every token in that wallet, priced live by the
   **CoinGecko API**: price, 24-hour change, pool liquidity and trading volume.
   Tokens that are too thin to swap safely are shown but can't be picked
   (INFRA's rules: at least $50,000 of pool liquidity, $10,000 traded in 24
   hours, and a swap price within 2.5% of CoinGecko's price).
4. Pick a token. Kora shows the **Jupiter** swap that turns it into exactly
   0.95 USDC: how much of your token it takes, CoinGecko's price, how far the
   swap price is from it (the spread) and the most slippage allowed.
5. Sign twice in your wallet: first the swap (this one costs a small Solana
   network fee in SOL), then the 0.95 USDC payment itself (no fee: INFRA's
   payment service pays it). Paying with USDC directly skips the swap.
6. The badge turns on, and the payment's transaction id appears on the
   Merchant badge page (look it up on [Solscan](https://solscan.io)).

You need a few dollars of SOL or any listed token, plus a little SOL for the
swap fee. Kora requires merchants to pay from **their own** wallet, so the
first time you also sign a short message (not a payment) to link that wallet
to your INFRA account.

Without paying anything you can still see the live token board at
**https://kora.infraidentity.com/solana-tokens**, which lists the
Solana tokens INFRA accepts, priced by CoinGecko, and lets you paste any token
address to see whether it passes the checks above. Payments on Base aren't
open on the hosted Kora yet; use a Solana wallet.

### How CoinGecko API is used

On the payment page and the public token board (`/solana-tokens`), CoinGecko:

- prices every token in the payer's wallet, including long-tail tokens;
- decides which tokens can be used: a token needs at least $50,000 of pool
  liquidity and $10,000 traded in the last 24 hours;
- checks the swap price independently: a Jupiter quote more than 2.5% away from
  CoinGecko's price is refused.

### How Solana is used

- The payer connects Phantom or Solflare. Their SOL, SPL and Token-2022
  balances are read over Solana RPC.
- Jupiter swaps the chosen token into exactly the USDC owed. The payer signs it
  in their own wallet.
- The 0.95 USDC is then paid with x402 v2, settled by PayAI (on Solana mainnet
  for apps with live payments; the hosted Kora uses Devnet test USDC).

The pricing, risk checks, swaps and settlement run in
**[PayV Engine](https://github.com/infraidentity/payv-engine)**, the engine
behind Pay-As-You-Verify on INFRA. Kora calls it through INFRA's API.

### Built from 1 December 2026

Kora already had INFRA sign-in, verification and USDC payments. Added from
1 December: CoinGecko pricing and risk checks, paying with any Solana token
through Jupiter, paying with Base tokens through 0x, the public token board,
and PayV Engine as its own package.

### 2. Run your own copy (about 15 minutes)

1. Create an app in the [INFRA developer portal](https://developers.infraidentity.com)
   and copy its **test** keys.
2. On your app's page, switch to **Test** and press **Create test user**. Test keys
   only accept test users, and test users never cost anything.
3. `npm install`, `cp .env.example .env`, put your keys in `.env`, then
   `npm run dev` and open http://localhost:3002.
4. Optional: INFRA can't send live updates to your own computer. Use a tunnel
   (or deploy Kora) and follow [Setup](#setup) to register them.

Full steps are in [Setup](#setup) below.

### 3. Copy the parts you need

| I want to… | Look at |
|---|---|
| Add "Continue with INFRA" sign-in | `server/routes/auth.js`, `server/utils/pkce.js` |
| Read a person's verified details | `server/infra/client.js` |
| Set limits by verification level | `server/services/identity.js` |
| Check that INFRA really signed something | `server/infra/credential.js`, `scripts/check-credential.js` |
| Prove a fact without receiving the data (beta) | `server/routes/zk.js`, `server/infra/client.js` (`zkChallenge`, `zkProof`, `zkVerify`) |
| React when someone is verified or withdraws access | `server/routes/webhooks.js`, `server/infra/signatures.js` |
| Delete a person's data when INFRA tells you to | `server/routes/webhooks.js` (deletion callback) |
| Show verified names before money moves (INFRA Connect) | `server/services/trade-identity.js`, `server/routes/market.js` |
| Charge per check (Pay-As-You-Verify) | `server/routes/merchant.js`, `client/public/payv.js` |

Everything else: [docs.infraidentity.com](https://docs.infraidentity.com).
Questions or problems: open an issue on this repo.

## What Kora shows

Kora is a peer-to-peer marketplace where people buy and sell USDC for US dollars.
Strangers swapping money is exactly where identity matters, so Kora uses
INFRA for everything that touches identity, and in doing so exercises every
part of INFRA's API.

| In Kora | INFRA API |
|---|---|
| **Continue with INFRA** (OAuth 2.0 + PKCE, refresh tokens) | `/oauth2/auth`, `/oauth2/token`, `GET /users/me` |
| **Trading limits** follow verification: Browse → Starter ($500) → Full ($5,000) | `GET /users/:id/kyc`, `GET /users/:id/claims` |
| **Your details**: everything INFRA shared, and how to withdraw it | `GET /users/:id/profile`, `GET /users/:id/documents/metadata` |
| **Verified names on every trade**: before money moves, each trader shares their own INFRA Connect code on the trade and the other side sees their verified full name (demo traders show a sample); the result's signature is checked against INFRA's public keys | `POST /connect/request`, `/.well-known/jwks.json` |
| **INFRA proof** stamped on every trade, checkable later | `POST /claims/verify` |
| **Merchant badge**: the merchant pays a USDC fee from their wallet for Kora to reuse their verification | `POST /payv/verification` (402 → PAYMENT-SIGNATURE, x402 v2), `/payv/wallet-links` |
| **Live updates**: limits change the moment INFRA verifies someone; withdrawn access deletes their data and signs them out | webhooks (all 9 events), deletion callback, `POST /deletion/acknowledge` |
| **Trusted details** (Kora has INFRA trusted status): your ID number, date of birth, home address and phone number, each encrypted to Kora's own key, opened on Kora's server, shown to you partly hidden, and kept nowhere | `GET /users/:id/documents/sensitive`, `/date-of-birth`, `/address`, `/phone` (with `X-Trusted-Code`) |
| **Check a phone number**: type a number and INFRA says whether it's the one on your INFRA account (and whether INFRA confirmed it); Kora never gets the number INFRA has | `POST /users/:id/phone/match` |
| **Developer panel** at `/dev`: every call to INFRA and every webhook, with signature results | — |

Trades are simulated (no dollars or USDC change hands in a trade). Four demo
traders are always online so one person can test a full trade.

## One INFRA app

Kora is a single INFRA app. Its plan covers sign-in, Connect checks, webhooks
and deletion callbacks; the Pay-As-You-Verify add-on pays for the merchant
badge. The badge's Connect request is sent with `billing: "payv"`, so it
records the merchant's consent without counting toward the plan.

## Setup

1. `npm install`, then `cp .env.example .env`.
2. In the INFRA developer portal, create **Kora**:
   - Redirect URI: `http://localhost:3002/callback` (or your Railway URL + `/callback`)
   - Scopes: `profile:read kyc:read claims:read documents:metadata` and all
     ten proof permissions (`proof:age_over_18` … `proof:postal_region`),
     plus `phone:read` (optional: sign-in still works without it)
   - Deletion callback URL: `<public url>/webhooks/deletion`
   - Put its client id and secret in `CLIENT_ID` / `CLIENT_SECRET`.
3. On the portal's **Billing** page, turn on **Pay-As-You-Verify** for the
   same app (the merchant badge uses it). Leave `PAYV_CLIENT_ID` /
   `PAYV_CLIENT_SECRET` empty to use `CLIENT_ID` / `CLIENT_SECRET`. With test
   keys every payment settles on a test network (Base Sepolia or Solana
   Devnet) with free test USDC. Live keys pay for real only for apps INFRA
   has opened live payments for; the others also settle on the test network.
   Token swaps (CoinGecko + Jupiter) only exist on Solana mainnet, so on test
   networks pay with test USDC directly. Optional: turn on strict payer
   mode (`payer_must_be_user`) to test wallet linking.
4. Pick a `WEBHOOK_SECRET`, set `KORA_PUBLIC_URL`, and run
   `node scripts/register-webhooks.js <developer token>`. INFRA won't send
   webhooks to localhost; use the Railway deployment or a tunnel.
5. `npm run dev` and open http://localhost:3002. Check `/dev`: it shows what
   is configured and the exact URLs to register.

## Trying each feature

- **Limits**: sign in with an unverified account → Browse. Verify in INFRA
  Accounts; the market page switches to Starter on its own when the
  `kyc_verified` webhook arrives.
- **Verified names on a trade**: take a demo offer, then in INFRA Accounts tap
  **Connect an app** and paste your code into the trade; the demo seller shows
  a sample identity. For the full two-person exchange, sign in as a second
  test user in another browser: one posts an offer, the other takes it, and
  both share their codes on the trade.
- **Prove it with INFRA (beta)**: on Your details, press "Prove my facts".
  Kora proves the facts its app picked in the INFRA developer portal (it reads them from `GET /zk/permissions`, so the portal is the one place proofs are chosen), each on its own: a one-use challenge,
  INFRA proves the fact
  (zero-knowledge, about a second), and Kora checks the proof with its own
  client credentials. Kora never sees your birthday or ID. Each fact needs its
  own permission (`proof:<fact>`), which you agree to on INFRA's consent
  screen. Facts INFRA hasn't confirmed for you show as "not confirmed". The page then checks
  the same proof with a different challenge to show a copied proof is refused.
  See https://docs.infraidentity.com/proofs/.
- **Trusted details**: on Your details, press "Show what Kora received". Kora
  asks INFRA for your identity numbers, date of birth, home address and phone
  number (the trusted permissions `documents:sensitive`, `dob:read`,
  `address:read`, `phone:read`, which
  you agree to at sign-in), sending its trusted code with each call. Each one
  arrives as a JWE encrypted to Kora's public key; Kora opens it with its
  private key, checks INFRA made it for Kora and it hasn't expired, and shows
  it partly hidden. Nothing is saved, logged or kept in the session, and the
  page hides it again after 60 seconds. Needs `TRUSTED_CODE` and
  `ENCRYPTION_PRIVATE_KEY` (see `.env.example`); without them the card and the
  trusted permissions are left out.
- **Check a phone number**: on Your details, type a number and press Check.
  Kora asks INFRA whether it's the number on your INFRA account (`phone:match`,
  5 checks a day) and shows match or no match and whether INFRA confirmed it.
  Kora never receives the number INFRA has and doesn't keep the one you type.
  Your phone number itself is trusted data: Kora keeps only whether it's
  confirmed, and opens the number only in Trusted details.
- **Signed by INFRA**: Your details shows whether the facts INFRA shared
  check out against INFRA's public key. Check them yourself (from this
  folder; settings come from `.env`):

  ```bash
  # copy the credential from /dev → "Signed by INFRA"
  npm run check:credential -- "<credential>" --live      # refuse test users
  npm run check:connect -- "<signed result>"
  ```

  Each prints every step (signed by INFRA, issued to this app, not expired,
  live or test, every fact signed) and ends with VALID or NOT VALID.
- **Merchant badge**: needs a verified INFRA account (a sandbox user if Kora
  runs on test keys), a wallet such as MetaMask (Base / Robinhood Chain) or Phantom/Solflare (Solana), and a Connect code from that account.
  Kora quotes the fee (402), your wallet signs an x402 version 2 payment (`client/public/payv.js`, no gas), and Kora retries with the payment in the
  `PAYMENT-SIGNATURE` header.
- **Pay with any Solana token (CoinGecko API + Jupiter ExactOut)**: open `/solana-tokens` (public, no login required) to view live CoinGecko spot prices, 24h changes, Solana DEX pool liquidity, and long-tail SPL risk gates — or paste any Solana SPL mint address to test whether it passes INFRA's `$50k` pool liquidity and `2.5%` spread guardrails. On `/merchant/pay/:id`, connecting a Solana wallet automatically scans held SOL and SPL tokens via INFRA + CoinGecko, quotes an ExactOut Jupiter swap into exact `0.95 USDC`, and executes the 2-step swap → gasless x402 settlement.
- **Deletion**: remove Kora in INFRA Accounts → Connected apps. The
  `consent_revoked` webhook deletes the trader and ends their session.

## Tests

`npm test` runs the suite against a fake INFRA (`tests/fake-infra.js`):
sign-in and PKCE, token refresh, limits, trades, Connect, proof checks, the
PayV 402 → pay → wallet-link loop, webhook signatures (canonical JSON),
deletion callbacks (plain JSON), de-duplication, and cross-user access.

## Layout

```
server/
  app.js              Express app (createApp takes the INFRA client, for tests)
  config.js           every environment variable
  db.js               SQLite schema and queries
  infra/client.js     every call to INFRA, logged for /dev
  infra/signatures.js webhook + deletion signature checks
  services/           limits (identity.js), plain error messages, session helpers
  routes/             auth, market, check (Connect), merchant (PayV), webhooks, account + /dev
client/views          pages (EJS)
client/public         kora.css, payv.js (wallet signing)
scripts/              register-webhooks.js
```

## Licence

Kora is source-available under the [Business Source License 1.1](LICENSE).
You can read it, run it, change it and test with it, and you can use it in
production inside your own app when that app uses INFRA's services. You can't
offer it to others as a hosted or embedded identity, verification or payment
service. It becomes Apache 2.0 on 15 December 2030.
