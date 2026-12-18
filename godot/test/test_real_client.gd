extends GutTest
## Checks SeasonKitClient against the real Nakama Godot client (no server needed).



func _pending_retries(_client) -> Array:
	# Nakama.create_client shares the autoload's HTTP adapter.
	var adapter = Nakama.get_client_adapter()
	var out := []
	for id in adapter._pending:
		out.append(adapter._pending[id].retry_count)
	return out


func test_submit_starts_with_no_retries_and_restores_auto_retry():
	var client = Nakama.create_client("defaultkey", "127.0.0.1", 7999, "http")
	client.timeout = 1
	var kit := SeasonKitClient.new(client, NakamaSession.new())
	assert_true(client.auto_retry)
	kit.submit_gold(5) # not awaited: inspect the request as it starts
	assert_eq(_pending_retries(client), [0], "the submit request has no retries")
	await wait_seconds(1.5) # let it fail
	await wait_process_frames(2)
	assert_true(client.auto_retry, "auto_retry is back on for later requests")
	kit.get_season()
	assert_eq(_pending_retries(client), [client.auto_retry_count], "reads keep their retries")
	await wait_seconds(4)


func test_claims_keep_retries():
	var client = Nakama.create_client("defaultkey", "127.0.0.1", 7999, "http")
	client.timeout = 1
	var kit := SeasonKitClient.new(client, NakamaSession.new())
	kit.claim_daily()
	assert_eq(_pending_retries(client), [client.auto_retry_count])
	await wait_seconds(4)


func test_a_request_started_in_the_same_frame_as_a_submit_has_no_retries():
	# Documented in the addon README: auto_retry is off until the end of the submit's frame.
	var client = Nakama.create_client("defaultkey", "127.0.0.1", 7999, "http")
	client.timeout = 1
	var kit := SeasonKitClient.new(client, NakamaSession.new())
	kit.submit_gold(5)
	kit.claim_daily()
	assert_eq(_pending_retries(client), [0, 0])
	await wait_seconds(1.5)
	await wait_process_frames(2)
	assert_true(client.auto_retry)
	await wait_seconds(4)
