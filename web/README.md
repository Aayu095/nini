# web/ — Nini v2: the sweater IS the world

React + Vite + TypeScript + GSAP/Lenis frontend for Nini. Deployed: the Sprite serves the production build same-origin.
The backend (`../server.mjs`) serves the production build from `../dist`
same-origin at `/`, keeping `/health`, `/ready` and every `/api` route intact.
Signed recipient postcards live at `/card/:id?t=…` (SPA route, token checked
by the backend API).

## Run

```bash
cd web
npm install
npm run dev        # http://127.0.0.1:5173 — /api proxied to the live Sprite
npm run build      # type-checks, then builds into ../dist (git-ignored)
npm run preview    # preview the production build (API still proxied)
```

Then serve the whole product from the repo root:

```bash
cd ..
node server.mjs    # http://localhost:8080 — world at /, API at /api/*
```

## API wiring

- Default: same-origin relative `/api/...` paths (production on the Sprite).
- Local dev: Vite proxies `/api`, `/health`, `/ready` to the live Sprite
  (`https://37-midnights-cakzr.sprites.app`) because it sends no CORS headers.
  Override with `API_PROXY_TARGET=https://… npm run dev`.
- `VITE_API_BASE=https://…` at build time makes the client call that origin
  directly instead (needs CORS on that origin).
- Live: bootstrap (per-session demo state, stops, demo people, connector status), demo actions
  (poke/pour/marshmallow/eggnog/early/crank/sleep/reset), 37-midnight
  timeline, signed card fetch.
- Labelled simulation: the crank clock (judge fast-forward). Real deliveries
  wait for real midnights.
- Owner-auth pending (never faked): adding real people, sending voice notes
  through Deepgram, archive save/restore. Counter drafts and voice recordings
  stay in the browser until the owner acts with their key.
- If the API is unreachable the UI says so and switches to a clearly labelled
  local rehearsal of the same state-machine rules.

Design notes and honest shortfalls: see `NOTES.md`.
