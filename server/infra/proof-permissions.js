// Which proofs Kora may ask for: the proof:<fact> permissions Kora's app
// picked in the INFRA developer portal (GET /zk/permissions). The portal is
// the one place they're chosen; Kora asks for exactly those at sign-in and
// proves exactly those. Cached for a few minutes. On any problem (proofs off,
// INFRA unreachable) Kora asks for none and sign-in carries on.
const TTL_MS = 5 * 60 * 1000;
let cache = { at: 0, scopes: [] };

async function proofScopes(infra) {
  if (Date.now() - cache.at < TTL_MS) return cache.scopes;
  let scopes = [];
  try {
    const r = typeof infra.zkPermissions === 'function' ? await infra.zkPermissions() : null;
    if (r && r.ok && Array.isArray(r.data && r.data.proof_scopes)) {
      scopes = r.data.proof_scopes.filter((s) => typeof s === 'string' && /^proof:[a-z0-9_]+$/.test(s));
    }
  } catch { /* INFRA unreachable: no proofs this time */ }
  cache = { at: Date.now(), scopes };
  return scopes;
}

const proofFacts = async (infra) => (await proofScopes(infra)).map((s) => s.slice('proof:'.length));

module.exports = { proofScopes, proofFacts, _reset: () => { cache = { at: 0, scopes: [] }; } };
