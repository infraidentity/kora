const { importPKCS8, jwtDecrypt } = require('jose');
const config = require('../config');

/**
 * Opens what INFRA sends a trusted app. Each identity number, the date of
 * birth and the home address arrive as a JWE (ECDH-ES+A256KW, A256GCM)
 * encrypted to Kora's public key; only Kora's private key opens them.
 *
 * Kora checks each one was made by INFRA for Kora ("iss" infra, "aud" Kora's
 * client id) and hasn't expired. Values are returned to the caller only:
 * never logged, stored or kept in the session.
 */
let keyPromise = null;
function privateKey() {
  keyPromise = keyPromise || importPKCS8(config.trusted.privateKeyPem, 'ECDH-ES+A256KW');
  return keyPromise;
}

async function open(jweToken, { clientId = config.oauth.clientId } = {}) {
  const started = Date.now();
  const { payload, protectedHeader } = await jwtDecrypt(jweToken, await privateKey(), {
    issuer: 'infra',
    audience: clientId,
    keyManagementAlgorithms: ['ECDH-ES+A256KW'],
    contentEncryptionAlgorithms: ['A256GCM'],
  });
  return { payload, kid: protectedHeader.kid, ms: Date.now() - started };
}

/** Show only the last 4 characters of an identity number. */
function maskNumber(value) {
  const s = String(value || '');
  if (s.length <= 4) return '•'.repeat(s.length);
  return '•'.repeat(Math.min(s.length - 4, 8)) + s.slice(-4);
}

/** First letter of each word, the rest hidden: "12 Admiralty Way" -> "1• A•••••••• W••". */
function maskWords(value) {
  return String(value || '').split(/(\s+)/).map((w) => (/\s/.test(w) || !w ? w : w[0] + '•'.repeat(Math.max(w.length - 1, 0)))).join('');
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function formatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
}

module.exports = { open, maskNumber, maskWords, formatDate, _resetForTests: () => { keyPromise = null; } };
