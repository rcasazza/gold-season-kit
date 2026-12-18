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
| `submit_score(amount)` | `season_submit` (the same call, for games whose score isn't gold) | `score_submitted(data)` |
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
- The Nakama client's `rpc_async` never refreshes a session, so the kit does: before a request, if the session expires within a minute, it refreshes it and fires `session_refreshed(session)` with the new one. Keep that session for your own Nakama calls.
- On a 401 it refreshes once and retries. If that fails, the request returns code 16 and `session_expired` fires: log in again.

**Web exports:** tested in a Godot 4.7.2 web export (single-threaded) in Chromium. Nakama allows calls from any origin; a proxy in front of it must pass `OPTIONS` requests and the `Authorization` header through. See [Web exports](https://github.com/rcasazza/gold-season-kit/blob/main/docs/godot-guide.md#web-exports) in the guide.

**Server time:**
- `server_now()` is the server's clock, so countdowns stay right on devices with a wrong clock.
- `seconds_until(unix_time)` counts down to a time using that clock.
- `SeasonKitClient.format_countdown(seconds)` formats a countdown.

**Notes:**
- `submit_gold` is never retried automatically, because a retry could count the gold twice. If the network fails, the result has `"uncertain": true`: refresh and check the score.
- To do that, the kit switches off `auto_retry` on the Nakama client you passed in while a submit starts, and back on at the end of that frame. Another request started in that same frame also goes without retries.
- Arguments are untyped on purpose: a wrong type returns code 3 instead of stopping the script, and `5.7` is refused rather than rounded to 5.
- Claims are retried. If a retried claim was already paid, it returns code 6, and the panel then refreshes quietly.

## SeasonKitPanel

What it does:
- Shows the season's name and a countdown to the reset. Set `title` (for example `"Weekly Gold"`) to show that instead of the leaderboard id.
- Shows the top 20 (set `top_count_shown` to change it) and the player's rank.
- Lists pending rewards with Claim buttons (the list scrolls), and has a daily reward button.
- Refreshes when shown, after every claim or submit, and just after the season resets.
- Disables a Claim button while its request runs.
- Keeps working when the server is down: errors appear in the status line, and Refresh retries.

Restyling: set `theme` on the panel or a parent. It uses only built-in Controls.

Translating: every string the player sees goes through `tr()`, so your project's translations apply. Strings with numbers are translated as format strings, such as `"Rank %s in %s (%s): %s %s"` and `"Ends in %s"`; keep the same number of `%s` (a translation that doesn't is ignored, with a warning). Error messages are translated as they arrive, such as `"Can't reach the server"`, and so is `title`.

Small screens: the panel fits a 320 × 568 portrait screen in the default theme. Long player names are cut short with an ellipsis, and the top list and rewards scroll.

Freeing the panel while a request is running is safe.

## License

Apache License 2.0, like the rest of [gold-season-kit](https://github.com/rcasazza/gold-season-kit). Nakama is a trademark of Heroic Labs; this addon is not affiliated with Heroic Labs.
