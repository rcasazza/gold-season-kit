# Season Kit addon for Godot 4

A GDScript client for the [gold-season-kit](https://github.com/rcasazza/gold-season-kit) Nakama module (weekly seasons, rank rewards, daily streaks), plus a drop-in season panel. The server module must be running on your Nakama server.

Tested with **Godot 4.7.2 and 4.8** and the **Nakama Godot client v3.4.0**. GDScript only.

## Install

1. Install the Nakama Godot client **v3.4.0 from its GitHub release** (https://github.com/heroiclabs/nakama-godot/releases/tag/v3.4.0), not the older Asset Library version. Copy `addons/com.heroiclabs.nakama` into your project and add the `Nakama` autoload as its README describes.
2. Download `season_kit-v<version>.zip` from the [releases page](https://github.com/rcasazza/gold-season-kit/releases) and unzip it into your project folder, so the addon lands in `addons/season_kit`. You can also copy that folder from the repository.
3. Optional: enable "Season Kit" under Project Settings > Plugins. The classes work without it.

## Use

For a step-by-step walkthrough with GDScript for login, sessions, player names, your own season UI, daily rewards, notifications and errors, see the [Godot guide](https://github.com/rcasazza/gold-season-kit/blob/main/docs/godot-guide.md).

A minimal scene script that logs in, submits a score and shows the season panel:

```gdscript
extends Control

const DEVICE_ID_FILE := "user://device_id"


func _ready() -> void:
	var client = Nakama.create_client("defaultkey", "127.0.0.1", 7350, "http")
	var session: NakamaSession = await client.authenticate_device_async(_device_id(), null, true)
	if session.is_exception():
		push_error("login failed: %s" % session.get_exception().message)
		return
	var kit := SeasonKitClient.new(client, session)

	await kit.submit_gold(12) # at the end of a round
	var panel: SeasonKitPanel = preload("res://addons/season_kit/season_panel.tscn").instantiate()
	add_child(panel)
	panel.setup(kit) # shows standings, rewards and the daily button


## A random id kept in user://, so each install is one player. (OS.get_unique_id()
## doesn't work on Web.)
func _device_id() -> String:
	if FileAccess.file_exists(DEVICE_ID_FILE):
		return FileAccess.get_file_as_string(DEVICE_ID_FILE).strip_edges()
	var id := "dev-" + Crypto.new().generate_random_bytes(16).hex_encode()
	FileAccess.open(DEVICE_ID_FILE, FileAccess.WRITE).store_string(id)
	return id
```

For a real game, use the guide's `Backend` autoload instead. It shares one login across scenes, logs in again when a session expires, and lets players choose a name.

## SeasonKitClient

| Method (await it) | Server RPC | Success signal |
| --- | --- | --- |
| `get_season()` | `season_info` | `season_updated(data)` |
| `submit_gold(amount)` | `season_submit` | `score_submitted(data)` |
| `claim_reward(reward_id)` | `season_claim` | `reward_claimed(data)` |
| `get_daily()` | `daily_status` | `daily_updated(data)` |
| `claim_daily()` | `daily_claim` | `daily_claimed(data)` |

**Return values:** every method returns a Dictionary and never throws. On failure it is `{"error": message, "code": int, "http_status": int}`, and `request_failed(message)` and `request_error(rpc_id, arg, error)` fire.

| Code | Meaning |
| --- | --- |
| 3 | invalid input |
| 5 | not found |
| 6 | already claimed |
| 8 | submitting too fast |
| 10 | the same request is already running |
| 13 | unexpected response |
| 14 | can't reach the server |
| 16 | session expired, log in again (`session_expired` also fires) |

**Data:** each success Dictionary is the RPC's JSON response; the [server API reference](https://github.com/rcasazza/gold-season-kit/blob/main/docs/api.md) lists every field. JSON numbers arrive as floats, so use `int()` to read them, after checking for `null`: `rank`, `me`, `starts_at`, `balance` and `streak_expires_at` can be `null`, and `int(null)` is an error.

**Sessions:**
- The client refreshes a session that is about to expire and fires `session_refreshed(session)` with the new one.
- On a 401 it refreshes once and retries. If that fails, the request returns code 16 and `session_expired` fires: log in again.

**Server time:**
- `server_now()` is the server's clock, so countdowns stay right on devices with a wrong clock.
- `seconds_until(unix_time)` counts down to a time using that clock.
- `SeasonKitClient.format_countdown(seconds)` formats a countdown.

**Notes:**
- `submit_gold` is never retried automatically, because a retry could count the gold twice. If the network fails, the result has `"uncertain": true`: refresh and check the score.
- Claims are retried. If a retried claim was already paid, it returns code 6, and the panel then refreshes quietly.

## SeasonKitPanel

What it does:
- Shows the season id and a countdown to the reset.
- Shows the top 20 (set `top_count_shown` to change it) and the player's rank.
- Lists pending rewards with Claim buttons, and has a daily reward button.
- Refreshes when shown, after every claim or submit, and just after the season resets.
- Disables a Claim button while its request runs.
- Keeps working when the server is down: errors appear in the status line, and Refresh retries.

Restyling: set `theme` on the panel or a parent. It uses only built-in Controls.

Freeing the panel while a request is running is safe.

## License

Apache License 2.0, like the rest of [gold-season-kit](https://github.com/rcasazza/gold-season-kit). Nakama is a trademark of Heroic Labs; this addon is not affiliated with Heroic Labs.
