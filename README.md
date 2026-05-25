# chessmates-pairing

Tiny external service that wraps the FIDE-endorsed Swiss pairing engine
[bbpPairings](https://github.com/BieremaBoyzProgramming/bbpPairings)
behind an HTTP API. Chessmates POSTs a TRF describing the tournament so
far; the service runs bbpPairings and returns the next round's pairings
as JSON.

Lives outside the Chessmates repo because:

- It runs a native binary that's easier to ship in its own Docker image.
- It needs a longer execution budget than Netlify Functions allow (10 s cap).
- Keeping it separate means we can swap the engine (e.g. back to JaVaFo)
  without touching Chessmates' deploy.

### Why bbpPairings over JaVaFo?

Both are FIDE-endorsed engines. We picked bbpPairings because:

- **Native C++ binary** — no JVM startup, smaller container image.
- **Apache 2.0 license** — no licensing email needed before redistributing.
- **Author of JaVaFo agrees**: from <https://rrweb.org/javafo/>: *"after
  bbpPairings was released in August 2016, JaVaFo cannot be considered any
  more the best product on the market."*

The output format is identical (TRF starting-rank numbers, byes as
`0000`), so the rest of the code is engine-agnostic — `lib/trf.js` would
work just as well against JaVaFo if we ever needed to switch back.

---

## API

All routes return JSON. Errors look like `{ ok: false, error: 'code', detail?: '...' }`.

### `GET /health`
Public. Returns service status and whether the bbpPairings binary is
present + invokable.
```
{
  "ok": true,
  "service": "chessmates-pairing",
  "engine": {
    "name": "bbpPairings",
    "available": true,
    "version": "5.0.1",
    "binPath": "/app/vendor/bbpPairings",
    "system": "dutch",
    "error": null
  },
  "uptimeSec": 42
}
```

### `POST /pair`
Auth: `Authorization: Bearer <PAIRING_API_KEY>`.

Body:
```
{ "trf": "<full TRF-16 text up through the previous round>", "round": 2 }
```

Response:
```
{
  "ok": true,
  "round": 2,
  "pairings": [
    { "board": 1, "white": 5, "black": 3, "isBye": false },
    { "board": 2, "white": 1, "black": null, "isBye": true }
  ],
  "count": 2,
  "meta": { "durationMs": 87, "playerRows": 9 },
  "warnings": null
}
```

`white` / `black` are TRF starting-rank numbers (pairing numbers).
Chessmates maps them back to user_id / walkin_id via the same numbers it
wrote into the TRF.

### `POST /check`  *(not yet implemented — Phase 2.5)*
Will accept a TRF + a proposed pairing and report rule violations. This is
the SPP **C.04.A** "Free Pairings Checker" requirement.

---

## Running locally

You need Node 20+. The bbpPairings binary is platform-specific:

### Windows
The Dockerfile builds a Linux binary, so for local Windows dev you need a
separate binary. Two options:
- Run the service in WSL / Docker locally (matches production).
- Build bbpPairings from source under WSL or download a Windows release
  from <https://github.com/BieremaBoyzProgramming/bbpPairings/releases>
  and drop it at `vendor/bbpPairings.exe`. Set `BBP_BINARY=./vendor/bbpPairings.exe`
  in `.env`.

### macOS / Linux
```
# One time
git clone <this repo>
cd chessmates-pairing
cp .env.example .env           # edit PAIRING_API_KEY to anything for local dev

# Build the binary
git clone https://github.com/BieremaBoyzProgramming/bbpPairings.git /tmp/bbp
(cd /tmp/bbp && make engine)
cp /tmp/bbp/bbpPairings vendor/

npm install
npm test                       # unit tests (no engine invocation needed)
npm start
```

Then:
```
curl http://localhost:3000/health
# Expect: { "ok": true, "engine": { "available": true, "version": "...", ... }, ... }
```

A pairing request:
```
curl -X POST http://localhost:3000/pair \
  -H "Authorization: Bearer $(grep PAIRING_API_KEY .env | cut -d= -f2)" \
  -H "Content-Type: application/json" \
  -d '{"trf":"012 Demo\n022 Bergen\n032 NOR\n001    1 ... (full TRF) ...","round":2}'
```

---

## Deploying to Render

This service is built around Render's Docker workflow. The Dockerfile is
two-stage:
1. Compile bbpPairings from a pinned release tag (default `v5.0.1`).
2. Copy the compiled binary into a minimal `node:20-slim` runtime.

### Steps

1. **Create a new GitHub repo** (`chessmates-pairing`) and push this
   directory to it:
   ```
   cd c:/Users/David/chessmates-pairing
   git remote add origin git@github.com:<your-user>/chessmates-pairing.git
   git push -u origin main
   ```

2. **In Render → New → Web Service**, point at the repo. Render auto-
   detects the Dockerfile and builds it (~30 s — `make engine` is fast).

3. **Settings → Environment:**
   - `PAIRING_API_KEY` — generate with
     `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
     Save the same value to add to Netlify in step 5.
   - `BBP_SYSTEM` — optional, defaults to `dutch`. Set to `burstein` only
     if you actually need that system.

4. **Health check path:** `/health`. **Instance type:** Starter ($7/mo
   always-on). Free tier works but cold-starts the Node process; native
   bbpPairings has no startup penalty itself, but Express does.

5. **Plug it into Chessmates** (separate PR, next session):
   - Add Netlify env vars `PAIRING_SERVICE_URL` (e.g.
     `https://chessmates-pairing.onrender.com`) and `PAIRING_API_KEY`.
   - Add a Netlify Function `pair-via-bbp.js` that proxies POSTs to
     the service (so the secret never reaches the browser).
   - Add a `_pairViaBbp()` function in `js/events.js` behind a feature
     flag.

### Upgrading bbpPairings

Bump `ARG BBP_REF=` in the Dockerfile to the new git tag, commit, push —
Render auto-deploys.

---

## Architecture notes

- **One subprocess per request.** Spawning a native binary is ~5 ms — well
  under any noticeable latency.
- **Temp dir per request.** `lib/bbp.js` mkdtemps under `os.tmpdir()` so
  concurrent requests can't stomp each other's input/output files.
- **No persistent state.** The service is stateless and horizontally
  scalable. State lives in Chessmates' Supabase.
- **Time budget.** `BBP_TIMEOUT_MS` env var (default 30 s) bounds each
  call. bbpPairings on a healthy 100-player tournament returns in <200
  ms; the cap exists to catch pathological TRFs that send the engine
  into a slow search.
