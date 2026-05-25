# chessmates-pairing

Tiny external service that wraps the FIDE-endorsed Swiss pairing engine
([JaVaFo](https://rrweb.org/javafo)) behind an HTTP API. Chessmates POSTs
a TRF describing the tournament so far; the service runs JaVaFo and
returns the next round's pairings as JSON.

Lives outside the Chessmates repo because:

- It needs a Java runtime (Netlify Functions don't have one).
- It needs a longer execution budget than Netlify allows (10 s cap).
- Keeping it separate means we can swap the engine (e.g. to bbpPairings)
  without touching Chessmates' deploy.

## API

All routes return JSON. Errors look like `{ ok: false, error: 'code', detail?: '...' }`.

### `GET /health`
Public. Returns service status and whether the JaVaFo jar is present + invokable.
```
{
  "ok": true,
  "service": "chessmates-pairing",
  "javafo": { "available": true, "version": "2.2", "jarPath": "/app/vendor/javafo.jar", "error": null },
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

`white` / `black` are TRF starting-rank numbers (pairing numbers — what
JaVaFo calls "Starting Rank"). The Chessmates side maps them back to
user_id / walkin_id via the same numbers it wrote into the TRF.

### `POST /check`  *(not yet implemented — Phase 2.5)*
Will accept a TRF + a proposed pairing and report rule violations. This is
the SPP **C.04.A** "Free Pairings Checker" requirement.

---

## Running locally

You need Node 20+ and a JRE 17+ on `PATH` (`java -version`).

```
# One time
git clone <this repo>
cd chessmates-pairing
cp .env.example .env           # edit PAIRING_API_KEY to anything for local dev

# Get the JaVaFo jar
#   → see "Getting JaVaFo" below
mv ~/Downloads/javafo*.jar vendor/javafo.jar

npm install
npm test                       # unit tests (no JaVaFo invocation needed)
npm start
```

Then in another terminal:
```
curl http://localhost:3000/health
# Expect: { "ok": true, "javafo": { "available": true, ... }, ... }
```

A pairing request:
```
curl -X POST http://localhost:3000/pair \
  -H "Authorization: Bearer $(grep PAIRING_API_KEY .env | cut -d= -f2)" \
  -H "Content-Type: application/json" \
  -d '{"trf":"012 Demo\n022 Bergen\n032 NOR\n001    1 ... (full TRF) ...","round":2}'
```

---

## Getting JaVaFo

The jar is **not** checked into this repo (per Ricca's licensing notes — we
redistribute via official channels only). Steps:

1. Visit <https://rrweb.org/javafo/age/index.html>.
2. Download the latest `JaVaFo*.jar`.
3. Either:
   - **Local dev:** drop it at `vendor/javafo.jar`.
   - **Render deploy:** see below (we commit the jar to a branch the
     Dockerfile copies from, OR fetch it at build time via a build hook).

The jar is gitignored by default. If you want to commit it on a dedicated
branch for the Render build, `git add -f vendor/javafo.jar` on that branch.

> **TODO before submitting for FIDE endorsement:** email Ricca
> (roberto.ricca on the FIDE site) to confirm we can embed and redistribute
> JaVaFo. Tornelo did the same. Until that's confirmed, this stays a
> dev-only setup.

---

## Deploying to Render

This service is built around Render's Docker workflow.

1. **Create a new GitHub repo** (`chessmates-pairing`) and push this
   directory to it:
   ```
   cd c:/Users/David/chessmates-pairing
   git init
   git add .
   git commit -m "Initial scaffold"
   git branch -M main
   git remote add origin git@github.com:<your-user>/chessmates-pairing.git
   git push -u origin main
   ```

2. **In Render → New → Web Service**, point at the repo. Render auto-
   detects the Dockerfile.

3. **Settings → Environment:**
   - `PAIRING_API_KEY` — generate with
     `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
     Save the same value to add to Netlify in step 5.
   - `JAVAFO_JAR` — leave default (`./vendor/javafo.jar`) unless you put
     the jar somewhere else.

4. **Health check path:** `/health`.  **Instance type:** Starter ($7/mo
   always-on) is fine. Free tier works but cold-starts the JVM on every
   wake; tournaments will see ~10s delay on the first pair of the day.

5. **Plug it into Chessmates** (separate PR, next session):
   - Add Netlify env vars `PAIRING_SERVICE_URL` (e.g.
     `https://chessmates-pairing.onrender.com`) and `PAIRING_API_KEY`.
   - Add a Netlify Function `pair-via-javafo.js` that proxies POSTs to
     the service (so the secret never reaches the browser).
   - Add a `_pairViaJavaFo()` function in `js/events.js` behind a
     feature flag.

---

## Architecture notes

- **One subprocess per request.** Spawning Java on each call adds ~200 ms
  of JVM startup. For a tournament with 8 rounds that's <2 s of overhead
  total — fine for our use case. If we ever need to bring this down, the
  next step is a persistent Java daemon over stdin/stdout instead of
  short-lived processes.
- **Temp dir per request.** `lib/javafo.js` mkdtemps under `os.tmpdir()`
  so concurrent requests can't stomp each other's input/output files.
- **No persistent state.** The service is stateless and horizontally
  scalable. State lives in Chessmates' Supabase.
- **Time budget.** `JAVAFO_TIMEOUT_MS` env var (default 30 s) bounds each
  call. JaVaFo on a healthy 100-player tournament returns in <1 s; the
  cap exists to catch pathological TRFs that send the engine into a slow
  search.
