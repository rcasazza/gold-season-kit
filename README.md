# gold-season-kit

Free, open-source seasons and daily streaks for [Nakama](https://heroiclabs.com/nakama/) and Godot 4.

> Work in progress: milestone 1 (scaffold). The server module loads and answers a `hello` RPC. Seasons, rewards, the Godot addon and the demo come in later milestones.

## Requirements

- Docker with Compose v2
- Node 22 or later (only for running tests and the e2e runner on the host)

## Run the server

```bash
cp .env.example .env    # optional: change keys, ports or DEV_MODE
docker compose up
```

This builds the TypeScript module inside a container, then starts Postgres 16.8 and Nakama 3.43.0 with the module loaded. The API listens on `127.0.0.1:7350` and the console on `http://127.0.0.1:7351` (ports configurable in `.env`).

After changing server code:

```bash
docker compose run --rm build && docker compose restart nakama
```

The default keys in `.env.example` are public. See `.env.example` for the characters allowed in the Postgres password and how to change it after the first run. Change every one of them before exposing the server beyond your machine.

## Tests

```bash
cd server
npm install
npm test             # build, bundle check, unit tests with coverage
npm run type-check
cd ..
node --test tools/e2e.js    # end-to-end tests against the running stack
```

If you changed `NAKAMA_API_PORT`, run the e2e tests with `NAKAMA_URL=http://127.0.0.1:<port>`.

## Layout

| Path | Contents |
| --- | --- |
| `server/src/` | TypeScript module source |
| `server/scripts/check-bundle.js` | Fails the build unless the bundle is ES5 and registers RPCs the way Nakama requires |
| `server/test/` | Jest unit tests, plus tests that load the built bundle in a sandbox |
| `tools/e2e.js` | End-to-end tests over Nakama's REST API |
| `docs/design/` | Per-milestone design notes |
