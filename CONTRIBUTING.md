# Contributing to gold-season-kit

Bug reports and pull requests are welcome. Ideas, feature requests and questions go in [Discussions](https://github.com/rcasazza/gold-season-kit/discussions), not the issue tracker.

Please run the tests below before sending a change, and add tests for what you change: the server keeps 100% line coverage.

## Tests

```bash
cd server
npm ci
npm test             # build, bundle check, unit tests with coverage
npm run type-check
cd ..
node --test tools/test/*.test.js       # tests for the Node and shell tools
node tools/check_release.js  # versions, pins, links and docs agree
node --test tools/e2e.js     # end-to-end tests against the running stack
GODOT=/path/to/godot NAKAMA_PORT=7350 sh tools/test_guide.sh   # runs every example in docs/godot-guide.md (dev mode, 1-2 min)
```

The e2e runner asks the server whether dev mode is on. The season tests need the stack started with `DEV_MODE=true` and are skipped otherwise; they wait for fresh one-minute periods, so a full run takes a few minutes. The missed-reset test (T10) stops and starts the Nakama container; it runs only with `E2E_DOCKER=1`. If you changed `NAKAMA_API_PORT`, run the e2e tests with `NAKAMA_URL=http://127.0.0.1:<port>`.

CI runs the server, tool and e2e tests on Linux. The Godot tests need a Godot binary and run locally.

## Working on the Godot addon

`godot/addons/season_kit` holds `SeasonKitClient` and `SeasonKitPanel` ([its README](godot/addons/season_kit/README.md)).

`godot/` is a small Godot project for developing the addon. Fetch its dependencies once:

```bash
sh tools/fetch_godot_deps.sh
```

Run the addon's unit tests (no server needed), and the demo's:

```bash
GODOT=/Applications/Godot.app/Contents/MacOS/Godot sh tools/test_godot.sh
GODOT=/Applications/Godot.app/Contents/MacOS/Godot sh tools/test_demo.sh
```

Check every client method against a running stack in dev mode. It takes 1 to 2 minutes, because it waits for a season reset:

```bash
NAKAMA_PORT=7350 /Applications/Godot.app/Contents/MacOS/Godot --headless --path godot
```

Build the addon zip for a release with `sh tools/package_addon.sh` (writes `dist/season_kit-v<version>.zip`).

## Working on the demo

The demo keeps its own copy of the addon. Edit only `godot/addons/season_kit`, then run `sh tools/sync_addon.sh` (`--check` fails if the copies differ).

- `GODOT=/path/to/godot NAKAMA_PORT=7350 sh tools/smoke_demo.sh` runs a headless check of the whole flow.
- `node tools/record_demo.js` re-records the GIF. It refuses servers that aren't in dev mode.

## Layout

| Path | Contents |
| --- | --- |
| `server/src/` | TypeScript module source |
| `server/config/seasons.json` | Season, reward and daily settings |
| `server/test/` | Jest unit tests, plus tests that load the built bundle in a sandbox |
| `godot/addons/season_kit/` | The Godot addon |
| `demo/gold_rush_lite/` | The demo game |
| `tools/` | Dependency fetch, e2e tests, seed, smoke, recording, packaging and release-check scripts |
| `docs/design/` | Design notes for each step of the build |
