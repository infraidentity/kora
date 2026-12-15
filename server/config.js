require('dotenv').config();

/**
 * Everything Kora reads from the environment, in one place.
 *
 * Kora is one INFRA app: its plan covers "Sign in with INFRA" and INFRA
 * Connect, and the Pay-As-You-Verify add-on (switched on in the developer
 * portal's Billing page) pays for the merchant badge.
 *
 * PayV uses the same app. PAYV_CLIENT_ID / PAYV_CLIENT_SECRET are optional:
 * set them to the SAME app's test credentials while INFRA hasn't opened live
 * PayV payments (test credentials settle on Base Sepolia, with sandbox users);
 * leave them empty to use CLIENT_ID / CLIENT_SECRET.
 */
const env = process.env;

const config = {
  env: env.NODE_ENV || 'development',
  port: Number(env.PORT || 3002),
  dbPath: env.DB_PATH || require('path').join(__dirname, '../data/kora.db'),
  sessionSecret: env.SESSION_SECRET || 'kora-dev-only-session-secret-change-me',

  apiBase: (env.INFRA_API_BASE_URL || 'https://api.infraidentity.com').replace(/\/$/, ''),
  // "iss" on results INFRA signs (Connect results, claim credentials).
  issuer: env.INFRA_ISSUER || 'https://api.infraidentity.com',
  accountsUrl: (env.INFRA_ACCOUNTS_URL || 'https://accounts.infraidentity.com').replace(/\/$/, ''),

  oauth: {
    clientId: env.CLIENT_ID || '',
    clientSecret: env.CLIENT_SECRET || '',
    redirectUri: env.REDIRECT_URI || 'http://localhost:3002/callback',
    scopes: env.SCOPES || 'profile:read kyc:read claims:read documents:metadata offline_access',
    // Asked for too, but sign-in still works without them: if Kora's app on
    // INFRA doesn't allow one yet, Kora signs in again without it.
    // phone:match checks a number the trader types against the one INFRA has
    // (match or not, never the number). The number itself is trusted data.
    // Proof permissions aren't listed here: Kora asks for the ones its app
    // picked in the INFRA developer portal (infra/proof-permissions.js).
    // Optional, so a permission INFRA refuses never stops sign-in: Kora drops
    // only that one and asks again (routes/auth.js).
    optionalScopes: env.OPTIONAL_SCOPES ?? 'phone:match',
    authUrl: env.HYDRA_AUTH_URL || 'https://oauth.infraidentity.com/oauth2/auth',
    tokenUrl: env.HYDRA_TOKEN_URL || 'https://oauth.infraidentity.com/oauth2/token',
  },

  // Reown (WalletConnect) project id for the wallet picker's QR / mobile-wallet option. It is public by design;
  // the project must allow this site's domain. Without it the picker just leaves that option out.
  reownProjectId: env.REOWN_PROJECT_ID || '',

  payv: {    clientId: env.PAYV_CLIENT_ID || env.CLIENT_ID || '',
    clientSecret: env.PAYV_CLIENT_ID ? (env.PAYV_CLIENT_SECRET || '') : (env.CLIENT_SECRET || ''),
  },

  // Trusted status: INFRA shares identity numbers, the date of birth and the
  // home address, each encrypted to Kora's own public key. Both values are
  // secrets: set them in the host's environment, never in this repo.
  //   TRUSTED_CODE            the trusted code from the developer portal (shown once)
  //   ENCRYPTION_PRIVATE_KEY  the EC P-256 private key (PKCS#8 PEM) whose public
  //                           half is registered under Trusted status
  // Without both, the trusted permissions aren't asked for at sign-in.
  trusted: {
    code: env.TRUSTED_CODE || '',
    privateKeyPem: (env.ENCRYPTION_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    scopes: env.TRUSTED_SCOPES ?? 'documents:sensitive dob:read address:read phone:read',
  },

  // Signs both webhooks and deletion callbacks (INFRA uses the app's webhook
  // secret for both).
  webhookSecret: env.WEBHOOK_SECRET || '',

  // Opens /dev (API calls and webhooks). Without it, /dev only works locally.
  devPanelKey: env.DEV_PANEL_KEY || '',
};

config.isProduction = config.env === 'production';
config.trusted.enabled = Boolean(config.trusted.code && config.trusted.privateKeyPem);
// Asked for like the other optional permissions: if INFRA hasn't approved one
// for Kora, sign-in falls back to asking without the optional ones.
if (config.trusted.enabled && config.trusted.scopes) {
  config.oauth.optionalScopes = [config.oauth.optionalScopes, config.trusted.scopes].filter(Boolean).join(' ');
}

// The dev fallback is public (it's in this file): anyone could sign session
// cookies with it. A deployed Kora must set its own.
if (config.isProduction && !env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET must be set in production');
}

module.exports = config;
