extends RefCounted
## Test doubles for the Nakama client, session and RPC results.


class FakeResult extends RefCounted:
	var payload = ""
	var _ex = null

	func is_exception() -> bool:
		return _ex != null

	func get_exception():
		return _ex


class FakeSession extends RefCounted:
	var token := "token-1"
	var refresh_token = "refresh-1"
	var expires_in := 3600
	var refresh_expired := false
	var _ex = null

	func would_expire_in(secs: int) -> bool:
		return expires_in < secs

	func is_refresh_expired() -> bool:
		return refresh_expired

	func is_exception() -> bool:
		return _ex != null

	func get_exception():
		return _ex


class FakeAccount extends FakeResult:
	var user = {"username": "ada"}
	var wallet = "{\"gold\": 42}"


class FakeClient extends RefCounted:
	signal release
	var auth_result = null
	var account_result = null
	var auth_calls: Array = []
	var renamed: Array = []

	func authenticate_device_async(id, _username = null, _create = true):
		auth_calls.append(id)
		await Engine.get_main_loop().process_frame
		return auth_result

	func update_account_async(_session, name = null):
		renamed.append(name)
		await Engine.get_main_loop().process_frame
		return FakeResult.new()

	func get_account_async(_session):
		await Engine.get_main_loop().process_frame
		return account_result if account_result != null else FakeAccount.new()

	## Real NakamaClient property; SeasonKitClient switches it off for submits.
	var auto_retry := true
	var calls: Array = []
	var queued := {}
	var defaults := {}
	## While true, rpc_async waits for `release` before answering.
	var hold := false
	var refresh_results: Array = []
	var refresh_calls := 0

	func rpc_async(session, id: String, payload):
		calls.append({"id": id, "payload": payload, "auto_retry": auto_retry, "token": session.token})
		if hold:
			await release
		else:
			await Engine.get_main_loop().process_frame
		var q: Array = queued.get(id, [])
		if not q.is_empty():
			return q.pop_front()
		return defaults.get(id)

	func session_refresh_async(_session):
		refresh_calls += 1
		await Engine.get_main_loop().process_frame
		if refresh_results.is_empty():
			var failed := FakeSession.new()
			failed._ex = NakamaException.new("Refresh token invalid", 401, 16)
			return failed
		return refresh_results.pop_front()

	func queue(id: String, result) -> void:
		if not queued.has(id):
			queued[id] = []
		queued[id].append(result)

	func ids() -> Array:
		return calls.map(func(c): return c.id)


static func ok(data) -> FakeResult:
	var r := FakeResult.new()
	r.payload = data if typeof(data) == TYPE_STRING else JSON.stringify(data)
	return r


static func err(message: String, http_status: int, grpc: int, cancelled := false) -> FakeResult:
	var r := FakeResult.new()
	r._ex = NakamaException.new(message, http_status, grpc, cancelled)
	return r


static func network_down() -> FakeResult:
	return err("HTTPRequest failed!", 4, -1)


static func fresh_session(token := "token-2") -> FakeSession:
	var s := FakeSession.new()
	s.token = token
	return s


static func failed_session() -> FakeSession:
	var s := FakeSession.new()
	s._ex = NakamaException.new("Refresh token invalid", 401, 16)
	return s


static func season(overrides := {}) -> Dictionary:
	var now := int(Time.get_unix_time_from_system())
	var d := {
		"season_id": "gold_season_v1", "starts_at": now - 100, "ends_at": now + 3600, "server_time": now,
		"me": {"rank": 2, "score": 30}, "top": [
			{"rank": 1, "user_id": "a", "username": "ada", "score": 50},
			{"rank": 2, "user_id": "me", "username": "me", "score": 30},
		], "pending_rewards": [],
	}
	d.merge(overrides, true)
	return d


static func daily(overrides := {}) -> Dictionary:
	var now := int(Time.get_unix_time_from_system())
	var d := {
		"can_claim": true, "claimed_today": false, "streak": 2, "next_streak": 3, "next_reward": 20, "currency": "gold",
		"today": "2026-12-16", "next_claim_at": now, "streak_expires_at": now + 3600, "server_time": now,
		"offset_days": 0, "rewards": [10, 15, 20, 25, 30, 40, 100],
	}
	d.merge(overrides, true)
	return d


static func reward(id := "gold_season_v1:1797465600", gold := 500) -> Dictionary:
	return {"reward_id": id, "season_id": "gold_season_v1", "ends_at": 1797465600, "rank": 1, "score": 50, "gold": gold, "currency": "gold"}
