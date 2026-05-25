// JaVaFo subprocess wrapper.
//
// JaVaFo is a command-line Java application. Typical invocation (per
// Ricca's docs at rrweb.org/javafo):
//
//   java -jar javafo.jar <input.trf> -p <output.txt>
//
// `-p` writes the new round's pairings to `output.txt` (one per line:
//   "BoardN WhiteId BlackId"  where BlackId is "0000" for byes).
// The input TRF describes the tournament state UP TO (but not including)
// the round we want paired. JaVaFo determines the round from the highest
// round number it sees in the players' result rows.
//
// We invoke it in a temp directory so concurrent requests can't stomp each
// other. The output file is read, parsed by the caller (lib/trf.js), and
// the temp dir is cleaned up regardless of success/failure.

'use strict';

const path = require('node:path');
const fs   = require('node:fs/promises');
const os   = require('node:os');
const { spawn } = require('node:child_process');

const JAR_PATH    = process.env.JAVAFO_JAR || path.join(__dirname, '..', 'vendor', 'javafo.jar');
const TIMEOUT_MS  = Math.max(1000, parseInt(process.env.JAVAFO_TIMEOUT_MS, 10) || 30000);

// Resolve once at startup so /health can report whether the jar is present.
async function jarExists() {
  try { await fs.access(JAR_PATH); return true; } catch (_e) { return false; }
}

// Returns { ok: true, version } or { ok: false, error }.
// JaVaFo prints its version on `--version` (or with no args). We try the
// flag first, fall back to no-args + parsing the banner.
async function probeVersion() {
  if (!(await jarExists())) return { ok: false, error: 'jar_not_found', jarPath: JAR_PATH };
  try {
    const out = await runJava(['-jar', JAR_PATH, '--version'], { timeoutMs: 5000, allowNonZeroExit: true });
    const m = (out.stdout + out.stderr).match(/JaVaFo[\s_v]*([\d.]+)/i);
    if (m) return { ok: true, version: m[1] };
    return { ok: true, version: 'unknown' };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Generic subprocess runner. Resolves with { stdout, stderr, code } once the
// child exits; rejects on timeout or spawn error.
function runJava(args, opts = {}) {
  const timeoutMs = opts.timeoutMs || TIMEOUT_MS;
  const cwd       = opts.cwd || process.cwd();
  return new Promise((resolve, reject) => {
    const child = spawn('java', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch (_e) {}
      reject(new Error('javafo_timeout'));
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
        const err = new Error('javafo_exit_' + code);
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
//   trf         : TRF-16 string (the tournament state through the previous round)
//   round       : the round number to pair (1-based). JaVaFo infers this from
//                 the TRF too, but we accept it for sanity-checking.
//
// Returns { rawOutput, exitCode, durationMs }. Caller parses rawOutput via
// lib/trf.js into structured pairings.
async function pairNextRound({ trf }) {
  if (!(await jarExists())) {
    const e = new Error('jar_not_found'); e.jarPath = JAR_PATH; throw e;
  }
  if (typeof trf !== 'string' || !trf.length) throw new Error('trf_required');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chessmates-pair-'));
  const inPath  = path.join(tmpDir, 'in.trf');
  const outPath = path.join(tmpDir, 'out.txt');
  try {
    await fs.writeFile(inPath, trf, 'utf8');
    const started = Date.now();
    const { stdout, stderr, code } = await runJava(
      ['-jar', JAR_PATH, inPath, '-p', outPath],
      { cwd: tmpDir, allowNonZeroExit: true }
    );
    const durationMs = Date.now() - started;
    // JaVaFo sometimes signals a malformed TRF / config error via a
    // non-zero exit. Surface stdout+stderr so the caller can return a
    // useful error to the client. Non-zero exits with an output file
    // still present can be legitimate (e.g. a warning that wasn't fatal).
    let rawOutput = '';
    try { rawOutput = await fs.readFile(outPath, 'utf8'); } catch (_e) { /* no output file = real failure */ }
    if (!rawOutput && code !== 0) {
      const e = new Error('javafo_failed');
      e.exitCode = code; e.stdout = stdout; e.stderr = stderr;
      throw e;
    }
    return { rawOutput, stdout, stderr, exitCode: code, durationMs };
  } finally {
    // Best-effort cleanup. We don't await this — even on a stuck FS the
    // tmpDir is in /tmp and will be GC'd by the OS eventually.
    fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { pairNextRound, probeVersion, jarExists, JAR_PATH };
