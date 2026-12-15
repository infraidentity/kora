/**
 * A stand-in for server/infra/client.js. Every method answers like INFRA's
 * API ({ ok, status, body, data, code, message }); tests override per case.
 */
const ok = (data, status = 200) => ({ ok: true, status, body: { success: true, data }, data, code: null, message: null });
const fail = (status, code, message, extra = {}) => ({
  ok: false, status, body: { success: false, error: { code, message }, ...extra }, data: undefined, code, message,
});

function fakeInfra(overrides = {}) {
  const user = {
    proofScopes: ['age_over_18', 'age_over_21', 'kyc_verified', 'unique_human', 'phone_verified', 'address_verified', 'watchlist_clear', 'resident_country', 'resident_state', 'postal_region'].map((f) => `proof:${f}`),
    id: '11111111-2222-3333-4444-555555555555',
    profile: { email: 'nina@example.com', first_name: 'Nina', last_name: 'Hart', country: 'US', username: 'nina', profile_url: 'https://infraidentity.com/@nina' },
    kyc: [{ kyc_level: 'level_1', status: 'verified', verified_at: '2026-05-01T10:00:00Z', provider: 'dojah' }],
    claims: [
      { claim_type: 'kyc_verified', provider: 'infra', proof_hash: '0xproofhash000000000000000000000001', expires_at: null },
      { claim_type: 'age_over_18', provider: 'infra', proof_hash: '0xproofhash000000000000000000000002', expires_at: null },
    ],
  };
  const calls = [];
  const track = (name, fn) => (...args) => { calls.push({ name, args }); return Promise.resolve(fn(...args)); };

  const infra = {
    user,
    calls,
    authorizeUrl: ({ state, codeChallenge, optional = true, skip = [] }) => `https://hydra.test/oauth2/auth?state=${state}&code_challenge=${codeChallenge}${optional ? '&optional=1' : ''}${skip.length ? `&skip=${encodeURIComponent(skip.join(' '))}` : ''}`,
    exchangeCode: track('exchangeCode', () => ({ ok: true, status: 200, body: { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600, scope: 'profile:read kyc:read claims:read documents:metadata' } })),
    refreshToken: track('refreshToken', () => ({ ok: true, status: 200, body: { access_token: 'at-2', expires_in: 3600 } })),
    me: track('me', () => ok({ userId: user.id, scope: 'profile:read kyc:read' })),
    profile: track('profile', () => ok({ user_id: user.id, ...user.profile })),
    kyc: track('kyc', () => (user.kyc.length ? ok({ user_id: user.id, kyc_records: user.kyc }) : fail(404, 'KYC_NOT_FOUND', 'No KYC profile found for user'))),
    claims: track('claims', () => ok({ user_id: user.id, claims: user.claims })),
    // The proofs Kora's app picked in the developer portal (all ten unless a test says otherwise).
    zkPermissions: track('zkPermissions', () => ok({ proof_scopes: user.proofScopes, facts: user.proofScopes.map((p) => p.replace('proof:', '')) })),
    // The number itself is trusted data (tests/trusted.test.js); here only the check.
    phone: track('phone', () => fail(404, 'NO_PHONE_NUMBER', 'No phone number')),
    phoneMatch: track('phoneMatch', (token, userId, number) => {
      if (!user.phone) return ok({ user_id: user.id, result: 'no_phone_number', phone_verified: false, tries_left_today: 4 });
      const digits = (v) => String(v).replace(/\D/g, '');
      return ok({ user_id: user.id, result: digits(number) === digits(user.phone.phone_number) ? 'match' : 'no_match', phone_verified: user.phone.phone_verified === true, tries_left_today: 4 });
    }),
    documents: track('documents', () => ok({ user_id: user.id, documents: [{ document_type: 'passport', status: 'verified', expiry_date: '2030-01-01', verified_at: '2026-05-01' }] })),
    redeemConnectCode: track('redeemConnectCode', ({ app }) => ok({
      status: 'approved',
      request_id: 'req_1',
      user_id: app === 'payv' ? 'sandbox-user-1' : user.id,
      data: app === 'payv' ? {} : {
        profile: { first_name: 'Nina', last_name: 'Hart', email: 'nina@example.com', country: 'US', username: 'nina' },
        kyc: { kyc_level: 'level_1', status: 'verified', verified_at: '2026-04-01T00:00:00Z', provider: 'dojah' },
      },
      issued_at: '2026-10-21T00:00:00Z',
      signature: 'abc',
    })),
    verifyConnectResult: track('verifyConnectResult', () => ({
      sub: user.id,
      jti: 'req_1',
      data: { profile: { first_name: 'Nina', last_name: 'Hart', country: 'US' }, kyc: { kyc_level: 'level_1', status: 'verified' } },
    })),
    verifyClaim: track('verifyClaim', () => ok({ valid: true, claim_type: 'kyc_verified' })),
    acknowledgeDeletion: track('acknowledgeDeletion', () => ok({ acknowledged: true })),
    payvVerification: track('payvVerification', ({ paymentSignature, payerAddress }) => (paymentSignature
      ? ok({ payment_request_id: 'pr_1', status: 'consumed', tx_hash: '0xtx1234567890abcdef', profile: { first_name: 'Sade', last_name: 'Ade', country: 'NG' }, kyc: { kyc_level: 'level_1', status: 'verified', verified_at: '2026-03-01T00:00:00Z' } })
      : fail(402, 'PAYMENT_REQUIRED', 'Payment is required', {
        payment_request_id: 'pr_1', amount_display: '0.95', asset_symbol: 'USDC', payer_requirement: 'any',
        ...(payerAddress ? { payer_address: payerAddress.toLowerCase() } : {}),
        x402Version: 2, resource: { url: 'https://api.infraidentity.com/api/v1/payv/verification' }, extensions: { 'builder-code': { info: { a: 'bc_infra' } } },
        accepts: [{ scheme: 'exact', network: 'eip155:84532', amount: '950000', payTo: '0x000000000000000000000000000000000000dEaD', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', maxTimeoutSeconds: 300 }],
      }))),
    startWalletLink: track('startWalletLink', () => ok({ challenge_id: 'ch_1', message: 'Link wallet to INFRA' })),
    signWalletLink: track('signWalletLink', () => ok({ challenge_id: 'ch_1', status: 'pending' })),
    walletLinkStatus: track('walletLinkStatus', () => ok({ challenge_id: 'ch_1', status: 'linked' })),
    payvSolanaCatalog: track('payvSolanaCatalog', ({ network = 'mainnet' } = {}) => ok({
      network,
      fee_usdc_atomic: '950000',
      fee_usdc_display: '0.95',
      risk_policy: { min_liquidity_usd: 50000, tier1_liquidity_usd: 250000, min_volume_24h_usd: 10000, max_spread_pct: 2.5, max_price_impact_pct: 2.0 },
      summary: { total: 3, direct: 1, accepted: 1, long_tail: 1, blocked: 0 },
      tokens: [
        { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', name: 'USD Coin', decimals: 6, usd_price: 1, change_24h_pct: 0, liquidity_usd: 1e9, volume_24h_usd: 5e8, status: 'direct', tier_label: 'Direct x402 settlement', swap_required: false, estimated_input_display: '0.95', reason: 'Direct gasless x402 USDC settlement' },
        { mint: 'So11111111111111111111111111111111111111112', symbol: 'SOL', name: 'Solana', decimals: 9, usd_price: 190, change_24h_pct: 3.1, liquidity_usd: 4.5e8, volume_24h_usd: 9e8, status: 'accepted', tier_label: 'Accepted Solana token', swap_required: true, estimated_input_display: '0.005025', reason: 'High-liquidity Solana asset verified by CoinGecko' },
        { mint: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', symbol: 'SAMO', name: 'Samoyedcoin', decimals: 9, usd_price: 0.012, change_24h_pct: -1.2, liquidity_usd: 150000, volume_24h_usd: 42000, status: 'long_tail', tier_label: 'Long-tail SPL (CoinGecko verified)', swap_required: true, estimated_input_display: '79.56', reason: 'Long-tail SPL passing CoinGecko liquidity ($150.0k) and volume checks' },
      ],
      attribution: { provider: 'CoinGecko API', url: 'https://www.coingecko.com' },
    })),
    payvSolanaWalletTokens: track('payvSolanaWalletTokens', ({ walletAddress, network = 'mainnet' }) => ok({
      network,
      wallet_address: walletAddress,
      fee_usdc_atomic: '950000',
      fee_usdc_display: '0.95',
      summary: { total_tokens: 2, direct_ready: false, swappable_ready: 1, long_tail_ready: 0, blocked_count: 0 },
      tokens: [
        { mint: 'So11111111111111111111111111111111111111112', symbol: 'SOL', name: 'Solana', decimals: 9, usd_price: 190, change_24h_pct: 3.1, liquidity_usd: 4.5e8, volume_24h_usd: 9e8, status: 'accepted', tier_label: 'Accepted Solana token', swap_required: true, estimated_input_display: '0.005025', balance_atomic: '50000000', balance_display: '0.05', balance_usd: 9.5, can_afford: true },
        { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', name: 'USD Coin', decimals: 6, usd_price: 1, change_24h_pct: 0, liquidity_usd: 1e9, volume_24h_usd: 5e8, status: 'direct', tier_label: 'Direct x402 settlement', swap_required: false, estimated_input_display: '0.95', balance_atomic: '0', balance_display: '0', balance_usd: 0, can_afford: false },
      ],
      attribution: { provider: 'CoinGecko API', url: 'https://www.coingecko.com' },
    })),
    payvSolanaConvertQuote: track('payvSolanaConvertQuote', ({ inputMint, network = 'mainnet' }) => ok({
      mode: network === 'devnet' ? 'devnet_preview' : 'mainnet_live',
      network,
      swap_required: true,
      swap_executable: network !== 'devnet',
      input_mint: inputMint,
      input_symbol: 'SOL',
      input_decimals: 9,
      input_amount_atomic: '5025000',
      input_amount_display: '0.005025',
      output_usdc_atomic: '950000',
      output_usdc_display: '0.95',
      coingecko_usd_price: 190,
      coingecko_liquidity_usd: 4.5e8,
      spread_pct: 0.42,
      price_impact_pct: 0.08,
      slippage_bps: 100,
      route_label: 'Raydium CLMM',
      jupiter_quote: network === 'devnet' ? null : { inputMint, outputMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', inAmount: '5025000', outAmount: '950000' },
    })),
    payvSolanaSwapTx: track('payvSolanaSwapTx', () => ok({
      swap_transaction: 'AQABAgMEBQ==',
      last_valid_block_height: 289123456,
      output_usdc_atomic: '950000',
      output_usdc_display: '0.95',
    })),
    payvSolanaBlockhash: track('payvSolanaBlockhash', ({ network = 'mainnet' } = {}) => ok({
      network,
      blockhash: 'GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi',
      last_valid_block_height: 289123456,
    })),
    payvSolanaSendTx: track('payvSolanaSendTx', ({ network = 'mainnet' } = {}) => ok({
      network,
      signature: '5' + 'A'.repeat(87),
    })),
    payvSolanaTxStatus: track('payvSolanaTxStatus', ({ signature, network = 'mainnet' } = {}) => ok({
      network,
      signature,
      found: true,
      confirmed: true,
      finalized: false,
      confirmation_status: 'confirmed',
      err: null,
    })),
    payvBaseCatalog: track('payvBaseCatalog', ({ network = 'mainnet' } = {}) => ok({
      network,
      chain_id: network === 'sepolia' ? 84532 : 8453,
      settlement_asset: { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
      fee_usdc_atomic: '950000',
      fee_usdc_display: '0.95',
      risk_policy: { min_liquidity_usd: 50000, tier1_liquidity_usd: 250000, min_volume_24h_usd: 10000, max_spread_pct: 2.5 },
      summary: { total: 3, direct: 1, accepted: 2, long_tail: 0, blocked: 0 },
      tokens: [
        { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', name: 'USD Coin', decimals: 6, usd_price: 1, change_24h_pct: 0, liquidity_usd: 1e9, volume_24h_usd: 5e8, status: 'direct', tier_label: 'Direct x402 settlement', swap_required: false, estimated_input_display: '0.95', reason: 'Direct gasless EIP-3009 x402 USDC settlement' },
        { address: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE', symbol: 'ETH', name: 'Ether', decimals: 18, usd_price: 3000, change_24h_pct: 2.1, liquidity_usd: 4.5e8, volume_24h_usd: 2e8, status: 'accepted', tier_label: 'Accepted Base token', swap_required: true, estimated_input_display: '0.00032', reason: 'High-liquidity Base asset verified by CoinGecko' },
        { address: '0x940181a94A35A4569E4529A3CDfB74e38FD98631', symbol: 'AERO', name: 'Aerodrome Finance', decimals: 18, usd_price: 1.25, change_24h_pct: 4.2, liquidity_usd: 8.5e7, volume_24h_usd: 4.5e7, status: 'accepted', tier_label: 'Accepted Base token', swap_required: true, estimated_input_display: '0.77', reason: 'High-liquidity Base asset verified by CoinGecko' },
      ],
      attribution: { provider: 'CoinGecko API + 0x Swap API v2', url: 'https://www.coingecko.com' },
    })),
    payvBaseWalletTokens: track('payvBaseWalletTokens', ({ walletAddress, network = 'mainnet' } = {}) => ok({
      wallet_address: walletAddress,
      network,
      chain_id: network === 'sepolia' ? 84532 : 8453,
      fee_usdc_atomic: '950000',
      fee_usdc_display: '0.95',
      summary: { total_tokens: 2, direct_ready: false, swappable_ready: 1, blocked: 0, has_eth_for_swap_gas: true },
      tokens: [
        { address: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE', symbol: 'ETH', name: 'Ether', decimals: 18, usd_price: 3000, change_24h_pct: 2.1, liquidity_usd: 4.5e8, volume_24h_usd: 2e8, status: 'accepted', tier_label: 'Accepted Base token', swap_required: true, estimated_input_display: '0.00032', balance_atomic: '50000000000000000', balance_display: '0.05', balance_usd: 150, can_afford: true },
        { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', name: 'USD Coin', decimals: 6, usd_price: 1, change_24h_pct: 0, liquidity_usd: 1e9, volume_24h_usd: 5e8, status: 'direct', tier_label: 'Direct x402 settlement', swap_required: false, estimated_input_display: '0.95', balance_atomic: '0', balance_display: '0', balance_usd: 0, can_afford: false },
      ],
      attribution: { provider: 'CoinGecko API + 0x Swap API v2', url: 'https://www.coingecko.com' },
    })),
    payvBaseConvertQuote: track('payvBaseConvertQuote', ({ inputToken, network = 'mainnet' }) => ok({
      mode: network === 'sepolia' ? 'sepolia_preview' : 'mainnet_live',
      network,
      chain_id: network === 'sepolia' ? 84532 : 8453,
      swap_required: true,
      swap_executable: network !== 'sepolia',
      input_token: inputToken,
      input_symbol: 'ETH',
      input_decimals: 18,
      input_amount_atomic: '323000000000000',
      input_amount_display: '0.000323',
      output_usdc_atomic: '968000',
      output_usdc_display: '0.968',
      min_output_usdc_atomic: '958000',
      min_output_usdc_display: '0.958',
      coingecko_usd_price: 3000,
      coingecko_liquidity_usd: 4.5e8,
      spread_pct: 0.12,
      slippage_bps: 100,
      route_label: 'Aerodrome_Slipstream',
      approval_required: false,
      approval_tx: null,
      transaction: network === 'sepolia' ? null : { to: '0xDeF1C0ded9bec7F1a1670819833240f027b25EfF', data: '0xdeadbeef', value: '323000000000000', gas: '210000' },
    })),
    payvBaseTxStatus: track('payvBaseTxStatus', ({ txHash, network = 'mainnet' } = {}) => ok({
      tx_hash: txHash,
      network,
      confirmed: true,
      reverted: false,
      block_number: 25123456,
    })),
    ...overrides,
  };
  return infra;
}

module.exports = { fakeInfra, ok, fail };
