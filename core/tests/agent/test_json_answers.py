from dataclasses import replace

import pytest

from .test_narration import chat, typed
from .test_service import make_rig


CONFIG = '```json\n{"project":"alpha","count":3}\n```'


async def configuration(rig, answer):
    rig.client.chats = [replace(chat(answer), finish_reason="stop"), chat("The configuration is ready.")]
    result = await typed(rig, "Return only the JSON code block with the project and count.")
    assert (result["text"], len(rig.client.chat_calls)) == (answer, 1)


async def test_standalone_configuration_survives(make_rig):
    await configuration(make_rig(), CONFIG)


async def test_introduced_configuration_survives(make_rig):
    await configuration(make_rig(), "Here is the configuration.\n" + CONFIG)


@pytest.mark.parametrize("answer", [
    '{"project":"alpha","count":3}', '[{"count":1},{"count":2}]',
    '```json\n[{"text":"Example"}]\n```', '```json\n{"text":"Example","id":3}\n```',
    '{"messages":[{"role":"user","content":"Hi"}]}',
])
async def test_json_data_is_a_complete_answer(make_rig, answer):
    await configuration(make_rig(), answer)


@pytest.mark.parametrize("empty", ['{}', '[]', '```json\n[]\n```', '{"text":" "}', '{"messages":[]}', '{"thinking":"Checking."}',
                                   '{"reasoning":"Hidden."}', '[{"thinking":"Hidden."}]',
                                   '{"messages":[],"extra":"metadata"}',
                                   '```json\n{"progress":"Working.","messages":[""]}\n```'])
async def test_empty_reply_fields_still_request_a_final_report(make_rig, empty):
    rig = make_rig()
    rig.client.chats = [chat("", ("local_time", {})), chat(empty), chat("Finished.")]
    assert (await typed(rig))["text"] == "Finished."
    assert len(rig.client.chat_calls) == 3 and rig.client.chat_calls[2]["tools"] == []
