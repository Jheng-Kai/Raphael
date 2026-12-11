from raphael_core.agent.cli.context import should_compact
from raphael_core.agent.history import AgentHistory
from raphael_core.brain.catalog import LLM, CatalogEntry, ModelPrice
from raphael_core.brain.model_ref import compacts_itself
from raphael_core.brain.windows import (DEFAULT_WINDOW, effective_window, known_window, remember,
                                        threshold_tokens, use_catalog)
from raphael_core.memory.conversation import _turn_tokens, plan_fold
from raphael_core.worker.context import ContextKeeper, reply_reserve


def listed(model, window):
    return CatalogEntry(id=model, kind=LLM, name=model, provider="Maker", price=ModelPrice(input_per_mtok=0.1, output_per_mtok=0.5),
                        variable_price=False, context_length=window, created_at_ms=None, capabilities=frozenset({"tool_calling"}))


def test_a_cli_model_uses_the_window_its_cli_reported_and_the_one_default_before_that():
    assert known_window("cli:claude:opus") is None
    assert effective_window("cli:claude:opus") == effective_window("cli:codex:gpt-unlisted") == DEFAULT_WINDOW
    remember("cli:claude:opus?effort=high", 1_000_000)
    assert effective_window("cli:claude:opus") == effective_window("cli:claude:opus?effort=low") == 1_000_000
    assert effective_window("cli:claude:sonnet") == DEFAULT_WINDOW


def test_an_api_model_reads_the_live_catalog_and_a_reported_window_comes_first():
    use_catalog(lambda: [listed("vendor/listed", 400_000)])
    assert effective_window("vendor/listed?effort=high") == 400_000
    assert known_window("vendor/unlisted") is None and effective_window("vendor/unlisted") == DEFAULT_WINDOW
    remember("vendor/listed", 90_000)
    assert effective_window("vendor/listed") == 90_000


def test_a_cli_model_reads_the_live_catalog_by_its_own_model_name_without_the_effort():
    use_catalog(lambda: [listed("google/gemini-4-neon", 1_048_576), listed("anthropic/claude-opus-5.5", 1_000_000),
                         listed("vendor/gemini-4-neon-pro", 2_000_000)])
    assert effective_window("cli:cursor:gemini-4-neon-xhigh") == effective_window("cli:cursor:gemini-4-neon?effort=low") == 1_048_576
    assert effective_window("cli:cursor:claude-opus-5-5") == 1_000_000
    assert effective_window("cli:gemini:gemini-4-neon-pro") == 2_000_000
    assert known_window("cli:cursor:mystery-high") is None
    assert effective_window("cli:cursor:mystery-high") == DEFAULT_WINDOW


def test_gemini_4_neon_in_antigravity_has_the_512k_window_antigravity_gives_it_and_the_api_keeps_its_own():
    use_catalog(lambda: [listed("google/gemini-4-neon", 1_048_576), listed("vendor/gemini-4-neon-pro", 2_000_000)])
    assert {effective_window(f"cli:gemini:gemini-4-neon-{effort}") for effort in ("low", "medium", "high", "xhigh")} == {524_288}
    assert effective_window("cli:gemini:gemini-4-neon?effort=low") == 524_288
    assert effective_window("google/gemini-4-neon") == effective_window("cli:cursor:gemini-4-neon-high") == 1_048_576
    assert effective_window("cli:gemini:gemini-4-neon-pro") == 2_000_000
    remember("cli:gemini:gemini-4-neon-high", 300_000)
    assert effective_window("cli:gemini:gemini-4-neon-high") == 300_000


def test_a_model_no_list_knows_reads_its_family_window_and_an_unknown_one_the_256k_default():
    use_catalog(lambda: [listed("vendor/other", 64_000)])
    assert DEFAULT_WINDOW == 256_000
    assert known_window("cli:gemini:gemini-unlisted-high") == 1_048_576
    assert known_window("@chatgpt:gpt-5.4-mini?effort=low") == 400_000
    assert known_window("cli:codex:gpt-5.4") == known_window("cli:codex:gpt-6.1-sol") == 1_050_000
    assert known_window("cli:cursor:claude-opus-5-5") == 1_000_000
    assert known_window("cli:cursor:claude-3-haiku") == 200_000
    assert known_window("cli:copilot:mystery") is None and effective_window("cli:copilot:mystery") == DEFAULT_WINDOW


def test_a_cli_that_summarizes_its_own_conversation_is_compacted_at_the_one_threshold_of_every_brain():
    for window in (200_000, 1_000_000):
        at = threshold_tokens(window)
        assert not should_compact({"tokens": at - 1}, "", "", window=window)
        assert should_compact({"tokens": at}, "", "", window=window)
    assert threshold_tokens(1_000_000) < 500_000
    assert compacts_itself("cli:claude:opus?effort=high") and compacts_itself("cli:codex:gpt-6.1-sol")
    assert not any(compacts_itself(model) for model in (
        "cli:gemini:gemini-4-neon", "cli:cursor:auto", "cli:copilot:gpt-5", "@chatgpt:gpt-5.5", "vendor/model", None))


def test_the_fold_the_in_turn_compaction_and_the_cli_reset_start_at_one_share_of_one_window(conn):
    model = "vendor/listed"
    use_catalog(lambda: [listed(model, 200_000)])
    window = effective_window(model)
    at = threshold_tokens(window)
    assert at == int((200_000 - reply_reserve(200_000)) * .75)
    assert threshold_tokens(1_000_000) == int((1_000_000 - reply_reserve(1_000_000)) * .50)

    assert ContextKeeper(window=known_window(model)).trigger == at

    assert not should_compact({"tokens": at - 1}, "", "", window=window)
    assert should_compact({"tokens": at}, "", "", window=window)

    history = AgentHistory(conn, lambda: 1000)
    for number in range(60):
        history.add(session_id="s", question=f"Question {number}", route="chat", prefix="", text="word " * 1_600,
                    detail=None, status="done")
    turns = history.after(0)
    base = sum(_turn_tokens(turn) for turn in turns)
    assert base < at
    assert plan_fold(turns, set(), context_window=window, threshold_cap=0, summary_tokens=at - base - 1) is None
    assert plan_fold(turns, set(), context_window=window, threshold_cap=0, summary_tokens=at - base) is not None
