extends GutTest


func _run(rules: RoundRules, step: float) -> Dictionary:
	var spawns := []
	var ended_steps := 0
	while not rules.ended:
		var r := rules.advance(step)
		spawns.append_array(r.spawn_times)
		if r.ended:
			ended_steps += 1
	return {"spawns": spawns, "ended_steps": ended_steps}


func test_sixty_second_round_spawns_29_at_two_second_marks():
	var out := _run(RoundRules.new(60.0), 1.0 / 60.0)
	assert_eq(out.spawns.size(), 29)
	assert_eq(out.spawns[0], 2.0)
	assert_eq(out.spawns[-1], 58.0)
	assert_eq(out.ended_steps, 1)
	assert_eq(RoundRules.spawn_count(60.0), 29)
	assert_lt(RoundRules.spawn_count(60.0), 50, "under the server's 50-per-submit cap")


func test_round_lengths_that_are_not_multiples_of_two():
	assert_eq(RoundRules.spawn_count(5.0), 2)
	assert_eq(RoundRules.spawn_count(10.0), 4)
	assert_eq(RoundRules.spawn_count(2.0), 0)
	assert_eq(RoundRules.spawn_count(2.01), 1)
	assert_eq(_run(RoundRules.new(5.0), 0.1).spawns, [2.0, 4.0])


func test_a_big_step_delivers_every_missed_spawn():
	var rules := RoundRules.new(60.0)
	var r := rules.advance(7.0)
	assert_eq(r.spawn_times, [2.0, 4.0, 6.0])


func test_time_is_clamped_and_negative_steps_ignored():
	var rules := RoundRules.new(10.0)
	rules.advance(-5.0)
	assert_eq(rules.time, 0.0)
	var r := rules.advance(100.0)
	assert_eq(rules.time, 10.0)
	assert_true(r.ended)
	assert_eq(rules.time_left(), 0.0)
	assert_false(rules.advance(1.0).ended, "ended is reported once")


func test_nugget_expires_exactly_six_seconds_after_spawning():
	var rules := RoundRules.new(60.0)
	rules.advance(2.0)
	var id := rules.add_nugget(2.0)
	assert_eq(rules.advance(5.999).expired, [])
	assert_eq(rules.advance(0.001).expired, [id])
	assert_false(rules.collect(id), "expired nuggets don't count")


func test_collect_counts_once():
	var rules := RoundRules.new(60.0)
	var id := rules.add_nugget(0.0)
	assert_true(rules.collect(id))
	assert_false(rules.collect(id))
	assert_false(rules.collect(999))
	assert_eq(rules.gold, 1)


func test_no_collecting_after_the_round_ends():
	var rules := RoundRules.new(5.0)
	var id := rules.add_nugget(4.0)
	rules.advance(5.0)
	assert_false(rules.collect(id))
	assert_eq(rules.gold, 0)


func test_spawn_points_respect_every_constraint():
	var rng := RandomNumberGenerator.new()
	rng.seed = 42
	var nuggets := []
	var player := RoundRules.PLAYER_START
	var edge := RoundRules.NUGGET_RADIUS + RoundRules.PLAYER_RADIUS + RoundRules.SPAWN_MARGIN
	for i in 1000:
		var p = RoundRules.pick_spawn(rng, player, nuggets)
		assert_not_null(p)
		assert_true(RoundRules.ARENA.grow(-edge).has_point(p), str(p))
		assert_gte(p.distance_to(player), RoundRules.MIN_PLAYER_DISTANCE)
		for o in RoundRules.obstacles():
			assert_gte(p.distance_to(o.pos), o.radius + edge)
		for n in nuggets:
			assert_gte(p.distance_to(n), RoundRules.NUGGET_RADIUS * 2.0 + RoundRules.SPAWN_MARGIN)
		nuggets.append(p)
		if nuggets.size() > 3:
			nuggets.pop_front()


func test_is_free_rejects_each_violation():
	var player := RoundRules.PLAYER_START
	assert_false(RoundRules.is_free(Vector2(5, 300), player, []), "too close to the wall")
	assert_false(RoundRules.is_free(player + Vector2(30, 0), player, []), "too close to the player")
	assert_false(RoundRules.is_free(RoundRules.TREES[0], player, []), "on a tree")
	assert_false(RoundRules.is_free(Vector2(700, 200), player, [Vector2(710, 200)]), "on another nugget")
	assert_true(RoundRules.is_free(Vector2(700, 200), player, []))


func test_gives_up_after_thirty_tries_when_nothing_is_free():
	var rng := RandomNumberGenerator.new()
	var crowded := []
	for x in range(0, 801, 20):
		for y in range(40, 601, 20):
			crowded.append(Vector2(x, y))
	assert_null(RoundRules.pick_spawn(rng, RoundRules.PLAYER_START, crowded))


func test_obstacles_and_start_are_inside_the_arena():
	for o in RoundRules.obstacles():
		assert_true(RoundRules.ARENA.has_point(o.pos))
	assert_true(RoundRules.ARENA.has_point(RoundRules.PLAYER_START))
