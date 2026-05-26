// Unit tests for the TRF helpers. Run with `npm test` (node --test).
// These cover parsing the JaVaFo `-p` output and the quick-validate
// guard. JaVaFo itself isn't invoked here — that's an integration test
// that needs the jar.

'use strict';

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { parsePairingOutput, quickValidateTrf } = require('../lib/trf');

test('parsePairingOutput: standard 4-player round 2', () => {
  const raw = [
    '2',
    '1 4',
    '3 2',
  ].join('\n');
  const r = parsePairingOutput(raw);
  assert.equal(r.count, 2);
  assert.equal(r.pairings.length, 2);
  assert.deepEqual(r.pairings[0], { board: 1, white: 1, black: 4, isBye: false });
  assert.deepEqual(r.pairings[1], { board: 2, white: 3, black: 2, isBye: false });
});

test('parsePairingOutput: bye encoded as 0000', () => {
  const raw = ['2', '5 1', '3 0000'].join('\n');
  const r = parsePairingOutput(raw);
  assert.deepEqual(r.pairings[1], { board: 2, white: 3, black: null, isBye: true });
});

test('parsePairingOutput: bye encoded as single "0"', () => {
  // bbpPairings v5.0.1 emits `0` (not `0000`) for the bye opponent in
  // odd-player Dutch pairings. The parser must treat any numeric-zero
  // black side as a bye — otherwise the falsy-zero short-circuit in
  // `parseInt(b) || null` turns the bye into a non-bye pairing with
  // `black: null`, which then trips the "Could not map pairing" error
  // on the client side.
  const raw = ['4', '1 4', '2 5', '3 6', '7 0'].join('\n');
  const r = parsePairingOutput(raw);
  assert.equal(r.pairings.length, 4);
  assert.deepEqual(r.pairings[3], { board: 4, white: 7, black: null, isBye: true });
});

test('parsePairingOutput: bye encoded as "00" or "000"', () => {
  // Defensive — any zero-equivalent count of digits should be a bye.
  const raw1 = ['1', '5 00'].join('\n');
  assert.deepEqual(parsePairingOutput(raw1).pairings[0], { board: 1, white: 5, black: null, isBye: true });
  const raw2 = ['1', '5 000'].join('\n');
  assert.deepEqual(parsePairingOutput(raw2).pairings[0], { board: 1, white: 5, black: null, isBye: true });
});

test('parsePairingOutput: tolerates CRLF + blank lines', () => {
  const raw = '\r\n3\r\n\r\n1 6\r\n2 5\r\n3 4\r\n\r\n';
  const r = parsePairingOutput(raw);
  assert.equal(r.count, 3);
  assert.equal(r.pairings.length, 3);
  assert.equal(r.pairings[2].white, 3);
  assert.equal(r.pairings[2].black, 4);
});

test('parsePairingOutput: empty input → empty pairings', () => {
  const r = parsePairingOutput('');
  assert.deepEqual(r, { pairings: [], count: 0 });
});

test('parsePairingOutput: missing count line falls through to pairings', () => {
  // Some JaVaFo invocations omit the count header. The parser should
  // still pick up the pairing rows.
  const raw = '1 2\n3 4\n';
  const r = parsePairingOutput(raw);
  assert.equal(r.pairings.length, 2);
  assert.equal(r.count, 2);
});

test('quickValidateTrf: rejects empty input', () => {
  assert.deepEqual(quickValidateTrf(''),    { ok: false, reason: 'empty_trf' });
  assert.deepEqual(quickValidateTrf('   '), { ok: false, reason: 'empty_trf' });
  assert.equal(quickValidateTrf(null).ok, false);
});

test('quickValidateTrf: rejects TRF with no player rows', () => {
  const trf = '012 Test Tournament\n022 Test Site\n032 SUI\n';
  const r = quickValidateTrf(trf);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_player_rows');
});

test('quickValidateTrf: accepts a TRF with player rows', () => {
  // Minimal realistic TRF — three players, one round. Padded to the
  // typical TRF-16 column widths so the length check doesn't reject it.
  const player = '001    1      m  GM   Carlsen,Magnus                 2839 NOR     1503014 1981/11/30  1.0    1     w 1';
  const trf = [
    '012 Demo',
    '022 Bergen',
    '032 NOR',
    player,
    player.replace('Carlsen,Magnus', 'Nakamura,Hikaru ').replace('1503014', '2016192'),
    player.replace('Carlsen,Magnus', 'Caruana,Fabiano ').replace('1503014', '2020009'),
  ].join('\n');
  const r = quickValidateTrf(trf);
  assert.equal(r.ok, true);
  assert.equal(r.players, 3);
});
