const crypto = require('crypto');
const express = require('express');
const config = require('../config');
const db = require('../db');
const { currentUser, requireUser, flash, takeFlash } = require('../services/session');
const { messageFor } = require('../services/messages');
const { normaliseCode } = require('../services/trade-identity');

/**
 * Kora Merchant badge, paid with PayV.
 *
 * Merchants trade in volume, so Kora wants a fresh look at their INFRA
 * verification. Instead of a subscription, the merchant pays a small fee in
 * USDC (on Base) from their own wallet each time Kora reuses it:
 *
 *   1. They share their verification with Kora using an INFRA Connect code,
 *      billed per verification (billing: 'payv'). That is the consent.
 *   2. They connect a wallet. Kora asks PayV for a price FOR THAT WALLET
 *      (payer_address). If Kora requires the merchant's own wallet and this
 *      one isn't linked, INFRA says so now (409), before anything is signed;
 *      they link it (sign a message + approve in INFRA) and Kora asks again.
 *   3. Their wallet signs a USDC transfer authorization in the browser
 *      (client/public/payv.js). The quote only accepts that wallet.
 *   4. Kora sends it to INFRA in the PAYMENT-SIGNATURE header (x402
 *      version 2) and gets the verification.
 *      INFRA takes the money only after the data is ready.
 */
const SCOPES = ['profile:basic', 'kyc:status'];
// An Ethereum address (0x...) or a Solana one (base58). Solana addresses are case-sensitive.
const ADDRESS_RE = /^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/;
const sameCase = (a) => (/^0x/i.test(a) ? a.toLowerCase() : a);

module.exports = function merchantRoutes({ infra }) {
  const router = express.Router();
  const configured = () => Boolean(config.payv.clientId && config.payv.clientSecret);

  router.get('/merchant', requireUser, (req, res) => {
    res.render('merchant', {
      title: 'Merchant badge',
      user: req.user,
      configured: configured(),
      checks: db.listMerchantChecks(req.user.id),
      flash: takeFlash(req),
    });
  });

  // Step 1: the Connect code records consent for the PayV app. For PayV
  // apps, Connect returns no data, only who consented.
  router.post('/merchant/start', requireUser, async (req, res) => {
    if (!configured()) {
      flash(req, 'error', 'The merchant badge is not set up on this Kora yet (PAYV_CLIENT_ID is missing).');
      return res.redirect('/merchant');
    }
    const code = normaliseCode(req.body.code);
    if (!code) {
      flash(req, 'error', "That doesn't look like an INFRA Connect code. It looks like CNX-AB12-CD34.");
      return res.redirect('/merchant');
    }
    try {
      const consent = await infra.redeemConnectCode({ code, scopes: SCOPES, app: 'payv', billing: 'payv' });
      if (!consent.ok || !consent.data?.user_id) {
        flash(req, 'error', messageFor(consent, "INFRA couldn't check that code. Make a new one and try again."));
        return res.redirect('/merchant');
      }
      const id = db.startMerchantCheck({ ownerId: req.user.id, infraUserId: consent.data.user_id });
      res.redirect(`/merchant/pay/${id}`);
    } catch (err) {
      flash(req, 'error', messageFor(err));
      res.redirect('/merchant');
    }
  });

  function loadCheck(req, res) {
    const check = db.getMerchantCheckById(Number(req.params.id));
    if (!check || check.owner_id !== req.user.id) {
      if (req.method === 'GET' && !(req.get('accept') || '').includes('application/json')) {
        res.status(404).render('error', { title: 'Payment not found', message: 'This payment request is not yours or no longer exists.', user: req.user });
      } else {
        res.status(404).json({ ok: false, message: 'This payment request is not yours or no longer exists.' });
      }
      return null;
    }
    return check;
  }

  router.get('/merchant/pay/:id', requireUser, (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    res.render('merchant-pay', { reownProjectId: config.reownProjectId, title: 'Pay with your wallet', user: req.user, check, flash: takeFlash(req) });
  });

  // Step 2: price for this wallet. Asked again after a wallet is linked.
  router.post('/merchant/pay/:id/quote', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    if (check.status === 'paid') return res.json({ ok: true, paid: true, redirect: '/merchant' });
    const address = String(req.body.address || '');
    if (!ADDRESS_RE.test(address)) return res.status(400).json({ ok: false, message: 'Connect your wallet first.' });

    try {
      const quote = await infra.payvVerification({
        infraUserId: check.infra_user_id,
        scopes: SCOPES,
        payerAddress: address,
        idempotencyKey: crypto.randomUUID(),
      });
      const b = quote.body || {};

      if (quote.status === 402 && b.payment_request_id && (b.accepts || [])[0]) {
        db.setMerchantQuote(check.id, {
          paymentRequestId: b.payment_request_id,
          payerAddress: sameCase(b.payer_address || address),
          amountDisplay: b.amount_display || null,
          assetSymbol: b.asset_symbol || 'USDC',
          requirementsJson: JSON.stringify(b.accepts[0]),
          payerRequirement: b.payer_requirement || 'any',
        });
        return res.json({
          ok: true,
          requirements: b.accepts[0],
          // Every way INFRA offered to be paid (Base, and Robinhood Chain when
          // it is added). The browser picks one and signs that one.
          options: b.accepts.map((a, i) => ({
            requirements: a,
            asset_symbol: (Array.isArray(b.accepts_symbols) && b.accepts_symbols[i]) || b.asset_symbol || 'USDC',
          })),
          // x402 version 2: the browser echoes these in the signed payment.
          resource: b.resource || null,
          extensions: b.extensions || null,
          amount_display: b.amount_display,
          asset_symbol: b.asset_symbol || 'USDC',
          payer_requirement: b.payer_requirement || 'any',
        });
      }

      if (quote.code === 'PAYER_NOT_LINKED' && b.payment_request_id) {
        // No price yet. Keep the request id: wallet linking runs against it.
        db.setMerchantQuote(check.id, {
          paymentRequestId: b.payment_request_id,
          payerAddress: sameCase(address),
          amountDisplay: null,
          assetSymbol: null,
          requirementsJson: null,
          payerRequirement: 'linked_wallet',
        });
      }
      res.status(quote.code === 'PAYER_NOT_LINKED' ? 409 : 400).json({
        ok: false,
        code: quote.code,
        message: messageFor(quote, "INFRA couldn't price this verification. Please try again."),
      });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  // Steps 3–4: the browser signed; send the payment to INFRA.
  router.post('/merchant/pay/:id', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    if (check.status === 'paid') return res.json({ ok: true, redirect: '/merchant' });
    if (!check.payment_request_id || !check.requirements) {
      return res.status(409).json({ ok: false, message: 'Connect your wallet to get a price first.' });
    }

    const paymentSignature = String(req.body.payment_signature || '');
    if (!paymentSignature || paymentSignature.length > 8000) {
      return res.status(400).json({ ok: false, message: 'The wallet did not return a payment signature. Try again.' });
    }

    try {
      const result = await infra.payvVerification({
        infraUserId: check.infra_user_id,
        scopes: SCOPES,
        paymentRequestId: check.payment_request_id,
        paymentSignature,
      });
      if (!result.ok) {
        db.failMerchantCheck(check.payment_request_id, result.code);
        return res.status(result.status === 402 ? 402 : 400).json({
          ok: false,
          code: result.code,
          message: messageFor(result, 'The payment did not go through. Nothing was charged.'),
        });
      }

      const profile = result.data?.profile || {};
      const kyc = result.data?.kyc || {};
      db.completeMerchantCheck(check.payment_request_id, {
        txHash: result.data?.tx_hash || null,
        firstName: profile.first_name || null,
        lastName: profile.last_name || null,
        country: profile.country || null,
        kycLevel: kyc.kyc_level || null,
        verifiedAt: kyc.verified_at || null,
      });
      flash(req, 'ok', 'Paid. Your merchant badge is now on your offers.');
      res.json({ ok: true, redirect: '/merchant' });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  // Link the connected wallet to the merchant's INFRA account. Runs against
  // the payment request INFRA returned with PAYER_NOT_LINKED.
  router.post('/merchant/pay/:id/wallet-link', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    const address = String(req.body.address || '');
    if (!ADDRESS_RE.test(address)) return res.status(400).json({ ok: false, message: 'Connect your wallet first.' });
    if (!check.payment_request_id) return res.status(409).json({ ok: false, message: 'Connect your wallet to get a price first.' });
    try {
      const r = await infra.startWalletLink({ paymentRequestId: check.payment_request_id, address });
      if (!r.ok) return res.status(400).json({ ok: false, message: messageFor(r, "INFRA couldn't start linking this wallet.") });
      res.json({ ok: true, challenge_id: r.data.challenge_id, message: r.data.message });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  router.post('/merchant/pay/:id/wallet-link/:challengeId/signature', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    try {
      const r = await infra.signWalletLink({
        challengeId: req.params.challengeId,
        paymentRequestId: check.payment_request_id,
        signature: String(req.body.signature || ''),
      });
      if (!r.ok) return res.status(400).json({ ok: false, message: messageFor(r, "INFRA didn't accept that signature.") });
      // INFRA's one-tap approval page. Only passed on when it really is INFRA
      // Accounts, so the browser never opens an address from anywhere else.
      const url = typeof r.data?.approval_url === 'string' ? r.data.approval_url : '';
      const approvalUrl = url.startsWith(`${config.accountsUrl}/approve/wallet-link/`) ? url : null;
      res.json({ ok: true, status: r.data?.status || 'pending', approval_url: approvalUrl });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  router.get('/merchant/pay/:id/wallet-link/:challengeId', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    try {
      const r = await infra.walletLinkStatus({ challengeId: req.params.challengeId, paymentRequestId: check.payment_request_id });
      if (!r.ok) return res.status(400).json({ ok: false, message: messageFor(r, "INFRA couldn't check the wallet link.") });
      res.json({ ok: true, status: r.data?.status || 'pending' });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  // ── Solana Multi-Token Live Conversion (CoinGecko + Jupiter ExactOut) ────
  // Public live board of accepted Solana & long-tail SPL tokens priced by CoinGecko.
  router.get('/solana-tokens', async (req, res) => {
    const network = req.query.network === 'devnet' ? 'devnet' : 'mainnet';
    const mints = typeof req.query.mints === 'string' ? req.query.mints.trim() : '';
    let catalog = null;
    let loadError = null;
    try {
      const r = await infra.payvSolanaCatalog({ network, mints: mints || undefined });
      if (r.ok && r.data) {
        catalog = r.data;
      } else {
        loadError = messageFor(r, 'Could not load live CoinGecko Solana token rates right now.');
      }
    } catch (err) {
      loadError = messageFor(err);
    }
    res.render('solana-tokens', {
      title: 'Pay with any Solana token',
      user: currentUser(req),
      active: 'solana-tokens',
      network,
      mints,
      catalog,
      loadError,
      flash: takeFlash(req),
    });
  });

  router.get('/solana-tokens.json', async (req, res) => {
    const network = req.query.network === 'devnet' ? 'devnet' : 'mainnet';
    const mints = typeof req.query.mints === 'string' ? req.query.mints.trim() : '';
    try {
      const r = await infra.payvSolanaCatalog({ network, mints: mints || undefined });
      if (!r.ok) return res.status(r.status || 400).json({ ok: false, code: r.code, message: messageFor(r) });
      res.json({ ok: true, ...r.data });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  // Scan the connected Solana wallet's SOL & SPL balances and score via CoinGecko.
  router.post('/merchant/pay/:id/solana/tokens', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    const walletAddress = String(req.body.wallet_address || '').trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(walletAddress)) {
      return res.status(400).json({ ok: false, message: 'Connect a Solana wallet first.' });
    }
    const network = req.body.network === 'devnet' ? 'devnet' : 'mainnet';
    const amountUsdcAtomic = req.body.amount_usdc_atomic || undefined;
    try {
      const r = await infra.payvSolanaWalletTokens({ walletAddress, network, amountUsdcAtomic });
      if (!r.ok) return res.status(r.status || 400).json({ ok: false, code: r.code, message: messageFor(r) });
      res.json({ ok: true, ...r.data });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  // Live CoinGecko-guarded Jupiter ExactOut quote for paying PAYV in any Solana token.
  router.post('/merchant/pay/:id/solana/convert-quote', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    const inputMint = String(req.body.input_mint || '').trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(inputMint)) {
      return res.status(400).json({ ok: false, message: 'Pick a valid Solana token mint.' });
    }
    const network = req.body.network === 'devnet' ? 'devnet' : 'mainnet';
    const inputDecimals = Number.isInteger(req.body.input_decimals) ? req.body.input_decimals : undefined;
    const amountUsdcAtomic = req.body.amount_usdc_atomic || undefined;
    const slippageBps = Number.isInteger(req.body.slippage_bps) ? req.body.slippage_bps : undefined;
    try {
      const r = await infra.payvSolanaConvertQuote({ inputMint, inputDecimals, amountUsdcAtomic, network, slippageBps });
      if (!r.ok) {
        return res.status(r.status || 400).json({
          ok: false,
          code: r.code,
          message: messageFor(r),
          details: r.body?.details || null,
        });
      }
      res.json({ ok: true, ...r.data });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  // Build unsigned serialized Solana swap transaction via Jupiter before x402 settlement.
  router.post('/merchant/pay/:id/solana/swap-tx', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    const userPublicKey = String(req.body.user_public_key || '').trim();
    const jupiterQuote = req.body.jupiter_quote;
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(userPublicKey) || !jupiterQuote || typeof jupiterQuote !== 'object') {
      return res.status(400).json({ ok: false, message: 'Refresh your swap quote before signing.' });
    }
    try {
      const r = await infra.payvSolanaSwapTx({ userPublicKey, jupiterQuote });
      if (!r.ok) return res.status(r.status || 400).json({ ok: false, code: r.code, message: messageFor(r) });
      res.json({ ok: true, ...r.data });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  // Server-side Solana RPC helpers (via INFRA) so browsers never hit 403/rate-limited public mainnet RPCs.
  router.get('/merchant/pay/:id/solana/blockhash', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    const network = req.query.network === 'devnet' ? 'devnet' : 'mainnet';
    try {
      const r = await infra.payvSolanaBlockhash({ network });
      if (!r.ok) return res.status(r.status || 400).json({ ok: false, code: r.code, message: messageFor(r) });
      res.json({ ok: true, ...r.data });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  router.post('/merchant/pay/:id/solana/send-tx', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    const signedTransaction = String(req.body.signed_transaction || '').trim();
    const network = req.body.network === 'devnet' ? 'devnet' : 'mainnet';
    if (!signedTransaction || signedTransaction.length > 8192) {
      return res.status(400).json({ ok: false, message: 'Signed Solana transaction is missing or invalid.' });
    }
    try {
      const r = await infra.payvSolanaSendTx({ signedTransaction, network });
      if (!r.ok) return res.status(r.status || 400).json({ ok: false, code: r.code, message: messageFor(r) });
      res.json({ ok: true, ...r.data });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  router.post('/merchant/pay/:id/solana/tx-status', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    const signature = String(req.body.signature || '').trim();
    const network = req.body.network === 'devnet' ? 'devnet' : 'mainnet';
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,96}$/.test(signature)) {
      return res.status(400).json({ ok: false, message: 'Invalid Solana transaction signature.' });
    }
    try {
      const r = await infra.payvSolanaTxStatus({ signature, network });
      if (!r.ok) return res.status(r.status || 400).json({ ok: false, code: r.code, message: messageFor(r) });
      res.json({ ok: true, ...r.data });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  // ── Base Multi-Token Live Conversion (CoinGecko + 0x Swap API v2) ────────
  router.get('/base-tokens', async (req, res) => {
    const network = req.query.network === 'sepolia' ? 'sepolia' : 'mainnet';
    const tokens = typeof req.query.tokens === 'string' ? req.query.tokens.trim() : '';
    let catalog = null;
    let loadError = null;
    try {
      const r = await infra.payvBaseCatalog({ network, tokens: tokens || undefined });
      if (r.ok && r.data) {
        catalog = r.data;
      } else {
        loadError = messageFor(r, 'Could not load live CoinGecko Base token rates right now.');
      }
    } catch (err) {
      loadError = messageFor(err);
    }
    res.render('base-tokens', {
      title: 'Pay with any Base token',
      user: currentUser(req),
      active: 'base-tokens',
      network,
      tokens,
      catalog,
      loadError,
      flash: takeFlash(req),
    });
  });

  router.get('/base-tokens.json', async (req, res) => {
    const network = req.query.network === 'sepolia' ? 'sepolia' : 'mainnet';
    const tokens = typeof req.query.tokens === 'string' ? req.query.tokens.trim() : '';
    try {
      const r = await infra.payvBaseCatalog({ network, tokens: tokens || undefined });
      if (!r.ok) return res.status(r.status || 400).json({ ok: false, code: r.code, message: messageFor(r) });
      res.json({ ok: true, ...r.data });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  router.post('/merchant/pay/:id/base/tokens', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    const walletAddress = String(req.body.wallet_address || '').trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(walletAddress)) {
      return res.status(400).json({ ok: false, message: 'Connect an EVM wallet on Base first.' });
    }
    const network = req.body.network === 'sepolia' ? 'sepolia' : 'mainnet';
    const amountUsdcAtomic = req.body.amount_usdc_atomic || undefined;
    const extraTokens = Array.isArray(req.body.extra_tokens) ? req.body.extra_tokens.slice(0, 10) : undefined;
    try {
      const r = await infra.payvBaseWalletTokens({ walletAddress, network, amountUsdcAtomic, extraTokens });
      if (!r.ok) return res.status(r.status || 400).json({ ok: false, code: r.code, message: messageFor(r) });
      res.json({ ok: true, ...r.data });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  router.post('/merchant/pay/:id/base/convert-quote', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    const inputToken = String(req.body.input_token || '').trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(inputToken)) {
      return res.status(400).json({ ok: false, message: 'Pick a valid Base token address.' });
    }
    const taker = req.body.taker ? String(req.body.taker).trim() : undefined;
    if (taker && !/^0x[0-9a-fA-F]{40}$/.test(taker)) {
      return res.status(400).json({ ok: false, message: 'Invalid Base wallet address.' });
    }
    const network = req.body.network === 'sepolia' ? 'sepolia' : 'mainnet';
    const inputDecimals = Number.isInteger(req.body.input_decimals) ? req.body.input_decimals : undefined;
    const amountUsdcAtomic = req.body.amount_usdc_atomic || undefined;
    const slippageBps = Number.isInteger(req.body.slippage_bps) ? req.body.slippage_bps : undefined;
    try {
      const r = await infra.payvBaseConvertQuote({ inputToken, inputDecimals, taker, amountUsdcAtomic, network, slippageBps });
      if (!r.ok) {
        return res.status(r.status || 400).json({
          ok: false,
          code: r.code,
          message: messageFor(r),
          details: r.body?.details || null,
        });
      }
      res.json({ ok: true, ...r.data });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  router.post('/merchant/pay/:id/base/tx-status', requireUser, async (req, res) => {
    const check = loadCheck(req, res);
    if (!check) return;
    const txHash = String(req.body.tx_hash || '').trim();
    const network = req.body.network === 'sepolia' ? 'sepolia' : 'mainnet';
    if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
      return res.status(400).json({ ok: false, message: 'Invalid Base transaction hash.' });
    }
    try {
      const r = await infra.payvBaseTxStatus({ txHash, network });
      if (!r.ok) return res.status(r.status || 400).json({ ok: false, code: r.code, message: messageFor(r) });
      res.json({ ok: true, ...r.data });
    } catch (err) {
      res.status(503).json({ ok: false, message: messageFor(err) });
    }
  });

  return router;
};
