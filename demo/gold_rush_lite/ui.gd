class_name DemoUI
extends RefCounted
## Small helpers to build the demo's plain Control layouts in code.


static func centered_column(parent: Control, width := 360.0) -> VBoxContainer:
	var center := full_rect_center(parent)
	var box := VBoxContainer.new()
	box.custom_minimum_size = Vector2(width, 0)
	box.add_theme_constant_override("separation", 10)
	center.add_child(box)
	return box


static func label(parent: Node, text := "", size := 16) -> Label:
	var l := Label.new()
	l.text = text
	l.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	l.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	l.add_theme_font_size_override("font_size", size)
	parent.add_child(l)
	return l


static func button(parent: Node, text: String, on_pressed: Callable) -> Button:
	var b := Button.new()
	b.text = text
	b.custom_minimum_size = Vector2(0, 40)
	b.pressed.connect(on_pressed)
	parent.add_child(b)
	return b


## Makes `parent` fill its parent and returns a full-size CenterContainer inside it.
static func full_rect_center(parent: Control) -> CenterContainer:
	parent.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	var center := CenterContainer.new()
	center.mouse_filter = Control.MOUSE_FILTER_IGNORE
	parent.add_child(center)
	center.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	return center
