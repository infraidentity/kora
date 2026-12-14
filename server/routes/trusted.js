const express = require('express');
const config = require('../config');
const trusted = require('../infra/trusted');
const { requireUser, accessToken } = require('../services/session');

// "Trusted details, opened only by Kora": Kora has trusted status, so INFRA
// shares the person's identity numbers, date of birth, home address and phone number, each
// encrypted to Kora's own key. Kora opens them on its server, shows the
// person their own details (partly hidden) and keeps nothing: no database,
// no session, no logs. A real trusted app would use them for one stated
// purpose (for example a regulator's customer check) under its agreement.

const LABELS = {
  nin: 'National Identification Number (NIN)',
  passport_number: 'Passport number',
  national_id_number: 'National ID number',
  drivers_licence_number: "Driver's licence number",
  other_id_number: 'ID number',
};

// What each INFRA answer means for this card, in plain words.
function problem(res) {
  switch (res.code) {
    case 'INSUFFICIENT_SCOPE':
    case 'MISSING_SCOPE':
      return { status: 'no_permission', message: 'You didn\'t give Kora this permission. Sign out, sign in again and allow it.' };
    case 'IDENTIFIER_NOT_APPROVED':
      return { status: 'not_approved', message: 'INFRA hasn\'t approved Kora for this one.' };
    case 'NO_DOCUMENTS':
    case 'NO_VERIFIED_DATE_OF_BIRTH':
    case 'NO_VERIFIED_ADDRESS':
    case 'NO_PHONE_NUMBER':
      return { status: 'none', message: 'You haven\'t verified this with INFRA yet.' };
    case 'ENCRYPTION_KEY_REQUIRED':
      return { status: 'failed', message: 'Kora hasn\'t registered its encryption key with INFRA yet.' };
    case 'MISSING_TRUSTED_CODE':
    case 'INVALID_TRUSTED_CODE':
    case 'INSUFFICIENT_TRUST_LEVEL':
      return { status: 'failed', message: 'INFRA didn\'t accept Kora\'s trusted status for this request.' };
    default:
      return { status: 'failed', message: res.message || 'INFRA couldn\'t share this right now.' };
  }
}

module.exports = function trustedRoutes({ infra }) {
  const router = express.Router();

  router.post('/trusted/demo', requireUser, async (req, res) => {
    // Never cache an answer that holds personal details.
    res.set('Cache-Control', 'no-store');
    if (!config.trusted.enabled) {
      return res.json({ ok: false, available: false, message: 'Kora\'s trusted access isn\'t set up on this server.' });
    }
    try {
      const token = await accessToken(req, infra);
      if (!token) return res.status(401).json({ ok: false, message: 'Sign in with INFRA again to try this.' });
      const userId = req.user.id;

      const [docs, dob, address, phone] = await Promise.all([
        infra.sensitiveDocuments(token, userId),
        infra.dateOfBirth(token, userId),
        infra.homeAddress(token, userId),
        infra.phone(token, userId),
      ]);

      const items = [];
      const openOne = async (jwe) => {
        try {
          return await trusted.open(jwe);
        } catch {
          return null; // not made by INFRA for Kora, expired, or not Kora's key
        }
      };

      if (docs.ok) {
        for (const d of docs.data.documents || []) {
          const o = await openOne(d.jwe_token);
          items.push(o
            ? { kind: 'identity', label: LABELS[o.payload.identifier_type] || 'ID number', shown: trusted.maskNumber(o.payload.value), status: 'opened', key_version: d.key_version, open_ms: o.ms, jwe_kb: +(d.jwe_token.length / 1024).toFixed(1) }
            : { kind: 'identity', label: LABELS[d.identifier_type] || 'ID number', status: 'failed', message: 'Kora couldn\'t open this one with its key.' });
        }
      } else items.push({ kind: 'identity', label: 'Identity numbers', ...problem(docs) });

      if (dob.ok) {
        const o = await openOne(dob.data.jwe_token);
        items.push(o && o.payload.date_of_birth
          ? { kind: 'dob', label: 'Date of birth', shown: trusted.formatDate(o.payload.date_of_birth), status: 'opened', key_version: dob.data.key_version, open_ms: o.ms }
          : { kind: 'dob', label: 'Date of birth', status: 'failed', message: 'Kora couldn\'t open this one with its key.' });
      } else items.push({ kind: 'dob', label: 'Date of birth', ...problem(dob) });

      if (address.ok) {
        const o = await openOne(address.data.jwe_token);
        const a = o && o.payload.address;
        items.push(a
          ? {
            kind: 'address',
            label: 'Home address',
            shown: [trusted.maskWords([a.street, a.sub_street].filter(Boolean).join(', ')), a.town, a.state, a.postal_code, a.country].filter(Boolean).join(', '),
            status: 'opened',
            key_version: address.data.key_version,
            open_ms: o.ms,
          }
          : { kind: 'address', label: 'Home address', status: 'failed', message: 'Kora couldn\'t open this one with its key.' });
      } else items.push({ kind: 'address', label: 'Home address', ...problem(address) });

      if (phone.ok) {
        const o = await openOne(phone.data.jwe_token);
        items.push(o && o.payload.phone_number
          ? {
            kind: 'phone',
            label: 'Phone number',
            shown: trusted.maskNumber(o.payload.phone_number) + (o.payload.phone_verified ? ' · confirmed by INFRA' : ' · not confirmed'),
            status: 'opened',
            key_version: phone.data.key_version,
            open_ms: o.ms,
          }
          : { kind: 'phone', label: 'Phone number', status: 'failed', message: 'Kora couldn\'t open this one with its key.' });
      } else items.push({ kind: 'phone', label: 'Phone number', ...problem(phone) });

      const opened = items.filter((i) => i.status === 'opened').length;
      return res.json({ ok: opened > 0, opened, items });
    } catch (err) {
      if (err.code === 'INFRA_UNREACHABLE') return res.status(503).json({ ok: false, message: err.message });
      return res.status(500).json({ ok: false, message: 'Something went wrong. Please try again.' });
    }
  });

  return router;
};
