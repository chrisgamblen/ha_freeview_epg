import pytest

pytest_plugins = "pytest_homeassistant_custom_component"


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations):
    yield


@pytest.fixture(autouse=True)
def no_frontend(hass):
    """The test environment has no built frontend: pretend it's loaded and skip the card's script tag."""
    from unittest.mock import patch

    hass.config.components.add("frontend")
    with patch("custom_components.freeview_epg.add_extra_js_url"):
        yield
