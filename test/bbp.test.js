// Unit tests for the bbpPairings wrapper helpers. The subprocess itself
// is not invoked here (that's an integration test that needs the binary).
// These cover the pure-JS helpers: _normalizeTrf.

'use strict';

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { _normalizeTrf } = require('../lib/bbp');

// Reference player line for the tests. Width = 99 chars (round 1
// "0002 w 1" ends at col 99). bbpPairings reads round data at fixed
// column positions, so two player rows in the same TRF MUST have the
// same length — otherwise the engine reads the next player's "001"
// prefix as part of the previous player's last-round bytes and rejects
// the file.
const P1_FULL  = '001    1      m  GM Gonzalez Acosta,Bernal         2517 CRC      6500327 1975/06/11  0.0    1     0002 w 1';
const P1_TRIM  = P1_FULL.replace(/\s+$/, '');           // textarea-pasted shape
const P2_FULL  = '001    2      m  IM Bermudez Vinces,Carlos        2401 CRI      6500611 1980/02/02  0.0    2     0001 b 0';
const P2_TRIM  = P2_FULL.replace(/\s+$/, '');

test('_normalizeTrf: pads short 001 lines to the longest 001-line width', () => {
  const trf = [
    '012 Demo',
    '022 Site',
    '032 ESP',
    'XXR 5',
    'XXC white1',
    P1_FULL,    // 100+ chars
    P2_TRIM,    // trailing-whitespace stripped
  ].join('\n');
  const out = _normalizeTrf(trf).split('\n');
  const playerLines = out.filter(l => /^001\s/.test(l));
  assert.equal(playerLines.length, 2);
  assert.equal(playerLines[0].length, playerLines[1].length);
});

test('_normalizeTrf: pads to XXR width even if all 001 lines were trimmed', () => {
  // Pathological case — every line was stripped of trailing whitespace
  // (e.g. all pasted into the same textarea). Without XXR we'd be
  // unable to recover the target width; with XXR=5 we expect lines
  // padded to at least 89 + 10*5 = 139.
  const trf = [
    '012 Demo',
    'XXR 5',
    P1_TRIM,
    P2_TRIM,
  ].join('\n');
  const out = _normalizeTrf(trf).split('\n');
  const playerLines = out.filter(l => /^001\s/.test(l));
  for (const l of playerLines) {
    assert.ok(l.length >= 89 + 10 * 5, 'expected >= 139, got ' + l.length);
  }
});

test('_normalizeTrf: leaves non-001 lines untouched', () => {
  const trf = [
    '012 Demo',
    '022 Site',
    'XXR 3',
    P1_FULL,
  ].join('\n');
  const out = _normalizeTrf(trf).split('\n');
  assert.equal(out[0], '012 Demo');
  assert.equal(out[1], '022 Site');
  assert.equal(out[2], 'XXR 3');
});

test('_normalizeTrf: idempotent — running twice yields the same result', () => {
  const trf = [
    'XXR 4',
    P1_FULL,
    P2_TRIM,
  ].join('\n');
  const once  = _normalizeTrf(trf);
  const twice = _normalizeTrf(once);
  assert.equal(once, twice);
});

test('_normalizeTrf: handles empty / falsy input without throwing', () => {
  assert.equal(_normalizeTrf(''), '');
  assert.equal(_normalizeTrf(null), null);
  assert.equal(_normalizeTrf(undefined), undefined);
});

test('_normalizeTrf: no XXR, no 001 lines → leaves input alone', () => {
  const trf = '012 Demo\n022 Site\n032 ESP\n';
  assert.equal(_normalizeTrf(trf), trf);
});
