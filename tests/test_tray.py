from phonomill.tray import TrayController, build_icon_image


def test_build_icon_image_returns_64x64_rgba():
    img = build_icon_image(active_http=True, model_loaded=True)
    assert img.size == (64, 64)
    assert img.mode == "RGBA"


def test_tray_controller_status_text():
    state = {"http_running": False, "http_port": None, "http_url": None, "model_loaded": None}
    controller = TrayController(
        on_open_desktop=lambda: None,
        on_open_webui=lambda: None,
        on_unload_model=lambda: None,
        on_quit=lambda: None,
        get_status=lambda: state,
    )
    assert controller.status_text() == "HTTP: Off · Model: Unloaded"

    state.update({"http_running": True, "http_port": 8232, "model_loaded": "q4"})
    assert controller.status_text() == "HTTP: :8232 · Model: Nano"
