class_name SeasonKitClient
extends RefCounted
## Calls the season kit's server RPCs through the Nakama Godot client.
##
## Every method can be awaited, returns a Dictionary and never throws. On success the
## Dictionary is the server's JSON response and the matching signal fires. On failure it
## is {"error": message, "code": int, "http_status": int}, and request_failed fires.
##
##     var kit := SeasonKitClient.new(client, session)
##     var info := await kit.get_season()
##     if info.has("error"):
##         print(info.error)
##
## Tested with the Nakama Godot client v3.4.0 on Godot 4.7.2 and 4.8. The client and session
## are untyped so the class loads (and can be tested) without the Nakama addon. Method
## arguments are untyped on purpose: a typed int would turn 5.7 gold into 5 without a word,
## and a wrong type would stop the script instead of returning code 3.
##
## Sessions: the Nakama client's rpc_async never refreshes a session, so this class does.
## Before each request it refreshes a session that expires within REFRESH_MARGIN_SEC, and
## after a 401 it refreshes once and retries; either way session_refreshed fires with the
## new session.

signal season_updated(data: Dictionary)
signal score_submitted(data: Dictionary)
signal reward_claimed(data: Dictionary)
signal daily_updated(data: Dictionary)
signal daily_claimed(data: Dictionary)
## Any failure, with a message ready to show to the player.
signal request_failed(message: String)
## Any failure, with the RPC id, its key argument (the reward id for season_claim,
## otherwise "") and the error Dictionary.
signal request_error(rpc_id: String, arg: String, error: Dictionary)
## The session was refreshed; save it if your game stores sessions.
signal session_refreshed(session)
## The session could not be refreshed; the player must log in again.
signal session_expired()

signal _read_done(rpc_id: String, result: Dictionary)

const CODE_INVALID_ARGUMENT := 3
const CODE_CANCELLED := 1
const CODE_ALREADY_EXISTS := 6
const CODE_IN_PROGRESS := 10
const CODE_INTERNAL := 13
const CODE_UNAVAILABLE := 14
const CODE_UNAUTHENTICATED := 16

const MSG_UNAVAILABLE := "Can't reach the server"
const MSG_UNEXPECTED := "Unexpected server response"
const MSG_SESSION := "Session expired, please log in again"
const MSG_SUBMIT_UNCERTAIN := "Score may not have been saved; check your rank"

## Refresh the session when it expires within this many seconds.
const REFRESH_MARGIN_SEC := 60

## The NakamaClient (or a test double with rpc_async and session_refresh_async).
var client
## The NakamaSession. Updated in place of the old one when refreshed.
var session

var _offset_sec := 0.0
var _in_flight := {}
var _reads := {}


func _init(p_client = null, p_session = null) -> void:
	client = p_client
	session = p_session


func set_session(p_session) -> void:
	session = p_session


## season_info: season_id, starts_at, ends_at, server_time, me, top, pending_rewards.
func get_season() -> Dictionary:
	return await _read("season_info", season_updated)


## daily_status: can_claim, claimed_today, streak, next_streak, next_reward, currency,
## today, next_claim_at, streak_expires_at, server_time, offset_days, rewards.
func get_daily() -> Dictionary:
	return await _read("daily_status", daily_updated)


## season_submit: adds `amount` (an int) to the player's season score. Returns score, rank,
## season_id, ends_at. Never retried automatically (a retry could count the gold twice); a
## network failure returns "uncertain": true. While the request starts, the shared client's
## auto_retry is switched off, and it is switched back on at the end of that frame.
func submit_gold(amount) -> Dictionary:
	if typeof(amount) != TYPE_INT:
		return _fail("season_submit", "", _error("gold must be an integer", CODE_INVALID_ARGUMENT, 0))
	return await _write("season_submit", "", {"gold": amount}, score_submitted, false)


## The same as submit_gold, for games whose score isn't gold.
func submit_score(amount) -> Dictionary:
	return await submit_gold(amount)


## season_claim: pays one pending season reward, by `reward_id` (a String). Returns reward_id, granted, currency,
## balance (balance may be null).
func claim_reward(reward_id) -> Dictionary:
	if typeof(reward_id) != TYPE_STRING or reward_id == "":
		return _fail("season_claim", "", _error("reward_id must be a non-empty string", CODE_INVALID_ARGUMENT, 0))
	return await _write("season_claim", reward_id, {"reward_id": reward_id}, reward_claimed, true)


## daily_claim: pays today's daily reward. Returns granted, streak, currency, balance,
## today, next_claim_at.
func claim_daily() -> Dictionary:
	return await _write("daily_claim", "", {}, daily_claimed, true)


## Server time minus this device's time, in seconds, from the last response that had
## server_time. 0 until then.
func server_offset() -> float:
	return _offset_sec


## The server's current unix time, estimated from the device clock and the offset.
func server_now() -> float:
	return Time.get_unix_time_from_system() + _offset_sec


## Seconds from now (server time) until a unix time; negative if it has passed.
func seconds_until(unix_time) -> int:
	return int(ceil(float(unix_time) - server_now()))


## "1d 02:03:04" or "02:03:04". Negative values show as 00:00:00.
@warning_ignore("integer_division")
static func format_countdown(seconds) -> String:
	var s: int = maxi(int(seconds), 0)
	var days := s / 86400
	s = s % 86400
	var text := "%02d:%02d:%02d" % [s / 3600, (s % 3600) / 60, s % 60]
	return ("%dd %s" % [days, text]) if days > 0 else text


## Turns a Nakama RPC result (ApiRpc or an object with is_exception/get_exception/payload)
## into a response Dictionary or an error Dictionary.
static func parse_result(result) -> Dictionary:
	if result == null or not (result is Object) or not result.has_method("is_exception"):
		return _error(MSG_UNEXPECTED, CODE_INTERNAL, 0)
	if result.is_exception():
		var ex = result.get_exception()
		if ex.cancelled:
			return _error("Request cancelled", CODE_CANCELLED, int(ex.status_code))
		var status := int(ex.status_code)
		var grpc := int(ex.grpc_status_code)
		if status == 401:
			return _error(MSG_SESSION, CODE_UNAUTHENTICATED, 401)
		if grpc < 0:
			# No error from the server module: a network failure (status < 100), a proxy or
			# gateway error page (5xx), or an unreadable body.
			if status < 100 or status >= 500:
				return _error(MSG_UNAVAILABLE, CODE_UNAVAILABLE, status)
			return _error(MSG_UNEXPECTED, CODE_INTERNAL, status)
		return _error(str(ex.message), grpc, status)
	var text = result.payload
	if typeof(text) != TYPE_STRING:
		return _error(MSG_UNEXPECTED, CODE_INTERNAL, 200)
	var json := JSON.new()
	if json.parse(text) != OK or typeof(json.data) != TYPE_DICTIONARY:
		return _error(MSG_UNEXPECTED, CODE_INTERNAL, 200)
	return json.data


static func _error(message: String, code: int, http_status: int) -> Dictionary:
	return {"error": message, "code": code, "http_status": http_status}


# Reads: a second call while one is in flight waits for the same result.
func _read(rpc_id: String, ok_signal: Signal) -> Dictionary:
	if _reads.has(rpc_id):
		while true:
			var args = await _read_done
			if args[0] == rpc_id:
				return args[1]
	_reads[rpc_id] = true
	var result := await _call(rpc_id, {}, true)
	_reads.erase(rpc_id)
	_finish(rpc_id, "", result, ok_signal)
	_read_done.emit(rpc_id, result)
	return result


# Writes: the same write (method and argument) while one is in flight is refused.
func _write(rpc_id: String, arg: String, body: Dictionary, ok_signal: Signal, allow_retry: bool) -> Dictionary:
	var key := rpc_id + ":" + arg
	if _in_flight.has(key):
		return _fail(rpc_id, arg, _error("Request already in progress", CODE_IN_PROGRESS, 0))
	_in_flight[key] = true
	var result := await _call(rpc_id, body, allow_retry)
	_in_flight.erase(key)
	if not allow_retry and int(result.get("code", 0)) == CODE_UNAVAILABLE:
		result["error"] = MSG_SUBMIT_UNCERTAIN
		result["uncertain"] = true
	_finish(rpc_id, arg, result, ok_signal)
	return result


func _finish(rpc_id: String, arg: String, result: Dictionary, ok_signal: Signal) -> void:
	if result.has("error"):
		_fail(rpc_id, arg, result)
		return
	if result.has("server_time"):
		_offset_sec = float(result.server_time) - Time.get_unix_time_from_system()
	ok_signal.emit(result)


func _fail(rpc_id: String, arg: String, error: Dictionary) -> Dictionary:
	request_failed.emit(str(error.error))
	request_error.emit(rpc_id, arg, error)
	return error


func _call(rpc_id: String, body: Dictionary, allow_retry: bool) -> Dictionary:
	if client == null or session == null:
		return _error(MSG_SESSION, CODE_UNAUTHENTICATED, 0)
	var payload := JSON.stringify(body)
	if session.would_expire_in(REFRESH_MARGIN_SEC) and not session.is_refresh_expired():
		await _refresh_session() # a failure here is handled by the 401 path below
	var result := parse_result(await _send(rpc_id, payload, allow_retry))
	if int(result.get("http_status", 0)) == 401:
		# The server did nothing, so one retry after a refresh is safe for every RPC.
		if await _refresh_session():
			result = parse_result(await _send(rpc_id, payload, allow_retry))
		if int(result.get("http_status", 0)) == 401:
			session_expired.emit()
	return result


func _send(rpc_id: String, payload: String, allow_retry: bool):
	# The HTTP adapter reads auto_retry when the request starts, before the first await, so
	# switching it off only for this request and back on at the end of the frame is enough.
	if not allow_retry and "auto_retry" in client and client.auto_retry:
		client.auto_retry = false
		_restore_retry.call_deferred()
	return await client.rpc_async(session, rpc_id, payload)


func _restore_retry() -> void:
	if client != null:
		client.auto_retry = true


func _refresh_session() -> bool:
	if session == null or not session.refresh_token:
		return false
	var fresh = await client.session_refresh_async(session)
	if fresh == null or fresh.is_exception():
		return false
	session = fresh
	session_refreshed.emit(fresh)
	return true
