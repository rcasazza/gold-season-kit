extends Control
## Full-screen holder for the addon's SeasonKitPanel. Close returns to the menu.

const PanelScene := preload("res://addons/season_kit/season_panel.tscn")

var panel: SeasonKitPanel


func _ready() -> void:
	var center := DemoUI.full_rect_center(self)
	panel = PanelScene.instantiate()
	panel.custom_minimum_size = Vector2(460, 480)
	center.add_child(panel)
	panel.closed.connect(func(): Game.goto(Game.MENU))
	panel.setup(Game.kit)
