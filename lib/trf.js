// Minimal TRF + JaVaFo output helpers.
//
// JaVaFo writes pairings in a simple line-oriented format when invoked
// with `-p <file>`. Each line is:
//
//   <count>                    ← header: total number of pairings
//   <white> <black>             ← rest of file: one pairing per line
//
// "white" and "black" are starting-rank numbers (TRF "pairing numbers").
// A bye is encoded as black = "0000". JaVaFo does not number the boards in
// its output — boards are derived from line order (board 1 = first line
// after the header).
//
// Spec reference: github.com/BieremaBoyzProgramming/bbpPairings/blob/master/README.md
// and Ricca's JaVaFo docs at rrweb.org/javafo
//
// Parsing here is forgiving: extra whitespace, optional leading zeros, and
// CRLF line endings are all tolerated. We do NOT validate that the pairing
// numbers actually exist in the source TRF — that's the caller's job
// (Chessmates already has the player list and can cross-check).

'use strict';

const BYE = '0000';

function parsePairingOutput(raw) {
  const lines = String(raw || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) return { pairings: [], count: 0 };
  // First non-empty line is the count. If it doesn't parse, treat it as a
  // pairing row (some configurations omit the count line).
  let i = 0;
  let count = parseInt(lines[0], 10);
  if (Number.isFinite(count) && /^\d+$/.test(lines[0])) i = 1;
  else count = null;
  const pairings = [];
  for (; i < lines.length; i++) {
    const parts = lines[i].split(/\s+/);
    if (parts.length < 2) continue;
    const w = parts[0];
    const b = parts[1];
    // bbpPairings encodes a bye as either the canonical "0000" sentinel
    // or just a plain "0" / "00" (the count of leading zeros varies
    // between versions — observed `0` on v5.0.1 for odd-player Dutch
    // pairings). Any numeric value that parses to zero counts as a bye;
    // anything that parses to a positive integer is a real opponent.
    const blackInt = parseInt(b, 10);
    const isBye = (b === BYE) || (Number.isFinite(blackInt) && blackInt === 0);
    pairings.push({
      board: pairings.length + 1,
      white: parseInt(w, 10) || null,
      black: isBye ? null : (Number.isFinite(blackInt) && blackInt > 0 ? blackInt : null),
      isBye,
    });
  }
  return { pairings, count: count != null ? count : pairings.length };
}

// Lightweight TRF sanity check — used by /pair before we even hand the TRF
// to JaVaFo, so the client gets a 400 with a clear message instead of a
// 500 with "javafo_exit_2". Doesn't aim to be a full TRF validator (that's
// JaVaFo's job); just catches the common mistakes.
function quickValidateTrf(trf) {
  if (typeof trf !== 'string' || !trf.trim()) return { ok: false, reason: 'empty_trf' };
  const lines = trf.split(/\r?\n/);
  const playerLines = lines.filter(l => /^001\s/.test(l));
  if (!playerLines.length) return { ok: false, reason: 'no_player_rows' };
  // TRF-16 player rows are >= 80 chars when populated. Anything massively
  // shorter is almost certainly a truncation.
  const shortest = playerLines.reduce((a, l) => Math.min(a, l.length), Infinity);
  if (shortest < 30) return { ok: false, reason: 'player_row_too_short', detail: 'shortest=' + shortest };
  return { ok: true, players: playerLines.length };
}

module.exports = { parsePairingOutput, quickValidateTrf, BYE };
