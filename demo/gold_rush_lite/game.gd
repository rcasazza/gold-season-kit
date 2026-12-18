extends Node
## Demo-wide state: server settings, the Nakama client and session, the SeasonKitClient,
## and scene switching.

const LOGIN := "res://scenes/login.tscn"
const MENU := "res://scenes/menu.tscn"
const ROUND := "res://scenes/round.tscn"
const SEASON := "res://scenes/season.tscn"

const DEFAULTS := {
	"host": "127.0.0.1", "port": 7350, "server_key": "defaultkey", "scheme": "http",
	"device_id": "", "profile": "", "username": "", "round_seconds": 60, "rng_seed": -1,
	"autoplay": false, "record": false, "smoke": false, "expect_ends_at": 0,
}

var settings := {}
var client
var session
var kit: SeasonKitClient
var username := ""
## Message shown on the login screen after a forced return (for example, an expired session).
var login_message := ""
## Tests replace this to capture navigation instead of changing scenes.
var goto_hook := Callable()


func _ready() -> void:
	settings = parse_settings(_env(), OS.get_cmdline_user_args())
	for w in settings.warnings:
		push_warning(w)
	add_input_actions()


func _env() -> Dictionary:
	var out := {}
	for key in ["NAKAMA_HOST", "NAKAMA_PORT", "NAKAMA_SERVER_KEY", "NAKAMA_SCHEME"]:
		var v := OS.get_environment(key)
		if v != "":
			out[key] = v
	return out


## Settings from defaults, then environment variables, then `-- --key=value` arguments.
## Invalid values keep the default and add a message to "warnings".
static func parse_settings(env: Dictionary, args: PackedStringArray) -> Dictionary:
	var s := DEFAULTS.duplicate()
	var warnings: Array[String] = []
	var raw := {}
	if env.has("NAKAMA_HOST"): raw["host"] = env.NAKAMA_HOST
	if env.has("NAKAMA_PORT"): raw["port"] = env.NAKAMA_PORT
	if env.has("NAKAMA_SERVER_KEY"): raw["server_key"] = env.NAKAMA_SERVER_KEY
	if env.has("NAKAMA_SCHEME"): raw["scheme"] = env.NAKAMA_SCHEME
	for arg in args:
		if not arg.begins_with("--"):
			warnings.append("ignored argument: " + arg)
			continue
		var parts := arg.substr(2).split("=", true, 1)
		var key := parts[0].replace("-", "_")
		if not s.has(key):
			warnings.append("unknown argument: " + arg)
			continue
		raw[key] = parts[1] if parts.size() > 1 else "true"
	for key in raw:
		var value: String = str(raw[key])
		match key:
			"port":
				if value.is_valid_int() and int(value) >= 1 and int(value) <= 65535:
					s.port = int(value)
				else:
					warnings.append("invalid port %s, using %d" % [value, s.port])
			"round_seconds":
				if value.is_valid_int() and int(value) >= 5 and int(value) <= 60:
					s.round_seconds = int(value)
				else:
					warnings.append("round seconds must be 5 to 60, using %d" % s.round_seconds)
			"rng_seed", "expect_ends_at":
				if value.is_valid_int():
					s[key] = int(value)
				else:
					warnings.append("invalid %s %s" % [key, value])
			"scheme":
				if value in ["http", "https"]:
					s.scheme = value
				else:
					warnings.append("scheme must be http or https")
			"device_id":
				if value.length() >= 10 and value.length() <= 128:
					s.device_id = value
				else:
					warnings.append("device id must be 10 to 128 characters")
			"autoplay", "record", "smoke":
				s[key] = value == "true"
			_:
				s[key] = value
	s["warnings"] = warnings
	return s


## A random device id stored per profile, so each install (or --profile) gets its own account.
func device_id() -> String:
	if settings.device_id != "":
		return settings.device_id
	var path := "user://device_id" + ("_" + str(settings.profile) if str(settings.profile) != "" else "")
	if FileAccess.file_exists(path):
		var saved := FileAccess.get_file_as_string(path).strip_edges()
		if saved.length() >= 10:
			return saved
	var id := "grl-" + _random_hex(16)
	var f := FileAccess.open(path, FileAccess.WRITE)
	if f:
		f.store_string(id)
	return id


func _random_hex(bytes: int) -> String:
	var out := ""
	for i in bytes:
		out += "%02x" % (randi() % 256)
	return out


func server_label() -> String:
	return "%s:%d" % [settings.host, settings.port]


func make_client() -> void:
	# Fail fast enough for a demo: 3 s per attempt, 2 attempts. The timeout must be passed
	# here; it lives on the shared HTTP adapter, not on the client. Log only errors: at its
	# default level the Nakama client prints every request, including the session token.
	client = Nakama.create_client(settings.server_key, settings.host, settings.port, settings.scheme, 3, NakamaLogger.LOG_LEVEL.ERROR)
	client.auto_retry_count = 2


## Logs in with the device id. Returns "" on success or an error message.
func login() -> String:
	if client == null:
		make_client()
	var s = await client.authenticate_device_async(device_id(), null, true)
	if s.is_exception():
		var ex = s.get_exception()
		return "Can't reach the server at %s" % server_label() if int(ex.grpc_status_code) < 0 else str(ex.message)
	session = s
	if str(settings.username) != "":
		var r = await client.update_account_async(session, settings.username)
		if r.is_exception():
			push_warning("could not set username %s: %s" % [settings.username, r.get_exception().message])
	use_session(client, session)
	return ""


## Wires a client and session into a fresh SeasonKitClient.
func use_session(p_client, p_session) -> void:
	client = p_client
	session = p_session
	# A late failure on the previous kit must not log the player out of the new session.
	if kit and kit.session_expired.is_connected(_on_session_expired):
		kit.session_expired.disconnect(_on_session_expired)
	kit = SeasonKitClient.new(client, session)
	kit.session_expired.connect(_on_session_expired)
	kit.session_refreshed.connect(func(fresh): session = fresh)


## Reads the account: {"username", "gold"} or {"error"}.
func fetch_account() -> Dictionary:
	if client == null or session == null:
		return {"error": "Not logged in"}
	var account = await client.get_account_async(session)
	if account == null or account.is_exception():
		return {"error": "Can't reach the server"}
	username = str(account.user.username)
	return {"username": username, "gold": wallet_gold(account.wallet)}


## Gold from Nakama's wallet JSON string; 0 when missing or unreadable.
static func wallet_gold(wallet) -> int:
	if typeof(wallet) != TYPE_STRING or wallet == "":
		return 0
	var json := JSON.new() # an instance parses without printing errors
	if json.parse(wallet) != OK or typeof(json.data) != TYPE_DICTIONARY:
		return 0
	return int(json.data.get("gold", 0))


## Runs a request coroutine here (Game outlives every scene) and passes the result to
## `on_done` only if its object still exists and, for a node, is still in the tree. Scenes
## use this instead of awaiting, so a scene freed mid-request is never resumed.
func run(request: Callable, on_done: Callable) -> void:
	var result = await request.call()
	if not on_done.is_valid():
		return
	var target := on_done.get_object()
	if target is Node and not (target as Node).is_inside_tree():
		return
	on_done.call(result)


func goto(scene_path: String) -> void:
	if goto_hook.is_valid():
		goto_hook.call(scene_path)
		return
	get_tree().change_scene_to_file.call_deferred(scene_path)


func _on_session_expired() -> void:
	login_message = "Session expired, please log in again"
	session = null
	goto(LOGIN)


static func add_input_actions() -> void:
	var map := {
		"move_left": [KEY_LEFT, KEY_A], "move_right": [KEY_RIGHT, KEY_D],
		"move_up": [KEY_UP, KEY_W], "move_down": [KEY_DOWN, KEY_S],
	}
	for action in map:
		if InputMap.has_action(action):
			continue
		InputMap.add_action(action)
		for key in map[action]:
			var ev := InputEventKey.new()
			ev.physical_keycode = key
			InputMap.action_add_event(action, ev)
