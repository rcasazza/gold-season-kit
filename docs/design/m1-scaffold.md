# Milestone 1 design: scaffold

Goal: `docker compose up` starts Nakama 3.43.0 with the kit's module loaded, and a `hello` RPC answers over REST. This milestone also lays down the shared pieces later milestones reuse: payload parsing, error helpers, env flags, the test setup and the e2e runner.

## Local environment (checked 2026-12-16)

Docker 29.10.1 (arm64, Nakama 3.43.0 has an arm64 image), Node 26.14 (current LTS line is 26.x), Godot 4.7.2 installed locally (4.8 is current stable; milestone 5 pins whichever is used).

## Build

- **Source as ES modules, bundled by Rollup** (Heroic's documented Rollup setup, typescript-runtime page, "Bundling with Rollup"). Modules let Jest import functions directly; the `tsc --outFile` setup does not.
- **TypeScript pinned to 5.9.x.** TypeScript 6 deprecates `target: es5` and `outFile`; TypeScript 7 (current on npm) removes them. Nakama's runtime is goja, which the docs say needs ES5.
- Plugins: `@rollup/plugin-typescript` (target es5, module ESNext), `@rollup/plugin-json` (so `config/seasons.json` compiles into the bundle in later milestones). Babel is left out: the docs include it to downlevel npm dependencies, and the kit has none. A build check (below) enforces ES5 output instead, so adding a dependency later fails loudly rather than silently.
- `InitModule` is a top-level function declaration in `src/main.ts`, followed by the docs' line `!InitModule && InitModule.bind(null);` so Rollup does not tree-shake it.
- Typings: `nakama-runtime` from `github:heroiclabs/nakama-common#v1.50.0`, referenced through tsconfig `files`.
- Scripts: `build` (rollup), `type-check` (`tsc --noEmit`), `test` (jest with coverage), `check:bundle` (bundle check).

## Bundle check (`server/scripts/check-bundle.js`)

Parses `build/index.js` with acorn at `ecmaVersion: 5`. Fails if the file does not parse as ES5, or if there is no top-level `function InitModule` declaration. Run after every build in CI-style scripts and in the e2e flow.

## Compose

- `postgres:16.8-alpine` with a healthcheck (`pg_isready`), named volume, **no host port** (nothing outside compose needs it).
- `heroiclabs/nakama:3.43.0`, used as published (no custom image). Mounts `./server/build` read-only at `/nakama/data/modules/build` and `./server/local.yml` at `/nakama/data/local.yml`. `runtime.js_entrypoint: build/index.js` in local.yml.
- Entrypoint runs `nakama migrate up`, then `exec nakama --config ... --runtime.env DEV_MODE=${DEV_MODE:-false}`. Starts only after Postgres is healthy (`depends_on: condition: service_healthy`). Nakama healthcheck uses `/nakama/nakama healthcheck`.
- Ports 7350 (API) and 7351 (console) bound to **127.0.0.1 only**, because the default server key, http key and console password are public knowledge. The README will say to change them before exposing anything.
- If the module fails to load, Nakama exits at startup. That is the desired behavior: a broken build is visible immediately.

## Module layout

| File | Contents |
| --- | --- |
| `src/main.ts` | `InitModule`: reads env flags, registers RPCs, logs one line with the kit version and dev mode |
| `src/errors.ts` | Numeric code constants (3 invalid argument, 5 not found, 6 already exists, 7 permission denied, 9 failed precondition, 13 internal), checked against nakama-common v1.50.0, and `rpcError(code, message)` that returns a plain `{message, code}` object for `throw` |
| `src/payload.ts` | `parseObjectPayload(payload)`: empty or whitespace-only string → `{}`; valid JSON object → that object; anything else (invalid JSON, array, null, number, string) → throws invalid argument. Max payload length 4096 characters |
| `src/env.ts` | `isDevMode(env)`: true only for the exact string `"true"` (case-insensitive, trimmed). Anything else, including missing env, is false |
| `src/hello.ts` | `helloRpc` |

## `hello` RPC

- Input: optional `{name}`. If present, must be a string of 1 to 32 characters after trimming.
- Output: `{"message": "hello <name or 'player'>", "user_id": ctx.userId or null, "dev_mode": boolean, "kit_version": "0.1.0"}`.
- Errors: invalid argument for bad JSON, non-object payloads, wrong `name` type, empty or too-long name.
- Not exposed to unauthenticated callers beyond Nakama's own rules: a call with no session or http key is rejected by Nakama.

## Tests

**Unit (Jest + ts-jest, hand-written mocks of `ctx`, `logger`, `nk`, `initializer`).** Heroic's guide uses ts-auto-mock and ts-patch; forum threads report setup friction with them, and our functions need only a few mocked members, so plain objects are simpler. Coverage threshold 90% lines and branches across `src/`, enforced by Jest config.

| Area | Positive | Negative and edge |
| --- | --- | --- |
| `parseObjectPayload` | `""`, whitespace, `"{}"`, object with fields | invalid JSON, `"null"`, `"[]"`, `"5"`, `"\"x\""`, payload over 4096 chars, exactly 4096 chars accepted |
| `isDevMode` | `"true"`, `" TRUE "` | missing key, `""`, `"false"`, `"1"`, `"yes"`, undefined env |
| `rpcError` | returns plain object with code and message, not an `Error` | — |
| `helloRpc` | no payload, valid name, name with surrounding spaces trimmed, 1-char and 32-char names, dev mode true and false, missing userId | name 33 chars, empty name, whitespace-only name, name as number/null/object, invalid JSON |
| `InitModule` | registers `hello`; logs version and dev mode; does not register dev-only RPCs (none yet) | env missing entirely |

**Bundle check** runs on the real build output.

**E2E (`tools/e2e.js`, Node's built-in `node:test`, no dependencies).** Against the running stack on 127.0.0.1:7350 with the default server key:

| Case | Expected |
| --- | --- |
| Device auth with a fresh random id | 200 with a token |
| `hello` with a session token, no body | 200, `user_id` matches the session's user, `dev_mode` matches `DEV_MODE` |
| `hello` with `{name: "Ada"}` | 200, message `hello Ada` |
| `hello` with `{name: 5}` | 400, invalid argument (code 3) |
| `hello` with no auth | 401 |
| `hello` via `http_key` with `unwrap` | 200, `user_id` null |
| Unknown RPC id | 404 |

## Changes after design review (2026-12-16)

Reviewed against Nakama v3.43.0 source and nakama-common v1.50.0. Accepted findings:

1. **E2E bodies.** Without `unwrap`, Nakama itself rejects a body that is not a JSON-encoded string (400, code 3) before the module runs. E2E sends string-encoded bodies (and separately tests `unwrap`), double-parses `{"payload": "..."}` responses, and asserts the module's own error message, so a 400 cannot pass for the wrong reason.
2. **`main.ts` exports nothing.** Exports would emit `exports.X`, which goja lacks. `InitModule` is tested by loading `build/index.js` in `node:vm` with a mock initializer (Jest test that runs after the build). The bundle check also rejects `exports`, `module.exports` and `require`.
3. **RPC registration shape.** Nakama finds RPC functions by reading `InitModule`'s source: each `initializer.registerRpc('id', fn)` must be a direct statement in `InitModule`'s body, `fn` must be a top-level function, and `initializer` must be the 4th parameter. Registration inside `if`, loops or helpers fails at startup. Consequence for M4: `dev_set_day_offset` is always registered and rejects with permission denied (7) unless `DEV_MODE=true`. The bundle check enforces the shape (via acorn AST).
4. **Fresh clone.** A missing entrypoint file is fatal, and a host bind mount of `server/build` causes root-owned files on Linux. Compose gets a one-shot `build` service (`node:26-alpine`) that copies `server/` from a read-only mount, runs `npm ci` and `npm run build`, and writes the bundle to a named volume. Nakama mounts that volume and waits with `depends_on: condition: service_completed_successfully`. Rebuilding: `docker compose run --rm build && docker compose restart nakama`.
5. **Unknown RPC test sends auth** (Nakama checks auth first, so no-auth gives 401).
6. **More e2e negatives:** wrong `http_key` → 401; malformed Bearer token → 401; payload over 4096 chars → 400 with the module's message; invalid JSON via `unwrap` → 400; mixed-case RPC id (`HeLLo`) → 200 because Nakama lowercases ids.
7. **`requireUserId(ctx)` helper now.** `http_key` callers have no `ctx.userId` (absent, not `""`). Helper throws permission denied (7) for missing or empty user id. Unit tests cover both. `hello` itself stays callable by the server.
8. `tslib` is installed (needed by the TypeScript plugin).
9. Source never references `nkruntime.Codes` (ambient `const enum` breaks under ts-jest isolated modules); `errors.ts` owns the numbers.
10. **Credentials from env.** Postgres password, server key, http key and console user/password come from env vars with dev defaults (`.env.example` committed, `.env` git-ignored). No `restart:` policy, so a broken build stays visibly stopped.
11. **Unknown payload keys are rejected** (invalid argument) by a shared `allowKeys` check, so typos such as `{"gld": 5}` fail loudly. Every later RPC follows this.

## Out of scope for this milestone

Leaderboards, storage, seasons.json content, Godot files, the README's 15-minute path (only a stub README now).
