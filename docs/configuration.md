# Configuration

Two places hold the kit's settings:

- [`server/config/seasons.json`](../server/config/seasons.json): seasons, rewards and daily amounts. It is compiled into the module, so **rebuild and restart after every change**:
  ```bash
  docker compose run --rm build && docker compose restart nakama
  ```
- [`.env`](../.env.example): keys, passwords, ports and dev mode for this repo's Docker setup. On a Nakama server you run yourself, set the equivalents in your own Nakama config instead: `socket.server_key`, `runtime.http_key`, the console login, and dev mode as `runtime.env` `DEV_MODE=true` (see [`docker-compose.yml`](../docker-compose.yml)).

The module checks `seasons.json` at startup. If a value is out of range, Nakama stops and the log says which one, for example `invalid config/seasons.json: rewards.tiers[1].gold must not exceed the previous tier's`.

## seasons.json

### season

| Key | Default | Rules | Meaning |
| --- | --- | --- | --- |
| `leaderboard_id` | `gold_season_v1` | `a-z`, `0-9`, `_`; up to 64 | The season's leaderboard. |
| `reset_cron` | `0 0 * * 1` | 5-field cron, UTC | When each season ends and the next begins. Default: Monday 00:00 UTC. |
| `test_leaderboard_id` | `gold_season_test_v1` | as above; must differ from `leaderboard_id` | Used instead when `DEV_MODE=true`. |
| `test_reset_cron` | `* * * * *` | 5-field cron | The dev season's schedule: every minute. |

Common schedules: daily `0 0 * * *`, weekly on Monday `0 0 * * 1`, monthly `0 0 1 * *`, every Friday 18:00 UTC `0 18 * * 5`.

**Changing a schedule needs a new id.** Nakama never changes a leaderboard after creating it, so if you edit `reset_cron` and keep the id, the module refuses to start (`leaderboard gold_season_v1 already exists with different settings`). Change the id too, for example to `gold_season_v2`. The new leaderboard starts empty; the old one stays in the database with its scores, and rewards already given from it can still be claimed.

Make the switch just after a reset, and first confirm the old leaderboard's last season was settled (the log shows `season gold_season_v1:<end time> settled`). `season_settle` only accepts the ids in the current config, so after the switch the old leaderboard's unsettled seasons, and the scores of a season still in progress, can't be rewarded.

### submit

| Key | Default | Rules | Meaning |
| --- | --- | --- | --- |
| `min_gold` | 1 | 1 to 1,000,000 | Smallest amount one `season_submit` accepts. |
| `max_gold` | 50 | 1 to 1,000,000; at least `min_gold` | Largest amount one `season_submit` accepts. Set it to the most a player can honestly earn in one round. |
| `min_interval_ms` | 1000 | 0 to 60,000 | Minimum time between one player's accepted submits. Set it near your shortest possible round. 0 turns the limit off completely: submits are never refused for timing, and no rate-limit record is kept. |

Together these cap how fast one player's score can grow: at most `max_gold` per `min_interval_ms`.

### info

| Key | Default | Rules | Meaning |
| --- | --- | --- | --- |
| `top_count` | 20 | 1 to 100 | How many players `season_info` returns in `top`. |

### rewards

| Key | Default | Rules | Meaning |
| --- | --- | --- | --- |
| `currency` | `gold` | `a-z`, `0-9`, `_`; up to 32 | Wallet currency season rewards pay. |
| `tiers` | see below | 1 to 20 tiers | Rewards by final rank. |
| `participation_gold` | 25 | 0 to 1,000,000 | Paid to anyone who scored but ranked below the last tier. 0 turns it off. |
| `notification_code` | 100 | 1 to 10,000 | `code` of the "Season ended" notification, so your client can tell it apart from your own. |

Each tier is `{"max_rank": n, "gold": n}`. The first tier must have `max_rank` 1; each next tier needs a larger `max_rank` and the same or less gold. A player gets the first tier whose `max_rank` covers their rank. The default:

```json
"tiers": [
  {"max_rank": 1, "gold": 500},
  {"max_rank": 3, "gold": 300},
  {"max_rank": 10, "gold": 150},
  {"max_rank": 50, "gold": 75}
]
```

means 1st: 500, 2nd–3rd: 300, 4th–10th: 150, 11th–50th: 75, everyone else who scored: `participation_gold`. Equal scores share a rank, so tied players always get the same reward.

Reward amounts are stored with each reward when a season is settled. Changing them later doesn't alter rewards already given.

### daily

| Key | Default | Rules | Meaning |
| --- | --- | --- | --- |
| `currency` | `gold` | as `rewards.currency` | Wallet currency daily rewards pay. It can differ from the season currency. |
| `rewards` | `[10, 15, 20, 25, 30, 40, 100]` | 1 to 30 integers, each 1 to 1,000,000 | Gold for streak day 1, 2, 3 and so on. The list's length is the streak length; after the last day the streak starts again at day 1. |

Changing `rewards` takes effect for everyone on their next claim. If you shorten the list, players whose streak has reached the new length start again at day 1 on their next claim.

## .env

Copy `.env.example` to `.env`. The defaults are public, so **change every key and password before real players connect.** For the three signing keys, use long random values, each different, for example from `openssl rand -hex 32` (Git Bash on Windows includes openssl). Use only hex or letters and digits, since Compose treats `$` and ` #` in `.env` values specially. Changing a signing key logs every player and console user out once: their next request fails with code 16. With device login, as in the [Godot guide](godot-guide.md#2-log-in), the game logs the player back in and the next request works.

| Variable | Default | Meaning |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | `localdb` | Database password. Letters, digits and `. _ ~ -` only. Applied only when the database volume is first created. |
| `NAKAMA_SERVER_KEY` | `defaultkey` | The key clients use to authenticate. Put the same value in your game client. |
| `NAKAMA_HTTP_KEY` | `defaulthttpkey` | The key for server-to-server calls such as `season_settle`. Never ship it in a client. |
| `NAKAMA_CONSOLE_USERNAME` | `admin` | Nakama console login. |
| `NAKAMA_CONSOLE_PASSWORD` | `password` | Nakama console password. |
| `NAKAMA_SESSION_KEY` | `defaultencryptionkey` | Signs player session tokens. Anyone who knows it can log in as any player. |
| `NAKAMA_REFRESH_KEY` | `defaultrefreshencryptionkey` | Signs refresh tokens. Must differ from `NAKAMA_SESSION_KEY`; the Docker setup won't start Nakama otherwise. |
| `NAKAMA_CONSOLE_SIGNING_KEY` | `defaultsigningkey` | Signs Nakama console logins. |
| `NAKAMA_API_PORT` | 7350 | Host port for the client API. |
| `NAKAMA_CONSOLE_PORT` | 7351 | Host port for the console. |
| `DEV_MODE` | `false` | `true` uses the per-minute test season and enables `dev_set_day_offset`. **Never in production**: any player could shift their own daily-reward date. |
| `COMPOSE_PROJECT_NAME` | (unset: `gold-season-kit`) | Set it for a second copy of the kit on one machine, before that copy's first `docker compose up`. Otherwise the copies share one database, and starting one replaces the other's containers. |

Both ports listen on `127.0.0.1` only. To serve players over the internet, put a TLS reverse proxy in front of port 7350 and keep the console (7351) private; see [Integration: going live](integration.md#going-live).

Other Nakama settings (log level, session lifetime) are in [`server/local.yml`](../server/local.yml). A session lasts 2 hours and can be refreshed for 7 days (`session.token_expiry_sec` and `session.refresh_token_expiry_sec`); the Godot client and addon refresh it automatically. Keep the refresh lifetime longer than the session, or sessions can't be refreshed and players must log in again when they expire. The release check enforces this.
