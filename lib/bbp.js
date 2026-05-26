// bbpPairings subprocess wrapper.
//
// bbpPairings (https://github.com/BieremaBoyzProgramming/bbpPairings) is a
// FIDE-endorsed Swiss-pairing engine. We picked it over JaVaFo because:
//   - native C++ binary (no JVM startup penalty, smaller image)
//   - Apache 2.0 license (no licensing email needed before redistribution)
//   - JaVaFo's own author says bbpPairings is the better product (rrweb.org/javafo)
//
// CLI invocation for Dutch Swiss (the FIDE default system):
//
//   ./bbpPairings --dutch <input.trf> -p <output.txt>
//
// `-p` writes pairings to `output.txt`, one per line:
//   "<white-rank> <black-rank>"  with black = "0000" for byes.
// The input TRF describes tournament state up to (but not including) the
// round we want paired. bbpPairings infers the round number from the
// highest round seen in players' result rows.
//
// We run the binary in a per-request temp dir so concurrent requests
// can't stomp each other's input/output files.

'use strict';

const path = require('node:path');
const fs   = require('node:fs/promises');
const os   = require('node:os');
const { spawn } = require('node:child_process');

const BIN_PATH    = process.env.BBP_BINARY || path.join(__dirname, '..', 'vendor', 'bbpPairings');
const TIMEOUT_MS  = Math.max(1000, parseInt(process.env.BBP_TIMEOUT_MS, 10) || 30000);
const SYSTEM_FLAG = (process.env.BBP_SYSTEM || 'dutch').toLowerCase();
const VALID_SYSTEMS = new Set(['dutch', 'burstein']);
if (!VALID_SYSTEMS.has(SYSTEM_FLAG)) {
  throw new Error('BBP_SYSTEM must be one of: ' + [...VALID_SYSTEMS].join(', '));
}

async function binaryExists() {
  try { await fs.access(BIN_PATH); return true; } catch (_e) { return false; }
}

// Normalise 001 player-row widths.
//
// bbpPairings reads round data at fixed column positions (opponent at
// col 92 + 10*(N-1), colour at +5, result at +7). When a TRF is pasted
// into a textarea or otherwise round-tripped through a tool that strips
// trailing whitespace, a player whose last round ends in "w " loses the
// trailing space and his line ends up 1-2 cols shorter than his
// neighbours. bbpPairings then reads the next player's "001" prefix as
// part of the previous player's last-round bytes and rejects the file
// with a vague "Error parsing file" / "Invalid line" diagnostic.
//
// Fix: pad every 001 line with trailing spaces to a uniform width:
//   target = max(longest 001 line, 89 + 10 * XXR-rounds)
// 89 + 10*N = column position immediately AFTER round N's result byte,
// i.e. the minimum legal width for an N-round line. Lines that are
// already long enough are left alone.
function _normalizeTrf(trf) {
  if (typeof trf !== 'string' || !trf.length) return trf;
  const lines = trf.split(/\r?\n/);
  let xxrRounds = 0;
  for (const l of lines) {
    const m = /^XXR\s+(\d+)/.exec(l);
    if (m) { xxrRounds = parseInt(m[1], 10) || 0; break; }
  }
  let longestPlayer = 0;
  for (const l of lines) {
    if (/^001\s/.test(l) && l.length > longestPlayer) longestPlayer = l.length;
  }
  const target = Math.max(longestPlayer, xxrRounds > 0 ? (89 + 10 * xxrRounds) : 0);
  if (target <= 0) return trf;
  const out = lines.map(l => {
    if (!/^001\s/.test(l)) return l;
    if (l.length >= target) return l;
    return l + ' '.repeat(target - l.length);
  });
  return out.join('\n');
}

// Returns { ok, version } or { ok: false, error }. bbpPairings prints its
// version on `--help`; we grep for the first version-shaped token.
async function probeVersion() {
  if (!(await binaryExists())) return { ok: false, error: 'binary_not_found', binPath: BIN_PATH };
  try {
    const out = await runBbp(['--help'], { timeoutMs: 5000, allowNonZeroExit: true });
    const m = (out.stdout + out.stderr).match(/(?:bbp\s*pairings?|version)\s*v?([\d.]+)/i)
           || (out.stdout + out.stderr).match(/\bv?(\d+\.\d+(?:\.\d+)?)\b/);
    return { ok: true, version: m ? m[1] : 'unknown' };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function runBbp(args, opts = {}) {
  const timeoutMs = opts.timeoutMs || TIMEOUT_MS;
  const cwd       = opts.cwd || process.cwd();
  return new Promise((resolve, reject) => {
    const child = spawn(BIN_PATH, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch (_e) {}
      reject(new Error('bbp_timeout'));
    }, timeoutMs);
    child.stdout.on('data', (b) => { stdout += b.toString('utf8'); });
    child.stderr.on('data', (b) => { stderr += b.toString('utf8'); });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0 && !opts.allowNonZeroExit) {
        const err = new Error('bbp_exit_' + code);
        err.code = code; err.stdout = stdout; err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stdout, stderr, code });
    });
  });
}

// Pair the next round.
//
//   trf         : TRF-16 string (tournament state through the previous round)
//
// Returns { rawOutput, stdout, stderr, exitCode, durationMs }.
// Caller parses rawOutput via lib/trf.js into structured pairings.
async function pairNextRound({ trf }) {
  if (!(await binaryExists())) {
    const e = new Error('binary_not_found'); e.binPath = BIN_PATH; throw e;
  }
  if (typeof trf !== 'string' || !trf.length) throw new Error('trf_required');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chessmates-pair-'));
  const inPath  = path.join(tmpDir, 'in.trf');
  const outPath = path.join(tmpDir, 'out.txt');
  try {
    await fs.writeFile(inPath, _normalizeTrf(trf), 'utf8');
    const started = Date.now();
    const { stdout, stderr, code } = await runBbp(
      ['--' + SYSTEM_FLAG, inPath, '-p', outPath],
      { cwd: tmpDir, allowNonZeroExit: true }
    );
    const durationMs = Date.now() - started;
    // bbpPairings exits non-zero on malformed TRF / unpairable state and
    // writes diagnostics to stderr. We still try to read the output file —
    // a non-zero exit with a populated output is rare but possible for
    // warning-only conditions. Surface stdout+stderr in the thrown error
    // so the caller can return a useful 4xx/5xx to the client.
    let rawOutput = '';
    try { rawOutput = await fs.readFile(outPath, 'utf8'); } catch (_e) { /* no output = real failure */ }
    if (!rawOutput && code !== 0) {
      const e = new Error('bbp_failed');
      e.exitCode = code; e.stdout = stdout; e.stderr = stderr;
      throw e;
    }
    return { rawOutput, stdout, stderr, exitCode: code, durationMs };
  } finally {
    fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Check a proposed pairing for rule violations. Required by FIDE SPP
// regulation C.04.A.5 ("Free Pairings Checker"): given a TRF that
// describes rounds 1..N-1 complete + round N with the proposed pairings,
// bbpPairings validates whether those pairings comply with the Dutch
// Swiss system (rematch avoidance, colour preferences, score-group
// rules, bye eligibility, etc.).
//
// CLI:  bbpPairings --dutch <input.trf> -c -l <checklist-output.txt>
//
// Exit codes (from bbpPairings README):
//   0 = valid pairing
//   1 = no valid pairings exist for the input
//   2 = invalid input / parse error
//   3 = file access error
//   4 = invalid output / write error
//   5 = invalid options
//
// The checklist file contains a per-round tabular dump of the verified
// state — useful for surfacing WHY a pairing was rejected. We return it
// alongside the exit code so the caller can render it directly.
async function checkPairings({ trf }) {
  if (!(await binaryExists())) {
    const e = new Error('binary_not_found'); e.binPath = BIN_PATH; throw e;
  }
  if (typeof trf !== 'string' || !trf.length) throw new Error('trf_required');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chessmates-check-'));
  const inPath  = path.join(tmpDir, 'in.trf');
  const outPath = path.join(tmpDir, 'check.txt');
  try {
    await fs.writeFile(inPath, _normalizeTrf(trf), 'utf8');
    const started = Date.now();
    const { stdout, stderr, code } = await runBbp(
      ['--' + SYSTEM_FLAG, inPath, '-c', '-l', outPath],
      { cwd: tmpDir, allowNonZeroExit: true }
    );
    const durationMs = Date.now() - started;
    let rawChecklist = '';
    try { rawChecklist = await fs.readFile(outPath, 'utf8'); } catch (_e) { /* no checklist written */ }
    // Pairing is valid iff exit code is 0. Non-zero with no diagnostic
    // output indicates a hard failure (parse error, file-IO etc.) that
    // the caller should surface as 5xx, not as "pairing invalid".
    if (code !== 0 && !rawChecklist && !stderr.trim() && !stdout.trim()) {
      const e = new Error('bbp_check_failed');
      e.exitCode = code; e.stdout = stdout; e.stderr = stderr;
      throw e;
    }
    return {
      valid:        code === 0,
      exitCode:     code,
      checklist:    rawChecklist,
      stdout:       stdout,
      stderr:       stderr,
      durationMs:   durationMs,
    };
  } finally {
    fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { pairNextRound, checkPairings, probeVersion, binaryExists, BIN_PATH, SYSTEM_FLAG, _normalizeTrf };
