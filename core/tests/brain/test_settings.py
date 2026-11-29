import json

import pytest

from raphael_core.brain.settings import (
    DEFAULTS,
    STT_ENGINES,
    SettingsStore,
)


def test_defaults_and_set(conn):
    s = SettingsStore(conn)
    assert s.get("monthly_limit_usd") is None
    s.set("monthly_limit_usd", 20)
    assert s.get("monthly_limit_usd") == 20.0


def test_the_monthly_limit_is_none_until_set_and_none_again_for_no_limit(conn):
    s = SettingsStore(conn)
    # No hidden cap for a new install: no limit until the owner sets one.
    assert s.get("monthly_limit_usd") is None and not s.chosen("monthly_limit_usd")
    s.set("monthly_limit_usd", 30)
    assert s.get("monthly_limit_usd") == 30.0
    # 不設上限 (Settings › 用量) is stored as null, and reads as no limit.
    s.set("monthly_limit_usd", None)
    assert s.get("monthly_limit_usd") is None and s.all()["monthly_limit_usd"] is None
    assert conn.execute("SELECT value FROM settings WHERE key = 'monthly_limit_usd'").fetchone()[0] == "null"


def test_a_monthly_limit_saved_before_stays(conn):
    conn.execute("INSERT INTO settings (key, value) VALUES ('monthly_limit_usd', '10.0')")
    assert SettingsStore(conn).get("monthly_limit_usd") == 10.0


def test_a_negative_monthly_limit_is_refused_and_not_saved(conn):
    s = SettingsStore(conn)
    s.set("monthly_limit_usd", 5)
    with pytest.raises(ValueError, match="negative"):
        s.set("monthly_limit_usd", -1)
    assert s.get("monthly_limit_usd") == 5.0


def test_a_retired_saved_skin_is_ignored(conn):
    conn.execute("INSERT INTO settings (key, value) VALUES ('skin', ?)", (json.dumps("lagoon"),))
    assert "skin" not in SettingsStore(conn).all()


def test_rejects_unknown_key_and_wrong_type(conn):
    s = SettingsStore(conn)
    with pytest.raises(KeyError):
        s.set("nope", 1)
    with pytest.raises(TypeError):
        s.set("history_retention_days", "thirty")


def test_the_defaults_are_the_documented_ones():
    assert DEFAULTS == {
        "routine_webhook_port": 0,
        "routine_owner_seen_ms": 0,
        "routine_run_window": [],
        "delegate_parallel": 4,
        "raphael_draft_first": True,
        "raphael_tools": None,
        "raphael_notify": False,
        "raphael_computer_mode": "host",
        "first_bot_profile": {},
        "owner_name": "",
        "owner_about": "",
        "project_folders": [],
        "member_work_folder": {},
        "routine_timezone": "",
        "routine_detected_timezone": "",
        "routine_owner_seen_ms": 0,
        "routine_run_window": [],
        "owner_photo": "",
        "monthly_limit_usd": None,
        "cleanup_model": "",
        "languages": ["zh-TW"],
        "history_retention_days": 30,
        "stt_engine": "cloud",
        "stt_cloud_model": "",
        "agent_model": "",
        "quick_model": "",
        "quick_effort": "low",
        "assistant_model": "",
        "image_model": "",
        "video_model": "",
        "speech_enabled": True,
        "speech_provider": "edge",
        "speech_edge_voice": "",
        "speech_openai_voice": "alloy",
        "speech_openai_model": "gpt-4o-mini-tts",
        "speech_elevenlabs_model": "eleven_flash_v2_5",
        "speech_fish_audio_model": "s2.1-pro-free",
        "speech_gemini_model": "gemini-3.8-flash-lite-tts",
        "speech_elevenlabs_voice": "",
        "speech_fish_audio_voice": "",
        "speech_gemini_voice": "",
        "action_mode": "direct",
        "router_model": "",
        "memory_model": "",
        "memory_threshold_tokens_cap": 24000,
        "memory_max_unused_days": 90,
        "pdf_model": "",
        "agent_fallbacks": [],
        "cleanup_fallbacks": [],
        "router_fallbacks": [],
        "vision_fallbacks": [],
        "pdf_fallbacks": [],
        "stt_fallbacks": [],
        "memory_fallbacks": [],
        "agent_city": "",
        "worker_cost_cap_usd": 0.2,
        "stt_local_model": "qwen3-asr",
        "model_favorites": {"cleanup": [], "answer": [], "stt": []},
        "disconnected_clis": [],
        "chatgpt.registrations.v1": {},
        "web_search_service": "auto",
        "web_read_service": "builtin",
        "vision_model": "",
        "pdf_service": "builtin",
        "searxng_url": "",
        "web_search_enabled": True,
        "web_read_enabled": True,
        "vision_enabled": True,
        "pdf_enabled": True,
        "computer_vm_mode": "shared",
        "computer_ssh_alias": "",
        "local_commands_mode": "ask",
        "local_commands_seen": False,
        "computer_vm_idle_minutes": 15,
    }


def test_get_rejects_an_unknown_key(conn):
    with pytest.raises(KeyError):
        SettingsStore(conn).get("nope")


def test_all_is_the_defaults_with_saved_values_on_top(conn):
    s = SettingsStore(conn)
    assert s.all() == DEFAULTS
    s.set("languages", ["ja-JP"])
    assert s.all() == {**DEFAULTS, "languages": ["ja-JP"]}
    s.all()["languages"].append("changed behind its back")
    s.get("languages").append("changed behind its back")
    assert DEFAULTS["languages"] == ["zh-TW"]
    assert s.get("languages") == ["ja-JP"]


def test_all_ignores_saved_keys_that_are_not_settings(conn):
    conn.execute("INSERT INTO settings (key, value) VALUES ('retired_setting', '1')")
    assert SettingsStore(conn).all() == DEFAULTS


def test_project_paths_are_normalized_and_limited_to_fifty(conn):
    settings = SettingsStore(conn)
    project = r"C:\Work\Project"
    settings.set("project_folders", [project + "\\", "c:/WORK/project/"])
    assert settings.all()["project_folders"] == [project]
    settings.set("member_work_folder", {"3": "C:/work/project/"})
    assert settings.get("member_work_folder") == {"3": project}
    settings.set("project_folders", [r"c:\WORK\project"])
    assert settings.get("member_work_folder") == {"3": r"c:\WORK\project"}
    projects = [fr"C:\Work\Project{i}" for i in range(50)]
    settings.set("project_folders", [*projects, projects[0].lower() + "\\"])
    assert settings.get("project_folders") == projects
    with pytest.raises(ValueError, match="up to 50"):
        settings.set("project_folders", [*projects, project])
    assert settings.get("project_folders") == projects


def test_a_whole_number_for_a_float_setting_is_kept_as_a_float(conn):
    s = SettingsStore(conn)
    s.set("monthly_limit_usd", 20)
    assert isinstance(s.get("monthly_limit_usd"), float)


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("history_retention_days", 30.0),
        ("history_retention_days", True),
        ("monthly_limit_usd", True),
        ("monthly_limit_usd", "20"),
        ("agent_city", 1),
        ("cleanup_model", None),
    ],
)
def test_rejects_values_that_are_not_the_defaults_type(conn, key, value):
    s = SettingsStore(conn)
    with pytest.raises(TypeError):
        s.set(key, value)
    assert s.get(key) == DEFAULTS[key]


def test_values_are_stored_as_json_text(conn):
    s = SettingsStore(conn)
    s.set("languages", ["ja-JP"])
    s.set("history_retention_days", 7)
    s.set("monthly_limit_usd", 20)
    stored = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM settings")}
    assert stored == {
        "languages": '["ja-JP"]',
        "history_retention_days": "7",
        "monthly_limit_usd": "20.0",
    }


def test_setting_a_key_again_replaces_its_value(conn):
    s = SettingsStore(conn)
    s.set("languages", ["ja-JP"])
    s.set("languages", ["zh-HK", "en-GB"])
    assert s.get("languages") == ["zh-HK", "en-GB"]
    assert conn.execute("SELECT count(*) FROM settings").fetchone()[0] == 1


def test_non_finite_numbers_are_rejected_and_not_saved(conn):
    s = SettingsStore(conn)
    with pytest.raises(ValueError, match="not JSON compliant"):
        s.set("monthly_limit_usd", float("nan"))
    with pytest.raises(ValueError, match="not JSON compliant"):
        s.set("monthly_limit_usd", float("inf"))
    assert s.get("monthly_limit_usd") is None


# --- speech-to-text ----------------------------------------------------------------------------


def test_speech_to_text_starts_without_a_cloud_model(conn):
    s = SettingsStore(conn)
    assert s.get("stt_engine") == "cloud"
    assert s.get("stt_cloud_model") == ""
    assert STT_ENGINES == ("cloud", "local")


def test_a_speech_model_is_documented_or_one_its_provider_may_list(conn):
    s = SettingsStore(conn)
    # OpenAI, ElevenLabs and Gemini list their own models for a key: any well-formed id may be one of them.
    s.set("speech_openai_model", "gpt-9-mini-tts")
    s.set("speech_gemini_model", "gemini-9-flash-tts")
    with pytest.raises(ValueError, match="Unknown speech model"):
        s.set("speech_elevenlabs_model", "eleven v3")
    # Fish Audio lists none, so only its documented models; a request without one would be billed as a paid model.
    s.set("speech_fish_audio_model", "s2-pro")
    with pytest.raises(ValueError, match="Unknown speech model"):
        s.set("speech_fish_audio_model", "s1")
    assert s.get("speech_fish_audio_model") == "s2-pro"


def test_the_engine_can_be_local_or_cloud_and_nothing_else(conn):
    s = SettingsStore(conn)
    s.set("stt_engine", "local")
    assert s.get("stt_engine") == "local"
    s.set("stt_engine", "cloud")
    with pytest.raises(ValueError, match="stt_engine"):
        s.set("stt_engine", "gpu")
    with pytest.raises(TypeError):
        s.set("stt_engine", 1)
    assert s.get("stt_engine") == "cloud"


@pytest.mark.parametrize(
    "model",
    [
        "elevenlabs/scribe-v2",
        "openai/gpt-transcribe",
        "qwen/qwen3-asr-1.7b",
        "deepgram/nova-3",
        "some-new-maker/a-model-of-next-year",
    ],
)
def test_any_cloud_model_id_can_be_saved(conn, model):
    # The store keeps no list of models: whatever OpenRouter lists can be chosen.
    s = SettingsStore(conn)
    s.set("stt_cloud_model", model)
    assert s.get("stt_cloud_model") == model


def test_the_store_takes_any_cloud_model_id_and_leaves_the_list_to_the_brain(conn):
    # Which models OpenRouter lists for speech-to-text is the brain's to check (brain/catalog.py):
    # the store only keeps an id, without the spaces around it.
    s = SettingsStore(conn)
    s.set("stt_cloud_model", " deepgram/nova-3 ")
    assert s.get("stt_cloud_model") == "deepgram/nova-3"
    for model in ("   ", "openai/gpt transcribe", "m" * 101):
        with pytest.raises(ValueError, match="stt_cloud_model"):
            s.set("stt_cloud_model", model)
    assert s.get("stt_cloud_model") == "deepgram/nova-3"


# --- languages ---------------------------------------------------------------------------------


def test_languages_are_taiwan_chinese_by_default(conn):
    s = SettingsStore(conn)
    assert s.get("languages") == ["zh-TW"]


def test_a_valid_selection_of_languages_is_saved_in_order(conn):
    s = SettingsStore(conn)
    s.set("languages", ["en-GB", "zh-CN", "ja-JP"])
    assert s.get("languages") == ["en-GB", "zh-CN", "ja-JP"]
    assert s.all()["languages"] == ["en-GB", "zh-CN", "ja-JP"]


@pytest.mark.parametrize(
    "value",
    [[], ["auto"], ["zh-TW", "zh-HK"], ["en-US", "en-AU"], ["es-ES", "es-MX"], ["xx-XX"],
     ["zh-TW", "en-US", "ja-JP", "ko-KR", "fr-FR", "de-DE"]],
)  # fmt: skip
def test_an_invalid_selection_of_languages_is_refused_and_not_saved(conn, value):
    s = SettingsStore(conn)
    with pytest.raises(ValueError, match="'languages'"):
        s.set("languages", value)
    assert s.get("languages") == ["zh-TW"]


@pytest.mark.parametrize("value", ["zh-TW", None, [1], {"zh-TW": 1}])
def test_languages_that_are_not_a_list_of_strings_are_a_type_error(conn, value):
    with pytest.raises(TypeError):
        SettingsStore(conn).set("languages", value)


def test_the_single_language_of_before_the_first_release_is_no_longer_a_setting(conn):
    # A database from a build older than the first release may hold it: it is neither read nor
    # offered, and it cannot be set again.
    conn.execute("INSERT INTO settings (key, value) VALUES ('language', '\"ja\"')")
    s = SettingsStore(conn)
    assert s.get("languages") == ["zh-TW"] and "language" not in s.all()
    with pytest.raises(KeyError):
        s.get("language")
    with pytest.raises(KeyError):
        s.set("language", "ja")


def test_a_saved_selection_that_is_no_longer_valid_reads_as_the_default(conn):
    conn.execute("INSERT INTO settings (key, value) VALUES ('languages', '[\"xx-XX\"]')")
    assert SettingsStore(conn).get("languages") == ["zh-TW"]



def test_learning_corrections_is_no_longer_a_setting_and_a_saved_off_is_ignored(conn):
    # The switch is the app's device setting now (`auto_learn`). A database from a version with
    # the core's old switch may hold it off: it is neither read nor offered, and cannot be set.
    conn.execute("INSERT INTO settings (key, value) VALUES ('learn_corrections', 'false')")
    s = SettingsStore(conn)
    assert "learn_corrections" not in s.all()
    with pytest.raises(KeyError):
        s.get("learn_corrections")
    with pytest.raises(KeyError):
        s.set("learn_corrections", True)


# --- the voice assistant -----------------------------------------------------------------------


def test_the_assistant_has_no_answer_model_or_city_by_default(conn):
    # Nobody's city is a default (R-DEFAULT-01): the weather asks, and a city said is looked up.
    s = SettingsStore(conn)
    assert s.get("agent_model") == ""
    assert s.get("agent_city") == ""


def test_the_router_is_no_longer_a_setting_and_a_saved_choice_is_ignored(conn):
    # Jev always routes. A database from a version with the choice may still hold one: it is
    # neither read nor offered, and it cannot be set again.
    conn.execute("INSERT INTO settings (key, value) VALUES ('agent_router', '\"luna\"')")
    s = SettingsStore(conn)
    assert "agent_router" not in s.all()
    assert s.all() == DEFAULTS
    with pytest.raises(KeyError):
        s.get("agent_router")
    with pytest.raises(KeyError):
        s.set("agent_router", "jev")


def test_the_answer_model_and_the_city_are_saved_without_the_spaces_around_them(conn):
    s = SettingsStore(conn)
    s.set("agent_model", " anthropic/claude-haiku-5.5 ")
    s.set("agent_city", "  New York ")
    assert s.get("agent_model") == "anthropic/claude-haiku-5.5"
    assert s.get("agent_city") == "New York"
    stored = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM settings")}
    assert stored == {"agent_model": '"anthropic/claude-haiku-5.5"', "agent_city": '"New York"'}


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("agent_model", "   "),
        ("agent_model", "openai/gpt 6"),  # a model id has no spaces
        ("agent_model", "m" * 101),
        ("cleanup_model", " "),
        ("cleanup_model", "openai/gpt 6"),
        ("cleanup_model", "m" * 101),
        ("agent_city", ""),
        ("agent_city", " \t\n"),
        ("agent_city", "c" * 101),
    ],
)
def test_a_blank_or_absurd_model_or_city_is_refused_and_not_saved(conn, key, value):
    s = SettingsStore(conn)
    with pytest.raises(ValueError, match=key):
        s.set(key, value)
    assert s.get(key) == DEFAULTS[key]


@pytest.mark.parametrize("key", ["agent_model", "cleanup_model", "stt_cloud_model", "agent_city"])
def test_a_model_or_city_that_is_not_text_is_a_type_error(conn, key):
    with pytest.raises(TypeError):
        SettingsStore(conn).set(key, None)


# --- favourite models ---------------------------------------------------------------------------

_NO_FAVOURITES = {"cleanup": [], "answer": [], "stt": []}


def test_nobody_has_favourites_at_first(conn):
    s = SettingsStore(conn)
    assert s.get("model_favorites") == _NO_FAVOURITES
    assert s.all()["model_favorites"] == _NO_FAVOURITES


def test_favourites_are_kept_per_role_in_order(conn):
    s = SettingsStore(conn)
    s.set("model_favorites", {"cleanup": ["a/b", "c/d"], "answer": ["e/f"]})
    assert s.get("model_favorites") == {"cleanup": ["a/b", "c/d"], "answer": ["e/f"], "stt": []}


def test_favourites_are_saved_across_stores(conn):
    SettingsStore(conn).set("model_favorites", {"stt": ["elevenlabs/scribe-v2"]})
    assert SettingsStore(conn).get("model_favorites")["stt"] == ["elevenlabs/scribe-v2"]


def test_a_favourite_listed_twice_is_kept_once(conn):
    s = SettingsStore(conn)
    s.set("model_favorites", {"cleanup": ["a/b", "c/d", "a/b"]})
    assert s.get("model_favorites")["cleanup"] == ["a/b", "c/d"]


def test_changing_what_get_returns_does_not_change_the_default(conn):
    s = SettingsStore(conn)
    s.get("model_favorites")["cleanup"].append("x/y")
    s.all()["model_favorites"]["stt"].append("x/y")
    assert SettingsStore(conn).get("model_favorites") == _NO_FAVOURITES


@pytest.mark.parametrize(
    "value",
    [
        {"voice": ["a/b"]},  # not a role
        {"cleanup": [f"m/{i}" for i in range(51)]},  # too many
        {"cleanup": ["a b"]},  # a model id has no spaces
        {"cleanup": [""]},
        {"cleanup": ["x" * 101]},
    ],
)
def test_favourites_that_are_not_valid_are_refused_and_not_saved(conn, value):
    s = SettingsStore(conn)
    with pytest.raises(ValueError):
        s.set("model_favorites", value)
    assert s.get("model_favorites") == _NO_FAVOURITES


@pytest.mark.parametrize(
    "value", ["a/b", ["a/b"], {"cleanup": "a/b"}, {"cleanup": [1]}, {"cleanup": None}, None]
)
def test_favourites_of_the_wrong_shape_are_a_type_error(conn, value):
    with pytest.raises(TypeError):
        SettingsStore(conn).set("model_favorites", value)


def test_exactly_fifty_favourites_are_fine(conn):
    s = SettingsStore(conn)
    s.set("model_favorites", {"answer": [f"m/{i}" for i in range(50)]})
    assert len(s.get("model_favorites")["answer"]) == 50


def test_a_saved_value_that_is_damaged_reads_as_the_default(conn):
    conn.execute("INSERT INTO settings (key, value) VALUES ('model_favorites', '[1, 2]')")
    conn.commit()
    s = SettingsStore(conn)
    assert s.get("model_favorites") == _NO_FAVOURITES
    assert s.all()["model_favorites"] == _NO_FAVOURITES


# --- the local speech model --------------------------------------------------------------------


def test_the_local_engine_is_qwen3_asr_until_another_is_chosen(conn):
    s = SettingsStore(conn)
    assert s.get("stt_local_model") == "qwen3-asr"
    assert s.all()["stt_local_model"] == "qwen3-asr"


def test_every_model_of_the_catalogue_can_be_the_local_engine(conn):
    from raphael_core.device.models import LOCAL_STT_MODELS

    s = SettingsStore(conn)
    for entry in LOCAL_STT_MODELS:
        s.set("stt_local_model", entry.name)
        assert s.get("stt_local_model") == entry.name


@pytest.mark.parametrize("value", ["silero-vad", "whisper-large", "", "Qwen3-ASR"])
def test_a_local_engine_that_is_not_in_the_catalogue_is_refused(conn, value):
    s = SettingsStore(conn)
    with pytest.raises(ValueError, match="stt_local_model"):
        s.set("stt_local_model", value)
    assert s.get("stt_local_model") == "qwen3-asr"


def test_the_local_engine_must_be_text(conn):
    with pytest.raises(TypeError):
        SettingsStore(conn).set("stt_local_model", 3)


def test_there_can_be_no_local_model_while_the_cloud_is_the_engine(conn):
    s = SettingsStore(conn)
    s.set("stt_local_model", None)
    assert s.get("stt_local_model") is None
    assert s.all()["stt_local_model"] is None
    s.set("stt_local_model", "sensevoice")
    assert s.get("stt_local_model") == "sensevoice"


def test_the_local_engine_needs_a_local_model(conn):
    s = SettingsStore(conn)
    s.set("stt_local_model", None)
    with pytest.raises(ValueError, match="stt_local_model"):
        s.set("stt_engine", "local")
    assert s.get("stt_engine") == "cloud"
    s.set("stt_local_model", "sensevoice")
    s.set("stt_engine", "local")
    with pytest.raises(ValueError, match="stt_local_model"):
        s.set("stt_local_model", None)
    assert s.get("stt_local_model") == "sensevoice"


ENABLED = ("web_search_enabled", "web_read_enabled", "vision_enabled", "pdf_enabled")


def test_the_switches_are_on_or_off_and_nothing_else(conn):
    settings = SettingsStore(conn)
    assert [settings.get(key) for key in ENABLED] == [True, True, True, True]
    for key in ENABLED:
        settings.set(key, not DEFAULTS[key])
        assert settings.get(key) is (not DEFAULTS[key])
        for bad in (1, 0, "true", None):
            with pytest.raises(TypeError):
                settings.set(key, bad)


def test_disconnected_clis_deduplicates_validates_and_repairs_damaged_values(conn):
    settings = SettingsStore(conn)
    assert settings.get("disconnected_clis") == []
    settings.set("disconnected_clis", ["codex", "gemini", "codex"])
    assert settings.get("disconnected_clis") == ["codex", "gemini"]
    assert settings.all()["disconnected_clis"] == ["codex", "gemini"]
    with pytest.raises(ValueError):
        settings.set("disconnected_clis", ["nope"])
    with pytest.raises(TypeError):
        settings.set("disconnected_clis", [1])
    conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('disconnected_clis', ?)", (json.dumps(["codex", "bad", 99, "codex"]),))
    assert settings.get("disconnected_clis") == ["codex"]
    assert settings.all()["disconnected_clis"] == ["codex"]
    conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('disconnected_clis', ?)", (json.dumps("not-a-list"),))
    assert settings.get("disconnected_clis") == []
    assert settings.all()["disconnected_clis"] == []


@pytest.mark.parametrize("enabled,key", [(True, True), (False, True), (True, False)])
def test_migration_preserves_only_implicit_connected_choices(conn, enabled, key):
    from raphael_core.brain.first_models import migrate
    from raphael_core.brain.secrets import MemoryKeyStore

    keys = MemoryKeyStore()
    if key:
        keys.set("synthetic")
    settings = SettingsStore(conn)
    settings.set("cleanup_model", "")
    migrate(conn, enabled, keys)
    assert settings.get("cleanup_model") == ""
    assert settings.get("agent_model") == ("openai/gpt-6-luna" if enabled and key else "")
    assert settings.get("stt_cloud_model") == ("elevenlabs/scribe-v2" if enabled and key else "")
    keys.set("later")
    settings.set("agent_model", "chosen")
    migrate(conn, True, keys)
    assert settings.get("agent_model") == "chosen"
    assert settings.chosen("stt_cloud_model") == (enabled and key)


def test_missing_feature_words_in_every_language():
    from raphael_core.agent.persona import phrase
    from raphael_core.ui_languages import LANGUAGES

    for language in LANGUAGES:
        for missing, unavailable in (("no_model", "auth"), ("stt_no_model", "stt_auth"),
                                     ("cleanup_no_model", "cleanup_auth")):
            words = [phrase(language, key) for key in (missing, unavailable, "no_key")]
            assert words[0] != words[1] and all(w and "openrouter" not in w.lower() for w in words)


def test_recommendations_use_catalogue_default_and_cheapest_fast_text_model():
    from raphael_core.brain.first_models import recommendations
    rows = [
        {"id": "image-only", "generation_only": True},
        {"id": "full", "is_default": True, "price_in": 0, "price_out": 0},
        {"id": "fast-a", "price_in": 1, "price_out": 2},
        {"id": "fast-b", "price_in": .5, "price_out": 1},
        {"id": "speech", "stt": True},
    ]
    assert recommendations(rows) == {"answer": "full", "quick": "fast-b", "cleanup": "fast-b", "stt": "speech"}
