// Bearer-token middleware. Every /pair and /check request must include
// `Authorization: Bearer <PAIRING_API_KEY>`. The key is set as a Render env
// var; Chessmates signs requests with the same value injected via a Netlify
// env var (so it's never in the client bundle).
//
// We use a constant-time compare (timingSafeEqual) so the response time
// doesn't leak which prefix of the key was correct.

'use strict';

const crypto = require('node:crypto');

function _equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function requireBearer(req, res, next) {
  const expected = process.env.PAIRING_API_KEY;
  if (!expected) {
    // Fail closed — refusing every request is safer than silently letting
    // them through if someone forgot to set the env var on Render.
    return res.status(503).json({ ok: false, error: 'service_misconfigured', detail: 'PAIRING_API_KEY not set' });
  }
  const header = req.get('authorization') || '';
  const m = header.match(/^Bearer\s+(.+)$/i);
  if (!m || !_equal(m[1].trim(), expected)) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }
  next();
}

module.exports = { requireBearer };
