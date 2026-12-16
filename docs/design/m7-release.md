# Milestone 7: docs and release (design)

Goal from the project brief: README with the 15-minute path and the known limits, addon README, LICENSE, and a tagged GitHub release. Done when T12 passes: someone follows the README on a clean checkout with empty Docker volumes and has a working demo in 15 minutes or less.

Decisions from the maintainer (Dec 16, 2026):
- License: Apache-2.0.
- Publish to the public GitHub repo `rcasazza/gold-season-kit`. Nothing is created or pushed until the maintainer confirms the final contents.
- Test on Godot 4.8 before release (4.8-stable, official build, SHA-512 checked, kept in a scratch folder).

## 1. Files

| File | Change |
| --- | --- |
| `LICENSE` | Apache License 2.0, verbatim, copied from a known-good copy and compared byte for byte with a second one |
| `NOTICE` | One line: "gold-season-kit, Copyright 2026 the gold-season-kit contributors". Optional for Apache-2.0 but makes attribution clear |
| `CHANGELOG.md` | `## 0.1.0 - 2026-12-16` with what ships, what was tested, and the known limits link |
| `README.md` | Restructured (section 2) |
| `godot/addons/season_kit/README.md` | Tested versions updated after the 4.8 run; link back to the repo; license line. Then `tools/sync_addon.sh` |
| `.github/workflows/ci.yml` | Server unit tests, type check, bundle check, Node tool tests and the release check on push and PR. Godot tests are not in CI (they need a Godot binary; stated in the README) |
| `tools/check_release.js` and `tools/test/check_release.test.js` | Release consistency check (section 3) |
| `docs/design/m7-release.md` | This note, then results |

Version stays 0.1.0 everywhere (package.json, `version.ts`, both `plugin.cfg` copies, CHANGELOG, tag `v0.1.0`).

## 2. README structure

1. Title, one-sentence pitch, the GIF, then three bullets on why: seasons that pay out exactly once (also after downtime), daily streaks with no double claims, a drop-in Godot panel. One line that it is free, Apache-2.0, and not affiliated with Heroic Labs.
2. **Quick start (about 15 minutes)**, numbered so T12 can follow it literally:
   1. Requirements: Docker with Compose v2, git, Godot 4.7 or 4.8 (standard build, not .NET). Node 22+ only for tests and the seed script. On Windows run the shell scripts in Git Bash.
   2. `git clone https://github.com/rcasazza/gold-season-kit.git && cd gold-season-kit`
   3. `cp .env.example .env` and set `DEV_MODE=true` (1-minute seasons so a reward arrives quickly). Note to change the two ports if 7350/7351 are taken.
   4. `docker compose up -d`, then `docker compose ps` until nakama is healthy (first run downloads images and builds the module: a few minutes).
   5. `tools/fetch_godot_deps.sh demo/gold_rush_lite`
   6. `godot --path demo/gold_rush_lite` (add `-- --port=<port>` if changed), or import the project in the Godot editor and press F5.
   7. What to expect: log in, play, rank after the round, a season reward within a minute, claim it, claim the daily reward.
   8. Optional: `node tools/seed_players.js` for a populated board.
   9. Stop with `docker compose down` (add `-v` to delete the data).
3. **Use it in your game**: server (copy `server/` or build the bundle; edit `server/config/seasons.json`; production checklist: change keys, `DEV_MODE=false`), client (addon README link).
4. Seasons, season end and rewards, daily rewards, dev mode: existing text, kept, lightly trimmed.
5. **Known limits**: one consolidated list. Must cover the four the handoff names: missed resets and `season_settle`, single node, weekly reset at 00:00 UTC Monday, immutable leaderboard ids. Plus the existing ones (last-instant score, older missed seasons, reset during startup, live vs reward rank, lost notifications, dev-mode daily state) and client-reported scores (capped at 50 per submit and once per second; a modified client can still submit the cap).
6. **Pinned versions** table: Nakama 3.43.0, Postgres 16.8-alpine, nakama-common v1.50.0, Node image 26-alpine, Nakama Godot client v3.4.0 (commit), GUT 9.7.1 (tests only), Godot tested versions.
7. Godot addon development and tests, demo tools, Tests, Layout: existing text.
8. License: Apache-2.0; fetched third-party addons keep their own licenses (Nakama Godot client Apache-2.0, GUT MIT) and are not committed.

## 3. Release check (`tools/check_release.js`)

A Node script with no dependencies, run in CI and before tagging. Each check is a pure function over file contents so tests can feed fixtures. Exit 0 when all pass; otherwise print every failure and exit 1.

| Check | Fails when |
| --- | --- |
| versions | package.json, `version.ts`, both `plugin.cfg` files and the newest CHANGELOG heading don't all have the same version |
| pins | README's pinned versions don't match `docker-compose.yml` (nakama and postgres images), `server/package.json` (nakama-common tag) and `tools/fetch_godot_deps.sh` (client and GUT tags) |
| links | a relative link or image in a tracked `.md` file points to a file that doesn't exist (anchors and http links ignored; anchors in the same file checked against its headings) |
| limits | README's Known limits section lacks one of: `season_settle`, single node, `UTC`, leaderboard id |
| license | `LICENSE` isn't the Apache 2.0 text (title line and its "END OF TERMS AND CONDITIONS" marker) |
| wip | README still says "Work in progress" or names a milestone |
| addon copy | the demo's addon copy differs from `godot/addons/season_kit` (same comparison as `sync_addon.sh --check`, in Node so it runs on Windows) |

Tests: one passing fixture repo, then one failing fixture per check (wrong version in each file in turn, each pin mismatched, broken link, broken anchor, http link ignored, each missing limit term, wrong license, WIP text, drifted and extra addon file), plus a run against the real repo and the CLI's exit codes. Target 90% line coverage.

## 4. T12: clean-checkout run

Done on this Mac, by following the README's quick start literally, timed from `git clone` to a passing demo:

- Clone from the local repository into the scratch folder, so nothing from the working tree (fetched addons, `.godot`, `node_modules`, `.env`) is present.
- Use a separate Compose project (`COMPOSE_PROJECT_NAME=gsk-t12` in `.env`) so the volumes are new and empty, and ports 7550/7551 so neither port 7350 (used by another project on this machine) nor the dev stack on 7450 is touched. These are the README's own "change the ports" instructions.
- The visual demo step is replaced by `tools/smoke_demo.sh` (the same flow, headless). The maintainer runs the visual version by hand as part of T11/T12.
- Also on the clean stack: `npm ci && npm test` and `npm run type-check` in `server/`, `node --test tools/test`, `node tools/check_release.js`, and the full e2e suite (T1 to T10, with `E2E_DOCKER=1` so T10 stops and starts this project's Nakama only), which is the handoff's "T1 to T10 against a freshly created database".
- Caveat recorded in the results: Docker images are already cached on this Mac, so the timing doesn't include image downloads. Their compressed sizes are listed so the time on a slow connection can be estimated.
- Teardown: `docker compose -p gsk-t12 down -v`, which deletes only the volumes this run created.

## 5. Godot 4.8

Run on a copy of the repo (so 4.8 can't re-save project files in the real one): addon GUT, demo GUT, demo smoke and the addon integration check against the dev stack. If 4.8 re-saves any tracked file (for example `project.godot` or `.uid` files), compare the change and decide whether to commit the 4.8 version. Then update the tested-versions lines.

## 6. Publishing (after the maintainer confirms)

1. Scan what will be pushed: no `.env`, no personal paths, commit author is the GitHub no-reply address (checked: it is).
2. `gh repo create rcasazza/gold-season-kit --public --description ... --source . --remote origin`, push `main` and tag `v0.1.0`.
3. `gh release create v0.1.0 --notes-file` with the CHANGELOG entry and the GIF linked.
4. Check CI's first run passes on GitHub; fix if not.
5. Repo topics: nakama, godot, godot4, gdscript, leaderboard, game-backend.

## 7. Risks

- README drifting from reality: the quick start is exactly what T12 runs; pins and links are checked by the release check.
- Port 7350 conflicts for people already running Nakama: the quick start says how to change ports.
- Windows: shell scripts need Git Bash; not tested on Windows (stated).
- The `name: gold-season-kit` in compose means two clones share volumes unless `COMPOSE_PROJECT_NAME` is set; stated in the README.

## Changes after design review

An independent review returned 13 findings. Each one and what changed:

1. **The demo won't start before the first import** (high). Its `class_name` globals don't exist until Godot has imported the project. The quick start now opens the project in the editor (the editor imports it). The command-line route has its own import step. T12 runs the literal README commands, including a headless launch of the demo, before running the smoke test.
2. **CRLF line endings on Windows** (high). Added `.gitattributes` with `eol=lf` for `*.sh`, `*.gd`, `*.tscn`, `*.cfg`, `*.godot`, `*.yml`, `*.json`, `*.js` and `*.ts`. The README calls `sh tools/...`, so the exec bit doesn't matter. The release check fails if `.gitattributes` doesn't cover `*.sh`.
3. **Most people have no `godot` command**. The editor route (Import, then Run) is now the main path. The command line is the alternative, with the macOS path given.
4. **T12 doesn't test the published repo**. Added a CI job that, on ubuntu-latest, starts the stack with `DEV_MODE=true` and the default ports, waits for it to be healthy, runs the full e2e suite with `E2E_DOCKER=1`, then `down -v`. After publishing, the quick start is run once more from the public URL.
5. **No feedback when the build fails**. Added `start_period: 60s` to Nakama's healthcheck, and the quick start uses `docker compose up -d --wait`. T12 confirms that `--wait` copes with the one-shot build service. There's a troubleshooting line: `docker compose logs build nakama`.
6. **No addon download**. `tools/package_addon.sh` builds `dist/season_kit-v<version>.zip` (`addons/season_kit` plus LICENSE and NOTICE, without the Nakama client). It is attached to the release, and the addon README's Install step points to it. Tested.
7. **Release-check gaps**. The Node build image is pinned to `node:26.15.0-alpine` and checked. On a tag ref (`GITHUB_REF_TYPE=tag`), the tag must equal `v<version>`. "Tested on" lines are kept from drifting by the wording check (item 13). The `config/features` "4.7" lines are minimum versions, so they stay.
8. **Private context in public docs**. Design notes now say "the maintainer" and "the project brief". Commit history carries the author name "bob casazza" with a GitHub no-reply address; the maintainer confirms this at publish time.
9. **.gitignore**. Added `build/`, `coverage/`, `dist/` and `.DS_Store`. Before pushing, the full history is scanned for keys and tokens, not just HEAD.
10. **Attribution**. Added a line that Nakama is a trademark of Heroic Labs. NOTICE uses the usual two-line format. The zip doesn't include the Nakama client (tested).
11. **Changed keys or ports**. The production checklist says to pass a changed server key and ports to the demo and the seed script.
12. **CI Node versions**. Node 22 (the engines minimum) and 26. T12's fresh npm cache and the first CI run show whether the git dependency installs without SSH.
13. **Wording check**. It now also fails on "comes next", "TODO" and "not yet verified" in either README.

## Godot 4.8 result

Godot 4.8-stable (official macOS arm64 build, SHA-512 verified) was run on a copy of the repo:
- addon GUT: 69/69;
- demo GUT: 56/56;
- demo smoke: PASS;
- addon integration: 22/22 against the dev stack.

No tracked file was re-saved. The kit is now documented as tested on Godot 4.7.2 and 4.8.

## Results

**T12, clean checkout.** The working tree was snapshotted, cloned into a scratch folder, and the README quick start followed literally. The run used a new Compose project, `gsk-t12`, with empty volumes, on ports 7550/7551 as the README's port note describes.

| Step | Time from start |
| --- | --- |
| `docker compose up -d --wait`: module built, Postgres and Nakama healthy | 9 s |
| `sh tools/fetch_godot_deps.sh demo/gold_rush_lite` | 10 s |
| `godot --headless --path demo/gold_rush_lite --import`: 0 errors | 13 s |
| Literal run command (`--quit-after 300`): 0 errors or warnings | 16 s |
| `tools/smoke_demo.sh`, standing in for playing: login, round, submit, panel, daily claim | 37 s, PASS |
| `node tools/seed_players.js`: 30 players, 0 failures | 37 s |

Docker images were already cached on this machine. A first run also downloads them: about 242 MB compressed (Nakama 69 MB, Postgres 110 MB, Node 63 MB), roughly 2 minutes at 20 Mbit/s. That keeps the quick start well under 15 minutes, not counting installing Docker and Godot themselves.

**Other checks on the clean checkout:**
- The fresh npm cache installed the git dependency (`nakama-common`) without SSH.
- Server: 484/484 unit tests, 100% line coverage, type check clean, bundle check passed.
- Tools: 70/70 tests. Release check passed.
- `tools/package_addon.sh` produced `season_kit-v0.1.0.zip` (13 entries, no Nakama client).
- e2e on the fresh database with `E2E_DOCKER=1`: 34 pass, 0 fail. The 2 skipped tests are the ones that run only with `DEV_MODE=false`. T1 to T10 all ran, including T10, which stops and starts this project's Nakama.
- `docker compose up -d --wait` exits 0 with the one-shot build service, and exits again cleanly on a second run.
- Teardown removed only the `gsk-t12` containers and volumes. The dev stack and the other Nakama on port 7350 were not touched.

**After the snapshot**, the code review changed `tools/check_release.js`, its tests and one README line (section below). Those changes are covered by the local runs: 71/71 tool tests and the release check.

**Godot 4.8.** See the section above: everything passed.

**Not covered:** Windows, and a first-time image download. Running the quick start from the public URL happens after publishing.

## Code review

**While writing**, four problems were found and fixed:
- Heading anchors dropped underscores. GitHub keeps them: `season_settle` gives `#season_settle`.
- A malformed `%` escape in a link crashed the check. It is now reported as a problem.
- `.gitattributes`: a later `*.sh eol=crlf` line didn't override an earlier `* eol=lf`, unlike in git. Now the last matching rule wins.
- The editor's Main Run Args need `-- --port=<port>`, because user arguments go after `--`.

**/code-review (high)** found six more, all fixed with tests:

1. **Important.** `node --test tools/test` fails on Node 22, which reads a directory as a module path. It was confirmed with Node 22.23.2. CI and the README now pass `tools/test/*.test.js`. The tool tests (75/75), the server tests (484/484) and the type check now pass on both Node 22 and 26.
2. **Important.** The link check asked the filesystem, so a link to an ignored file (`dist/`, the fetched addons) passed locally but would 404 on GitHub. Links now resolve only against the repository's file list and the folders in it.
3. **Nit.** `section()` treated `# ...` lines inside code blocks as headings. It now skips fenced blocks.
4. **Nit.** `.DS_Store` counted as addon-copy drift. It is now ignored, as the zip already does.
5. **Nit.** The pins check was a substring match (3.43.0 matched 3.43.01). It now needs a version boundary on both sides.
6. **Nit.** The README's smoke-test command didn't mention `GODOT`. It does now.

**Final numbers:**
- Tool tests: 75/75. `check_release.js` line coverage: 100%.
- Server: 484/484.
- Release check passes. The addon copy is in sync.
