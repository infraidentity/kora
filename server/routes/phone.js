const express = require('express');
const { requireUser, accessToken } = require('../services/session');

// "Check a phone number": the trader types the number they want trade
// messages on, and INFRA says whether it's the number on their INFRA account
// (and whether INFRA confirmed it). Kora never receives the number INFRA has,
// and doesn't keep the one typed here. Uses phone:match (5 checks a day).

const RESULTS = {
  match: 'That\'s the number on your INFRA account.',
  no_match: 'That isn\'t the number on your INFRA account.',
  no_phone_number: 'Your INFRA account has no phone number yet.',
};

module.exports = function phoneRoutes({ infra }) {
  const router = express.Router();

  router.post('/phone/check', requireUser, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const phoneNumber = typeof req.body?.phone_number === 'string' ? req.body.phone_number.trim().slice(0, 40) : '';
    if (!phoneNumber) return res.status(400).json({ ok: false, message: 'Type a phone number to check.' });

    try {
      const token = await accessToken(req, infra);
      if (!token) return res.status(401).json({ ok: false, message: 'Sign in with INFRA again to try this.' });

      const r = await infra.phoneMatch(token, req.user.id, phoneNumber);
      if (r.ok) {
        const result = r.data.result;
        return res.json({
          ok: true,
          result,
          message: RESULTS[result] || 'INFRA answered.',
          phone_verified: r.data.phone_verified === true,
          tries_left_today: r.data.tries_left_today,
        });
      }
      const message = {
        INSUFFICIENT_SCOPE: 'You didn\'t give Kora permission to check your phone number. Sign out, sign in again and allow it.',
        MISSING_SCOPE: 'You didn\'t give Kora permission to check your phone number. Sign out, sign in again and allow it.',
        TOO_MANY_ATTEMPTS: 'That\'s the most checks for today. Try again tomorrow.',
        INVALID_PHONE_NUMBER: 'That isn\'t a phone number.',
      }[r.code] || r.message || 'INFRA couldn\'t check the number right now.';
      return res.status(r.status === 429 ? 429 : 200).json({ ok: false, code: r.code, message });
    } catch (err) {
      if (err.code === 'INFRA_UNREACHABLE') return res.status(503).json({ ok: false, message: err.message });
      return res.status(500).json({ ok: false, message: 'Something went wrong. Please try again.' });
    }
  });

  return router;
};
