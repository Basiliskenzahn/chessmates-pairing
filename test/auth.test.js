// Auth middleware tests. Uses a fake req/res to avoid spinning up the
// whole Express app.

'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { requireBearer } = require('../lib/auth');

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

function call(headers, env) {
  const prev = process.env.PAIRING_API_KEY;
  if (env !== undefined) process.env.PAIRING_API_KEY = env;
  const req = { get: (h) => headers[h.toLowerCase()] };
  const res = fakeRes();
  let nexted = false;
  requireBearer(req, res, () => { nexted = true; });
  if (env !== undefined) process.env.PAIRING_API_KEY = prev;
  return { res, nexted };
}

beforeEach(() => { delete process.env.PAIRING_API_KEY; });

test('requireBearer: 503 when env var unset', () => {
  const { res, nexted } = call({}, '');
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, 'service_misconfigured');
  assert.equal(nexted, false);
});

test('requireBearer: 401 when header missing', () => {
  const { res, nexted } = call({}, 'secret');
  assert.equal(res.statusCode, 401);
  assert.equal(nexted, false);
});

test('requireBearer: 401 when token wrong', () => {
  const { res, nexted } = call({ authorization: 'Bearer nope' }, 'secret');
  assert.equal(res.statusCode, 401);
  assert.equal(nexted, false);
});

test('requireBearer: 401 when token differs only in length', () => {
  // Timing-safe compare requires equal lengths. A shorter (or longer)
  // valid-prefix token must NOT slip through.
  const { res, nexted } = call({ authorization: 'Bearer sec' }, 'secret');
  assert.equal(res.statusCode, 401);
  assert.equal(nexted, false);
});

test('requireBearer: passes through with correct token', () => {
  const { res, nexted } = call({ authorization: 'Bearer secret' }, 'secret');
  assert.equal(nexted, true);
  assert.equal(res.statusCode, 200); // untouched
});

test('requireBearer: case-insensitive on Bearer prefix', () => {
  const { res, nexted } = call({ authorization: 'bearer secret' }, 'secret');
  assert.equal(nexted, true);
  assert.equal(res.statusCode, 200);
});
