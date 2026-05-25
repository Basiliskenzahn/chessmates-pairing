// Chessmates pairing service — wraps JaVaFo behind a small Express API.
// One process per Render container; concurrency-safe because every request
// pairs in its own temp dir (see lib/javafo.js).
//
// Endpoints:
//   GET  /health           — public, returns service + jar status
//   POST /pair             — auth, takes a TRF, returns next-round pairings
//   POST /check            — auth, future FPC endpoint (Phase 2.5)
//
// Errors follow a consistent shape: { ok: false, error: 'machine_code',
// detail?: 'human prose' }. 4xx for client problems (bad TRF, missing
// auth), 5xx for our problems (jar missing, javafo crashed, timeout).

'use strict';

require('node:fs'); // eager-load to surface install-time issues clearly
const express = require('express');

const { requireBearer }                          = require('./lib/auth');
const { pairNextRound, probeVersion, BIN_PATH, SYSTEM_FLAG } = require('./lib/bbp');
const { parsePairingOutput, quickValidateTrf }   = require('./lib/trf');

const app = express();
// 5 MB is plenty — a 1000-player tournament TRF after 11 rounds is ~200 KB.
app.use(express.json({ limit: '5mb' }));

// Cache the version probe so /health is cheap. Refresh on first request and
// every 60 s thereafter; failures are not cached (so a freshly-installed
// jar starts reporting healthy without a redeploy).
let _verCache = null;
let _verCachedAt = 0;
async function getVersion() {
  const now = Date.now();
  if (_verCache && _verCache.ok && (now - _verCachedAt) < 60_000) return _verCache;
  _verCache = await probeVersion();
  if (_verCache.ok) _verCachedAt = now;
  return _verCache;
}

app.get('/health', async (req, res) => {
  const ver = await getVersion();
  res.json({
    ok: ver.ok,
    service: 'chessmates-pairing',
    engine: {
      name:      'bbpPairings',
      available: ver.ok,
      version:   ver.version || null,
      binPath:   BIN_PATH,
      system:    SYSTEM_FLAG,
      error:     ver.error || null,
    },
    uptimeSec: Math.round(process.uptime()),
  });
});

app.post('/pair', requireBearer, async (req, res) => {
  const { trf, round } = req.body || {};
  const vc = quickValidateTrf(trf);
  if (!vc.ok) {
    return res.status(400).json({ ok: false, error: 'invalid_trf', detail: vc.reason });
  }
  try {
    const result = await pairNextRound({ trf });
    const parsed = parsePairingOutput(result.rawOutput);
    res.json({
      ok: true,
      round:    round || null,         // echo back for client correlation
      pairings: parsed.pairings,
      count:    parsed.count,
      meta: {
        durationMs: result.durationMs,
        playerRows: vc.players,
      },
      // Surface JaVaFo's stderr only when it actually said something — it's
      // useful for debugging but noisy on the happy path.
      warnings: (result.stderr || '').trim() || null,
    });
  } catch (e) {
    const detail = (e.stderr || e.stdout || e.message || '').slice(0, 2000);
    const status = e.message === 'bbp_timeout'        ? 504
                 : e.message === 'binary_not_found'   ? 503
                 : 500;
    res.status(status).json({ ok: false, error: e.message || 'pair_failed', detail });
  }
});

// Phase 2.5 — Free Pairings Checker. The shape mirrors /pair but the
// implementation is a stub that points to where the real check will hook
// in. Returning 501 makes it discoverable in the API without lying about
// being functional.
app.post('/check', requireBearer, (req, res) => {
  res.status(501).json({ ok: false, error: 'not_implemented', detail: 'FPC check endpoint will land in Phase 2.5.' });
});

// Last-resort 404 with the same error shape as the rest of the API.
app.use((req, res) => {
  res.status(404).json({ ok: false, error: 'not_found', path: req.path });
});

const port = parseInt(process.env.PORT, 10) || 3000;
app.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log('[chessmates-pairing] listening on :' + port + '  (engine: bbpPairings ' + SYSTEM_FLAG + ', bin: ' + BIN_PATH + ')');
});
