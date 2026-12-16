extends GutTest

const Fakes = preload("res://test/fakes.gd")


func test_format_countdown_boundaries():
	var cases := {0: "00:00:00", 1: "00:00:01", 59: "00:00:59", 60: "00:01:00", 3599: "00:59:59", 3600: "01:00:00",
		86399: "23:59:59", 86400: "1d 00:00:00", 90061: "1d 01:01:01", 7 * 86400: "7d 00:00:00", -5: "00:00:00"}
	for seconds in cases:
		assert_eq(SeasonKitClient.format_countdown(seconds), cases[seconds], str(seconds))


func test_format_countdown_accepts_floats():
	assert_eq(SeasonKitClient.format_countdown(61.9), "00:01:01")


func test_parse_result_object_payload():
	assert_eq(SeasonKitClient.parse_result(Fakes.ok('{"a": 1}')), {"a": 1.0})


func test_parse_result_rejects_non_objects():
	for text in ["null", "[1,2]", "", "5", "\"x\"", "{bad json", "true"]:
		var r := SeasonKitClient.parse_result(Fakes.ok(text))
		assert_eq(r.error, "Unexpected server response", text)
		assert_eq(int(r.code), 13, text)


func test_parse_result_non_string_payload():
	var r := Fakes.FakeResult.new()
	r.payload = null
	assert_eq(int(SeasonKitClient.parse_result(r).code), 13)


func test_parse_result_rejects_non_results():
	for value in [null, 5, "x", {}, RefCounted.new()]:
		assert_eq(int(SeasonKitClient.parse_result(value).code), 13, str(value))


func test_parse_result_numbers_are_floats():
	# Godot parses every JSON number as a float; callers must cast with int().
	var r := SeasonKitClient.parse_result(Fakes.ok('{"rank": 1}'))
	assert_eq(typeof(r.rank), TYPE_FLOAT)
