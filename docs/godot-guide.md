# Using the kit in a Godot game

A step-by-step guide to adding seasons, rank rewards and daily rewards to your own Godot 4 game with the `season_kit` addon. Every example is GDScript you can paste, and each one is run against a real server in this repository's tests.

You need:
- A running server with the kit's module. For local development, follow steps 1–3 of the [quick start](../README.md#quick-start-about-15-minutes), with `DEV_MODE=true` so seasons last one minute. For a server you already run, see [Integration](integration.md#1-add-the-server-module).
- Godot 4.7 or 4.8, the standard build (not .NET).

Contents:
- [1. Install the addons](#1-install-the-addons)
- [2. Log in](#2-log-in)
- [3. Set the player's name](#3-set-the-players-name)
- [4. Submit a score](#4-submit-a-score)
- [5. Show the season: the ready-made panel](#5-show-the-season-the-ready-made-panel)
- [6. Show the season: your own UI](#6-show-the-season-your-own-ui)
- [7. Daily rewards](#7-daily-rewards)
- [8. The player's balance](#8-the-players-balance)
- [9. "Season ended" messages](#9-season-ended-messages)
- [Handling errors](#handling-errors)
- [Before you ship](#before-you-ship)

## 1. Install the addons

1. Install the **Nakama Godot client v3.4.0 from its [GitHub release](https://github.com/heroiclabs/nakama-godot/releases/tag/v3.4.0)**. The older version in the Asset Library doesn't work with the kit. Download `nakama-3.4.0.zip` and unzip it outside your project. Then copy only its `addons/com.heroiclabs.nakama` folder into your project's `addons` folder (create `addons` if you don't have one), so the client is at `res://addons/com.heroiclabs.nakama`.
2. Add the Nakama autoload: Project Settings > Globals > Autoload, path `res://addons/com.heroiclabs.nakama/Nakama.gd`, name `Nakama`.
3. Download `season_kit-v<version>.zip` from the [releases page](https://github.com/rcasazza/gold-season-kit/releases) and unzip it into your project folder, so you get `addons/season_kit`. The zip adds nothing else to your project.
4. Optional: enable "Season Kit" under Project Settings > Plugins. The classes work without it.

You now have two global classes: `SeasonKitClient`, which calls the server, and `SeasonKitPanel`, a ready-made season screen.

## 2. Log in

Put the connection in an autoload, so every scene can reach it. Save this as `res://backend.gd` and add it under Project Settings > Globals > Autoload with the name `Backend`.

```gdscript
# res://backend.gd
extends Node
## Connects to Nakama and logs the player in with a random id stored on this device.
## Every scene calls the season kit through Backend.kit, which exists from the start and
## stays the same for the whole game.

signal logged_in

const HOST := "127.0.0.1"
const PORT := 7350 # the NAKAMA_API_PORT in your server's .env
const SCHEME := "http"
const SERVER_KEY := "defaultkey" # the NAKAMA_SERVER_KEY in your server's .env
const DEVICE_ID_FILE := "user://device_id"

var client
var session: NakamaSession
var kit: SeasonKitClient

var _login_running := false
signal _login_done(error: String)


func _ready() -> void:
	# 3 s timeout; log only errors. At its default level the Nakama client prints every
	# request, including the player's session token.
	client = Nakama.create_client(SERVER_KEY, HOST, PORT, SCHEME, 3, NakamaLogger.LOG_LEVEL.ERROR)
	kit = SeasonKitClient.new(client)
	kit.session_refreshed.connect(_on_session_refreshed)
	kit.session_expired.connect(login) # log in again; the next request works


## Logs in. Returns "" or an error message. Safe to call again at any time.
func login() -> String:
	if _login_running:
		return await _login_done
	_login_running = true
	var error := ""
	var fresh: NakamaSession = await client.authenticate_device_async(_device_id(), null, true)
	if fresh.is_exception():
		var ex := fresh.get_exception()
		error = "Can't reach the server" if ex.grpc_status_code < 0 else ex.message
	else:
		session = fresh
		kit.set_session(fresh)
	_login_running = false
	_login_done.emit(error)
	if error == "":
		logged_in.emit()
	return error


func _on_session_refreshed(fresh: NakamaSession) -> void:
	session = fresh


## Sets the name shown on leaderboards. Returns "" or an error message.
func set_player_name(new_name: String) -> String:
	new_name = new_name.strip_edges()
	if new_name == "":
		return "Enter a name"
	if new_name.to_utf8_buffer().size() > 128:
		return "That name is too long"
	if session == null:
		var error := await login()
		if error != "":
			return error
	var result: NakamaAsyncResult = await client.update_account_async(session, new_name)
	if result.is_exception():
		var ex := result.get_exception()
		if ex.grpc_status_code < 0:
			return "Can't reach the server"
		return "That name is taken" if "already in use" in ex.message else ex.message
	# Scores are saved under the name in the session, which still has the old one.
	return await login()


## A random id, created on first run and kept in user://, so each install is one player.
func _device_id() -> String:
	if FileAccess.file_exists(DEVICE_ID_FILE):
		var saved := FileAccess.get_file_as_string(DEVICE_ID_FILE).strip_edges()
		if saved.length() >= 10:
			return saved
	var crypto := Crypto.new()
	var id := "dev-" + crypto.generate_random_bytes(16).hex_encode()
	var f := FileAccess.open(DEVICE_ID_FILE, FileAccess.WRITE)
	f.store_string(id)
	f.close()
	return id
```

Call it once from your first scene. To make one:
1. Scene > New Scene, choose **User Interface** (a `Control` root), and rename the root `Title`.
2. Add a `Label` child and name it `Status`.
3. Attach this script to `Title`, and save the scene as `res://title.tscn`.
4. Make it the scene the game starts with: Project Settings > Application > Run > Main Scene, `res://title.tscn`.

```gdscript
# res://title.gd
extends Control

@onready var status: Label = $Status


func _ready() -> void:
	status.text = "Connecting..."
	var error := await Backend.login()
	status.text = error if error != "" else "Ready"
```

Notes:
- Logging in with the device is one quick request, so the game simply logs in at every launch; there's nothing to save between runs except the device id.
- Sessions expire. The kit refreshes the session before its own requests (the Nakama client doesn't do this for RPCs) and emits `session_refreshed`, which `Backend` saves. Nakama's other calls, such as `update_account_async`, refresh it themselves. If a refresh is no longer possible, a request fails with code 16, the kit emits `session_expired`, and `Backend` logs in again. The next request works.
- Deleting `user://device_id`, or a new install, makes a new player. To keep players across devices, link a real login (email, Steam, Apple, Google); the Nakama client has a call for each.
- `PORT` must match `NAKAMA_API_PORT` in the server's `.env` (7350 unless you changed it). If the title says "Can't reach the server", check the port first.
- For a server on another machine, use its address, `"https"` and your own server key. A web export served over https can't call an `http` server.
- `backend.gd` sets the Nakama client's log level to errors only. At its default level the client prints every request, including the player's session token, to the output and to log files.

## 3. Set the player's name

A new player gets a random name from Nakama, such as `VkDMWuwNIF`, and that's the name other players see on the leaderboard. `Backend.set_player_name()` above changes it. Ask for a name once, for example on the title screen. This scene is a name field with a status line under it: add a `LineEdit` named `Name` and a `Label` named `Status` as children of a `VBoxContainer`, and attach this script to the `VBoxContainer`:

```gdscript
# res://name_entry.gd
extends VBoxContainer
## A name field: the player types a name and presses Enter.

@onready var name_field: LineEdit = $Name
@onready var status: Label = $Status


func _ready() -> void:
	name_field.placeholder_text = "Your name"
	name_field.max_length = 20
	name_field.text_submitted.connect(_save)


func _save(new_name: String) -> void:
	name_field.editable = false
	status.text = "Saving..."
	var error := await Backend.set_player_name(new_name)
	status.text = error if error != "" else "Saved"
	name_field.editable = true
```

Notes:
- Names are unique on the server. A taken name returns "That name is taken", and the player keeps their old one.
- The server keeps the name, so it isn't asked for again on the next launch. `Backend.session.username` is the current name.
- `set_player_name()` logs in again after the change. Without that, the session still carries the old name, and new scores would be saved under it. The player's existing score this season shows the new name after their next submit.
- Results of seasons that already ended keep the name the player had then.
- A name can be up to 128 bytes, and spaces are allowed. The kit doesn't filter names, so if players can see each other's names, consider a word filter or a report button.

## 4. Submit a score

The kit keeps one number per player per season. The API calls it `gold`, but it can be any score your game awards: points, coins, wins. Submit it once when a round ends:

```gdscript
# res://round_end.gd
extends Node
## Call finish_round() when a round ends.

signal rank_changed(rank_text: String)


func finish_round(earned: int) -> void:
	var result := await Backend.kit.submit_gold(earned)
	if result.has("error"):
		if result.get("uncertain", false):
			# The network failed mid-request: the score may or may not have been saved.
			# Never submit again; read the season to find out.
			var info := await Backend.kit.get_season()
			if not info.has("error") and info.me != null and info.me.rank != null:
				rank_changed.emit("Rank #%d" % int(info.me.rank))
		else:
			push_warning("Score not saved: " + str(result.error))
		return
	var rank = result.rank # null for a moment after a server restart
	rank_changed.emit("Rank #%d" % int(rank) if rank != null else "Ranked")
```

- The server accepts 1 to 50 per submit and at most one submit per second per player. Change the limits in [`seasons.json`](configuration.md#submit). A larger amount is refused with code 3; split it or raise the limit.
- `submit_gold` is never retried automatically, because a retry after a lost response would count the score twice.
- Scores come from the client, so a modified client can cheat up to the limits. See [Trust and cheating](integration.md#trust-and-cheating).

## 5. Show the season: the ready-made panel

`SeasonKitPanel` shows the season, a countdown, the top players, the player's rank, Claim buttons for rewards, and the daily reward button. It refreshes itself and keeps working while the server is down.

```gdscript
# res://season_screen.gd
extends Control
## A scene that shows the kit's season panel and returns to the title when it closes.

const MENU := "res://title.tscn" # the scene to go back to: your own menu, if you have one


func _ready() -> void:
	var panel: SeasonKitPanel = preload("res://addons/season_kit/season_panel.tscn").instantiate()
	add_child(panel)
	panel.setup(Backend.kit)
	panel.closed.connect(func(): get_tree().change_scene_to_file(MENU))
```

To use it, make a scene with a `Control` root, attach this script, and save it as `res://season_screen.tscn`. Open it from a button or at the end of a round with `get_tree().change_scene_to_file("res://season_screen.tscn")`. When the player closes the panel, the game goes back to `MENU`; going back to the title logs in again, which is quick and harmless.

To restyle it, set a `theme` on the panel or a parent. Set `top_count_shown` to show fewer rows. The panel is also a working example of everything in the next section: see `addons/season_kit/season_panel.gd`.

## 6. Show the season: your own UI

For your own layout, ask for the season and draw it when the result arrives. This example uses the kit's signals rather than `await`: Godot disconnects a node's signals when the node is freed, so the player can leave the screen while a request is running without anything firing on a freed node.

All numbers arrive as floats, so wrap them in `int()`, after checking for `null` where a field can be `null`.

```gdscript
# res://my_season_view.gd
extends VBoxContainer
## A minimal season screen built from plain Controls.


func _ready() -> void:
	Backend.kit.season_updated.connect(_show_season)
	Backend.kit.reward_claimed.connect(_on_claimed)
	Backend.kit.request_error.connect(_on_error)
	refresh()


## Asks for the season; _show_season runs when it arrives.
func refresh() -> void:
	Backend.kit.get_season()


func _add_label(text: String) -> void:
	var label := Label.new()
	label.text = text
	add_child(label)


func _show_season(info: Dictionary) -> void:
	for child in get_children():
		child.queue_free()
	_add_label("Season ends in " + SeasonKitClient.format_countdown(Backend.kit.seconds_until(int(info.ends_at))))
	var me = info.me # null until the player scores this season
	if me != null and me.rank != null:
		_add_label("Your rank: #%d, %d points" % [int(me.rank), int(me.score)])
	else:
		_add_label("Play a round to get ranked")
	for row in info.top:
		_add_label("%d. %s  %d" % [int(row.rank), row.username, int(row.score)])
	for reward in info.pending_rewards:
		var button := Button.new()
		button.text = "Claim %d %s (rank #%d)" % [int(reward.gold), reward.currency, int(reward.rank)]
		button.set_meta("reward_id", reward.reward_id)
		button.pressed.connect(_claim.bind(button))
		add_child(button)


func _claim(button: Button) -> void:
	button.disabled = true
	Backend.kit.claim_reward(button.get_meta("reward_id"))


func _on_claimed(_result: Dictionary) -> void:
	refresh()


func _on_error(rpc_id: String, reward_id: String, error: Dictionary) -> void:
	if rpc_id == "season_info":
		for child in get_children():
			child.queue_free()
		_add_label(str(error.error))
	elif rpc_id == "season_claim":
		if int(error.code) == SeasonKitClient.CODE_ALREADY_EXISTS:
			refresh() # already paid by an earlier try
		else:
			for child in get_children():
				if child is Button and child.get_meta("reward_id", "") == reward_id:
					child.disabled = false # failed; let the player try again
```

- **Countdowns:** use `Backend.kit.seconds_until(ends_at)`, not the device clock. It uses the server's time from the last response, so it stays right when a player changes their clock. To make it tick, update the label every second from a `Timer`.
- **When the season ends:** rewards appear in `pending_rewards` a few seconds after `ends_at`. Call `refresh()` again shortly after the countdown reaches zero.
- **Ties:** the `top` list uses Nakama's live ranks, which break ties by who scored first. Rewards rank equal scores together, so a reward's rank can be better than the live rank the player saw.
- **Claims are safe to repeat.** If an earlier try was paid, the server answers code 6 (`CODE_ALREADY_EXISTS`); treat that as success.
- **Awaiting instead:** `var info := await Backend.kit.get_season()` also works and is simpler in code that outlives the request, such as an autoload. In a node that may be freed first, Godot reports an error when the function tries to resume.

## 7. Daily rewards

One reward per UTC day, with a streak that grows over 7 days and resets if the player misses a day. Ask for the status when the game opens, and show a button when the player can claim:

```gdscript
# res://daily_button.gd
extends Button
## A button that claims the daily reward when one is available.


func _ready() -> void:
	pressed.connect(_on_pressed)
	Backend.kit.daily_updated.connect(_show_status)
	Backend.kit.daily_claimed.connect(_on_claimed)
	Backend.kit.request_error.connect(_on_error)
	disabled = true
	Backend.kit.get_daily()


func _show_status(status: Dictionary) -> void:
	if status.can_claim:
		text = "Claim %d %s (day %d)" % [int(status.next_reward), status.currency, int(status.next_streak)]
		disabled = false
	else:
		text = "Next reward in " + SeasonKitClient.format_countdown(Backend.kit.seconds_until(int(status.next_claim_at)))
		disabled = true


func _on_pressed() -> void:
	disabled = true
	Backend.kit.claim_daily()


func _on_claimed(result: Dictionary) -> void:
	print("Got %d %s, streak %d" % [int(result.granted), result.currency, int(result.streak)])
	Backend.kit.get_daily()


func _on_error(rpc_id: String, _arg: String, _error: Dictionary) -> void:
	if rpc_id == "daily_status":
		text = "Daily reward unavailable"
	elif rpc_id == "daily_claim":
		Backend.kit.get_daily() # also covers code 6, already claimed today
```

`get_daily()` also returns `streak_expires_at` (or `null`), for a "claim within 5 hours to keep your streak" message, and `rewards`, the whole 7-day list. Change the amounts in [`seasons.json`](configuration.md#daily).

## 8. The player's balance

Rewards go into the player's Nakama wallet, in the currency set in `seasons.json` (`gold` by default). The claim results include the new `balance`. To read it at other times, ask Nakama for the account:

```gdscript
# res://wallet.gd
extends RefCounted
## Reads the player's gold from their Nakama wallet.


static func get_gold() -> int:
	var account = await Backend.client.get_account_async(Backend.session)
	if account.is_exception():
		return -1
	var wallet = JSON.parse_string(account.wallet)
	return int(wallet.get("gold", 0)) if wallet is Dictionary else 0
```

The kit doesn't include a shop. To let players spend gold, write a server RPC that checks the price and calls `nk.walletUpdate` with a negative amount.

## 9. "Season ended" messages

When a season ends, every rewarded player gets a persistent Nakama notification, delivered even if they were offline. Showing it is optional: the reward is in `pending_rewards` either way. To show "You placed #3" the next time the player opens the game:

```gdscript
# res://season_news.gd
extends RefCounted
## Reads unread "Season ended" notifications and deletes them once read.

const SEASON_ENDED := 100 # rewards.notification_code in seasons.json


## Returns one message per ended season (up to 100 per call).
static func fetch() -> Array[String]:
	var messages: Array[String] = []
	var list = await Backend.client.list_notifications_async(Backend.session, 100)
	if list.is_exception():
		return messages
	var ids := PackedStringArray()
	for n in list.notifications:
		if n.code != SEASON_ENDED:
			continue
		var c = JSON.parse_string(n.content)
		if c is Dictionary:
			messages.append("Season over: you placed #%d and won %d %s" % [int(c.rank), int(c.gold), c.currency])
		ids.append(n.id)
	if not ids.is_empty():
		await Backend.client.delete_notifications_async(Backend.session, ids)
	return messages
```

To get them the moment a season ends while the player is online, connect a Nakama socket and listen to its `received_notification` signal; see the Nakama Godot client's README.

## Handling errors

Every `SeasonKitClient` method returns a Dictionary and never throws. On failure it has `error` (a message you can show), `code` and `http_status`, and the kit also emits `request_failed(message)` and `request_error(rpc_id, arg, error)`. A simple approach is to show every failure in one place:

```gdscript
# res://error_toast.gd
extends Label
## Shows the last kit error for 3 seconds.

var _shown := 0


func _ready() -> void:
	visible = false
	Backend.kit.request_failed.connect(_show)


func _show(message: String) -> void:
	text = message
	visible = true
	_shown += 1
	var mine := _shown
	await get_tree().create_timer(3.0).timeout
	if mine == _shown: # a newer message keeps its own 3 seconds
		visible = false
```

| Code | Meaning | What to do |
| --- | --- | --- |
| 1 | Request cancelled | Ignore. |
| 3 | Invalid input, such as a score outside the limits | Fix the call. |
| 5 | Reward not found | Refresh the season. |
| 6 | Already claimed | Treat as success and refresh. |
| 7 | Not allowed, such as calling `season_settle` from a client | Fix the call. |
| 8 | Submitting too fast | Wait a second. |
| 10 | The same request is already running | Ignore; the first one will finish. |
| 13 | Unexpected server response | Check the server log. |
| 14 | Can't reach the server. After `submit_gold`, the result also has `"uncertain": true` | Show it and let the player retry. After a submit, check the score with `get_season()` instead. |
| 16 | Session expired | `session_expired` fires and `Backend` logs in again; retry. |

The [server API reference](api.md) lists every field and error, and the [addon README](../godot/addons/season_kit/README.md) has the full client reference.

## Web exports

The kit works in a web export. The demo's smoke run passed in Chromium as a Godot 4.7.2 web export: login, a round, the submit, the season panel and the daily claim.

- **Threads:** use the export's default single-threaded build (Thread Support off). The kit doesn't need threads, and the threaded build needs extra headers from your web host.
- **CORS:** Nakama answers the browser's preflight check itself, allowing any origin and the `Authorization` header, so a game on `game.example.com` can call a server on `api.example.com` with no extra setup.
- **Behind a proxy:** if nginx, Caddy or a load balancer sits in front of Nakama, it must pass `OPTIONS` requests and the `Authorization` header through unchanged. A proxy that answers `OPTIONS` itself, or drops the header, makes every request fail in the browser while desktop builds still work.
- **https:** a page served over `https` can only call an `https` server; browsers block `http` calls from it. Put Nakama behind https and set `SCHEME := "https"`.
- **Device id:** `user://device_id` is kept in the browser's storage for your site. Clearing site data, or a private window, makes a new player. `OS.get_unique_id()` doesn't work on the web, which is why the guide stores a random id.
- **Errors:** if the server can't be reached, `login()` returns "Can't reach the server", as on desktop.

## Before you ship

- Change every key and password in the server's `.env`, including the three signing keys, and put the new server key, host and `https` in `backend.gd`.
- Keep `DEV_MODE=false` on the server.
- Consider linking a real login, so players keep their progress on a new device.
- Read [Going live](integration.md#going-live) and the [known limits](../README.md#known-limits).
