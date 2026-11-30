from raphael_core.brain.catalog import parse_catalog
from raphael_core.brain.pricing import _Snapshot


def cache_model_window(driver):
    entries = parse_catalog([{"id": driver.model, "context_length": 128_000,
                             "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
                             "supported_parameters": ["tools", "tool_choice", "max_tokens"]}])
    pricing = driver.app.brain._pricing
    pricing._save(_Snapshot(pricing._now_ms(), tuple(entries)))
    pricing._loaded = False
    assert any(entry.id == driver.model and entry.context_length == 128_000 for entry in pricing.known() or ())
