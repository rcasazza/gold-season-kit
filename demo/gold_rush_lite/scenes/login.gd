extends Control
## Logs in with this device's id, then opens the menu. Shows Retry on failure.

var status: Label
var retry_button: Button
var _busy := false


func _ready() -> void:
	var box := DemoUI.centered_column(self)
	DemoUI.label(box, "Gold Rush Lite", 32)
	status = DemoUI.label(box, "")
	retry_button = DemoUI.button(box, "Retry", try_login)
	retry_button.visible = false
	try_login()


func try_login() -> void:
	if _busy:
		return
	_busy = true
	retry_button.visible = false
	status.text = (Game.login_message + "\n" if Game.login_message != "" else "") + "Connecting to %s…" % Game.server_label()
	Game.login_message = ""
	Game.run(Game.login, _on_login_done)


func _on_login_done(error: String) -> void:
	_busy = false
	if error != "":
		status.text = error
		retry_button.visible = true
		return
	Game.goto(Game.MENU)
