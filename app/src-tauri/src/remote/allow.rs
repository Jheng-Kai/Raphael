use crate::commands::{TYPED_MAX_ATTACHMENTS, TYPED_MAX_CHARS, is_question_id, is_session_id};
use raphael_link::{Error, Request, Result};
use serde_json::Value;

static PLACES: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "../../../../core/src/raphael_core/phone_settings.json"
    ))
    .expect("setting places")
});

fn fields(value: &Value, names: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|map| map.keys().all(|key| names.contains(&key.as_str())))
}

fn number(value: &Value) -> bool {
    value.as_u64().is_some_and(|v| v <= i64::MAX as u64)
}

fn positive(value: &Value) -> bool {
    number(value) && value != 0
}

fn exchange_ids(value: &Value) -> bool {
    value
        .as_array()
        .is_some_and(|ids| (1..=30).contains(&ids.len()) && ids.iter().all(positive))
}

fn secret_id(value: &Value) -> bool {
    value.as_str().is_some_and(|id| {
        id.len() == 16
            && id
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    })
}

fn attachment(name: &Value, mime: &Value) -> bool {
    name.as_str().is_some_and(|v| {
        !v.trim().is_empty()
            && v.chars().count() <= 120
            && !v.contains(['/', '\\', ':'])
            && !v.chars().any(char::is_control)
    }) && mime
        .as_str()
        .is_some_and(|v| !v.chars().any(char::is_control))
}
fn token(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}
fn page_id(value: &Value) -> bool {
    value.as_str().is_some_and(|s| {
        s.len() == 32
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    })
}
fn page_place(p: &Value) -> bool {
    match (
        p.get("chat_id"),
        p.get("member_id"),
        p.get("conversation_id"),
    ) {
        (None, None, None) => true,
        (Some(chat), Some(member), Some(conversation)) => {
            token(chat) && number(member) && number(conversation)
        }
        _ => false,
    }
}
fn stored(value: &Value) -> bool {
    value
        .as_str()
        .and_then(|id| id.split_once('.'))
        .is_some_and(|(id, ext)| {
            id.len() == 32
                && id.bytes().all(|b| b.is_ascii_hexdigit())
                && (1..=12).contains(&ext.len())
                && ext.bytes().all(|b| b.is_ascii_alphanumeric())
        })
}
fn upload(p: &Value) -> bool {
    match p["action"].as_str() {
        Some("begin") => {
            fields(p, &["action", "name", "mime", "size"])
                && attachment(&p["name"], &p["mime"])
                && p["size"].as_u64().is_some_and(|v| {
                    v > 0
                        && v <= if p["mime"]
                            .as_str()
                            .is_some_and(|mime| mime.to_ascii_lowercase().starts_with("video/"))
                        {
                            1024 * 1024 * 1024
                        } else {
                            250 * 1024 * 1024
                        }
                })
        }
        Some("append") => {
            fields(p, &["action", "token", "offset", "data"])
                && token(&p["token"])
                && number(&p["offset"])
                && p["data"].as_str().is_some_and(|s| s.len() <= 1_398_104)
        }
        Some("finish" | "abort") => fields(p, &["action", "token"]) && token(&p["token"]),
        _ => false,
    }
}
fn answer(value: &Value) -> bool {
    let line = |v: &Value| {
        v.as_str()
            .is_some_and(|s| (1..=4000).contains(&s.chars().count()))
    };
    line(value)
        || value
            .as_array()
            .is_some_and(|items| (1..=5).contains(&items.len()) && items.iter().all(line))
}

fn attachments(p: &Value) -> bool {
    p.get("attachments").is_none_or(|v| {
        v.as_array().is_some_and(|items| {
            items.len() <= TYPED_MAX_ATTACHMENTS
                && items.iter().all(|item| {
                    fields(item, &["stored_id", "name", "mime", "data", "size"])
                        && item.get("size").is_none_or(number)
                        && stored(&item["stored_id"])
                        && attachment(&item["name"], &item["mime"])
                        && item["data"] == ""
                })
        })
    })
}

fn line(v: &Value) -> bool {
    v.as_str().is_some_and(|s| !s.trim().is_empty())
}

fn schedule(p: &Value) -> bool {
    let Some(map) = p.as_object() else {
        return false;
    };
    matches!(
        p["kind"].as_str(),
        Some("daily" | "once" | "weekly" | "weekdays" | "monthly" | "every")
    ) && map.iter().all(|(k, v)| match k.as_str() {
        "kind" | "time" | "timezone" | "from" | "to" | "start_date" | "until" => v.is_string(),
        "hours" | "minutes" | "day" | "max_runs" => number(v),
        "days" => v.as_array().is_some_and(|days| days.iter().all(number)),
        _ => false,
    })
}

fn recording(p: &Value) -> bool {
    match p["action"].as_str() {
        Some("begin") => {
            fields(p, &["action", "format", "sample_rate", "channels"])
                && p["format"] == "pcm_s16le"
                && p["sample_rate"] == 16000
                && p["channels"] == 1
        }
        Some("finish") => {
            fields(p, &["action", "token", "size"])
                && token(&p["token"])
                && p["size"]
                    .as_u64()
                    .is_some_and(|size| size > 0 && size <= 20 * 1024 * 1024 && size % 2 == 0)
        }
        Some("append") => upload(p),
        Some("cancel" | "status") => fields(p, &["action", "token"]) && token(&p["token"]),
        _ => false,
    }
}

fn viewer_input(p: &Value) -> bool {
    let point = || number(&p["x"]) && number(&p["y"]);
    match p["kind"].as_str() {
        Some("move") => fields(p, &["target", "version", "kind", "x", "y"]) && point(),
        Some("click" | "down" | "up") => {
            fields(p, &["target", "version", "kind", "x", "y", "button"])
                && point()
                && matches!(p["button"].as_str(), Some("left" | "middle" | "right"))
        }
        Some("scroll") => {
            fields(p, &["target", "version", "kind", "x", "y", "dx", "dy"])
                && point()
                && ["dx", "dy"]
                    .iter()
                    .all(|k| p[*k].as_i64().is_some_and(|v| (-1..=1).contains(&v)))
                && (p["dx"] != 0 || p["dy"] != 0)
        }
        Some("key") => {
            fields(p, &["target", "version", "kind", "key", "pressed"])
                && p["pressed"].is_boolean()
                && p["key"].as_str().is_some_and(|k| {
                    !k.is_empty()
                        && k.len() <= 64
                        && k.is_ascii()
                        && !k.chars().any(char::is_control)
                })
        }
        Some("text" | "paste") => {
            fields(p, &["target", "version", "kind", "text"])
                && p["text"]
                    .as_str()
                    .is_some_and(|v| (1..=8192).contains(&v.chars().count()))
        }
        _ => false,
    }
}

fn message(p: &Value, extra: &[&str]) -> bool {
    let mut names = vec![
        "member_id",
        "conversation_id",
        "chat_id",
        "turn_id",
        "revision",
    ];
    names.extend_from_slice(extra);
    fields(p, &names)
        && number(&p["member_id"])
        && number(&p["conversation_id"])
        && p["conversation_id"] != 0
        && number(&p["turn_id"])
        && p["turn_id"] != 0
        && p.get("chat_id").is_none_or(token)
        && p["revision"]
            .as_str()
            .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn responder(value: &Value) -> bool {
    value.as_str().is_some_and(|s| {
        matches!(s, "auto" | "everyone")
            || s.strip_prefix("member:").is_some_and(|id| {
                !id.is_empty()
                    && id.bytes().all(|c| c.is_ascii_digit())
                    && id.parse::<i64>().is_ok()
            })
    })
}

fn roles(value: &Value) -> bool {
    value.as_object().is_some_and(|roles| {
        roles.values().filter(|role| *role == "moderator").count() <= 1
            && roles.iter().all(|(id, role)| {
                !id.is_empty()
                    && id.bytes().all(|c| c.is_ascii_digit())
                    && id.parse::<i64>().is_ok()
                    && matches!(
                        role.as_str(),
                        Some("pro" | "con" | "participant" | "moderator")
                    )
            })
    })
}

fn retained(value: &Value) -> bool {
    value.as_array().is_some_and(|files| {
        files.len() <= TYPED_MAX_ATTACHMENTS
            && files
                .iter()
                .all(|i| i.as_u64().is_some_and(|n| n < TYPED_MAX_ATTACHMENTS as u64))
            && files.windows(2).all(|w| w[0].as_u64() < w[1].as_u64())
    })
}

pub fn check(request: &Request) -> Result<()> {
    let p = &request.params;
    let id = || p["id"].as_str().is_some_and(is_question_id);
    let digest = || {
        p["digest"]
            .as_str()
            .is_some_and(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()))
    };
    let private = || number(&p["member_id"]) && number(&p["conversation_id"]);
    let quote = || {
        p.get("quote").is_none_or(|q| {
            fields(q, &["text", "author"]) && crate::commands::typed_quote(Some(q.clone())).is_ok()
        })
    };
    let thread = || p.get("conversation_id").is_none_or(number);
    let room = || number(&p["room_id"]) && p.get("thread_id").is_none_or(number);
    let members = |v: &Value| {
        v.as_array()
            .is_some_and(|ids| ids.len() >= 2 && ids.iter().all(number))
    };
    let reaction = || p["active"].is_boolean() && line(&p["emoji"]);
    let request_id = || p["request_id"].as_str().is_some_and(is_question_id);
    let target = || token(&p["target"]) && number(&p["version"]) && p["version"] != 0;
    let ok = match request.method.as_str() {
        "viewer.control" => {
            fields(p, &["target", "version", "held"]) && target() && p["held"].is_boolean()
        }
        "viewer.input" => target() && viewer_input(p),
        "viewer.open" => {
            fields(p, &["member_id", "conversation_id"])
                && number(&p["member_id"])
                && number(&p["conversation_id"])
                && p["conversation_id"] != 0
        }
        "viewer.renew" | "viewer.close" => fields(p, &["target", "version"]) && target(),
        "members.models" => fields(p, &["member_id"]) && number(&p["member_id"]),
        "members.set_model" => {
            fields(p, &["member_id", "model"]) && number(&p["member_id"]) && line(&p["model"])
        }
        "members.set_fast" => {
            fields(p, &["member_id", "fast"]) && number(&p["member_id"]) && p["fast"].is_boolean()
        }
        "usage.allowances" => {
            fields(p, &["refresh"]) && p.get("refresh").is_none_or(Value::is_boolean)
        }
        "settings.get" | "proactive.overview" => fields(p, &[]),
        "proactive.proposal_start" | "proactive.proposal_skip" | "proactive.proposal_dismiss" => {
            fields(p, &["id"]) && number(&p["id"])
        }
        "proactive.proposal_like" => {
            fields(p, &["id", "liked"]) && number(&p["id"]) && p["liked"].is_boolean()
        }
        "proactive.task" | "proactive.task_finish" => {
            fields(p, &["task_id"]) && number(&p["task_id"])
        }
        "proactive.step_answer" => {
            fields(p, &["task_id", "step_id", "approved"])
                && number(&p["task_id"])
                && number(&p["step_id"])
                && p["approved"].is_boolean()
        }
        "proactive.step_assign" => {
            fields(p, &["task_id", "step_id", "member_id"])
                && number(&p["task_id"])
                && number(&p["step_id"])
                && number(&p["member_id"])
        }
        "settings.set" => {
            fields(p, &["key", "value"])
                && p.get("value").is_some()
                && p["key"]
                    .as_str()
                    .is_some_and(|key| PLACES["core"][key] == "shared")
        }
        "voice.transcribe" => recording(p),
        "messages.search" => {
            fields(p, &["query", "offset"])
                && line(&p["query"])
                && p.get("offset").is_none_or(number)
        }
        "cache.removed" => {
            fields(
                p,
                &[
                    "member_ids",
                    "conversation_ids",
                    "room_ids",
                    "thread_ids",
                    "turn_ids",
                    "message_ids",
                ],
            ) && p.as_object().is_some_and(|map| {
                !map.is_empty()
                    && map.values().all(|v| {
                        v.as_array()
                            .is_some_and(|ids| ids.len() <= 50 && ids.iter().all(number))
                    })
            })
        }
        "rooms.create" => {
            fields(
                p,
                &[
                    "name",
                    "member_ids",
                    "request_id",
                    "group_id",
                    "default_responder",
                ],
            ) && request_id()
                && p.get("group_id").is_none_or(|id| number(id) && id != 0)
                && p.get("default_responder").is_none_or(responder)
                && p.get("name").is_none_or(Value::is_string)
                && members(&p["member_ids"])
        }
        "rooms.update" => {
            room()
                && ((fields(p, &["room_id", "name", "member_ids", "default_responder"])
                    && p.as_object().is_some_and(|m| m.len() > 1)
                    && p.get("name").is_none_or(line)
                    && p.get("default_responder").is_none_or(responder)
                    && p.get("member_ids").is_none_or(members))
                    || (fields(p, &["room_id", "roles"]) && roles(&p["roles"]))
                    || (fields(p, &["room_id", "pinned"]) && p["pinned"].is_boolean())
                    || (fields(p, &["room_id", "hidden"]) && p["hidden"].is_boolean())
                    || (fields(p, &["room_id", "unread"]) && p["unread"] == true)
                    || (fields(p, &["room_id", "read", "read_through"])
                        && p["read"] == true
                        && p.get("read_through").is_none_or(number)))
        }
        "rooms.report_file" => {
            fields(
                p,
                &[
                    "room_id",
                    "thread_id",
                    "message_id",
                    "id",
                    "offset",
                    "length",
                ],
            ) && ["room_id", "thread_id", "message_id"]
                .iter()
                .all(|k| number(&p[*k]) && p[*k] != 0)
                && p["id"].as_str().is_some_and(|s| {
                    s.len() == 64
                        && s.bytes()
                            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                })
                && number(&p["offset"])
                && p["length"]
                    .as_u64()
                    .is_some_and(|size| (1..=8388608).contains(&size))
        }
        "rooms.messages" => {
            fields(p, &["room_id", "thread_id", "before", "around_id"])
                && room()
                && p.get("before").is_none_or(number)
                && p.get("around_id")
                    .is_none_or(|n| number(n) && p.get("before").is_none())
        }
        "rooms.thread_open" => {
            fields(p, &["room_id", "message_id"]) && room() && number(&p["message_id"])
        }
        "rooms.stop" => fields(p, &["room_id", "thread_id"]) && room(),
        "rooms.react" => {
            fields(p, &["room_id", "message_id", "emoji", "active"])
                && room()
                && number(&p["message_id"])
                && reaction()
        }
        "rooms.send" => {
            fields(
                p,
                &[
                    "room_id",
                    "thread_id",
                    "request_id",
                    "text",
                    "attachments",
                    "reply_to",
                    "quote",
                ],
            ) && room()
                && request_id()
                && attachments(p)
                && p["text"]
                    .as_str()
                    .is_some_and(|s| s.chars().count() <= 10000)
                && p.get("reply_to").is_none_or(number)
                && p.get("quote").is_none_or(|q| {
                    p.get("reply_to").is_none()
                        && fields(q, &["message_id", "text", "author"])
                        && number(&q["message_id"])
                        && crate::commands::typed_quote(Some(q.clone())).is_ok()
                })
        }
        "agent.react" => {
            fields(
                p,
                &[
                    "member_id",
                    "conversation_id",
                    "turn_id",
                    "message_key",
                    "emoji",
                    "active",
                ],
            ) && number(&p["member_id"])
                && thread()
                && number(&p["turn_id"])
                && reaction()
                && p["message_key"]
                    .as_str()
                    .is_some_and(|k| matches!(k, "reply" | "owner") || k.parse::<u64>().is_ok())
        }
        "members.create" | "members.update" => {
            let create = request.method == "members.create";
            (if create {
                fields(p, &["name", "role", "avatar"]) && line(&p["name"])
            } else {
                fields(
                    p,
                    &[
                        "id",
                        "name",
                        "role",
                        "avatar",
                        "pinned",
                        "hidden",
                        "instructions",
                    ],
                ) && p.get("instructions").is_none_or(Value::is_string)
                    && number(&p["id"])
                    && p.as_object().is_some_and(|m| m.len() > 1)
            }) && p.get("name").is_none_or(line)
                && p.get("role").is_none_or(Value::is_string)
                && p.get("avatar").is_none_or(|v| {
                    v.as_str().is_some_and(|s| {
                        s.is_empty()
                            || s.starts_with("slime:")
                                && s.bytes()
                                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'-'))
                    })
                })
                && ["hidden", "pinned"]
                    .iter()
                    .all(|k| p.get(k).is_none_or(Value::is_boolean))
        }
        "members.set_avatar" => {
            fields(p, &["id", "stored_id"]) && number(&p["id"]) && stored(&p["stored_id"])
        }
        "members.unread" | "routines.run" => fields(p, &["id"]) && number(&p["id"]),
        "members.library" => {
            fields(p, &["member_id", "limit", "offset", "pages"])
                && p.get("pages").is_none_or(Value::is_boolean)
                && p.get("offset").is_none_or(number)
                && number(&p["member_id"])
                && p.get("limit")
                    .is_none_or(|n| n.as_u64().is_some_and(|v| (1..=100).contains(&v)))
        }
        "exchanges.read" => {
            (fields(p, &["member_id", "conversation_id", "turn_ids"])
                && number(&p["member_id"])
                && positive(&p["conversation_id"])
                && exchange_ids(&p["turn_ids"]))
                || (fields(p, &["room_id", "thread_id", "task_ids"])
                    && positive(&p["room_id"])
                    && p.get("thread_id").is_none_or(positive)
                    && exchange_ids(&p["task_ids"]))
        }
        "secrets.save" => {
            fields(p, &["id", "value"])
                && secret_id(&p["id"])
                && p["value"]
                    .as_str()
                    .is_some_and(|s| (1..=8192).contains(&s.chars().count()))
        }
        "secrets.resume" | "secrets.close" | "secrets.guide" => {
            fields(p, &["id"]) && secret_id(&p["id"])
        }
        "pages.read" => {
            fields(
                p,
                &[
                    "id",
                    "theme",
                    "offset",
                    "length",
                    "member_id",
                    "conversation_id",
                    "chat_id",
                ],
            ) && page_id(&p["id"])
                && matches!(p["theme"].as_str(), Some("light" | "dark"))
                && p.get("offset").is_none_or(number)
                && p.get("length").is_none_or(|v| number(v) && *v != 0)
                && page_place(p)
        }
        "pages.state" => {
            fields(
                p,
                &["id", "state", "member_id", "conversation_id", "chat_id"],
            ) && page_id(&p["id"])
                && p["state"].is_object()
                && page_place(p)
        }
        "members.library_file" => {
            fields(p, &["member_id", "id", "offset", "length"])
                && number(&p["member_id"])
                && p["id"].as_str().is_some_and(|key| {
                    key.strip_prefix("delivered-file:")
                        .is_some_and(|s| token(&Value::from(s)))
                        || key
                            .strip_prefix("attachment:")
                            .is_some_and(|s| stored(&Value::from(s)))
                })
                && number(&p["offset"])
                && number(&p["length"])
                && p["length"] != 0
        }
        "routines.create" | "routines.update" => {
            (if request.method == "routines.create" {
                fields(p, &["member_id", "title", "prompt", "schedule", "enabled"])
                    && number(&p["member_id"])
                    && line(&p["title"])
                    && line(&p["prompt"])
                    && p.get("schedule").is_some()
            } else {
                fields(p, &["id", "title", "prompt", "schedule", "enabled"])
                    && number(&p["id"])
                    && p.as_object().is_some_and(|m| m.len() > 1)
            }) && p.get("title").is_none_or(line)
                && p.get("prompt").is_none_or(line)
                && p.get("schedule").is_none_or(schedule)
                && p.get("enabled").is_none_or(Value::is_boolean)
        }
        "rooms.list" | "members.list" | "background.waiting.list" | "agent_question_open" => {
            fields(p, &[])
        }
        "members.picture" => {
            fields(p, &["id", "kind"])
                && number(&p["id"])
                && matches!(p["kind"].as_str(), Some("avatar" | "cover"))
        }
        "members.read" => fields(p, &["id", "conversation_id"]) && number(&p["id"]) && thread(),
        "members.skills.list" | "routines.list" | "conversations.list" => {
            fields(p, &["member_id"]) && number(&p["member_id"])
        }
        "agent.history.subagent" => {
            fields(p, &["member_id", "conversation_id", "turn_id", "work_ref"])
                && number(&p["member_id"])
                && number(&p["conversation_id"])
                && p["conversation_id"] != 0
                && number(&p["turn_id"])
                && p["turn_id"] != 0
                && p["work_ref"]
                    .as_str()
                    .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        }
        "composer.history" => {
            (fields(p, &["member_id"]) && number(&p["member_id"]))
                || (fields(p, &["room_id"]) && number(&p["room_id"]) && p["room_id"] != 0)
        }
        "messages.suggest" => message(p, &[]),
        "messages.control" => {
            message(p, &["action"])
                && matches!(
                    p["action"].as_str(),
                    Some("take_back" | "send_now" | "stop")
                )
        }
        "messages.revise" => {
            request_id()
                && match p["action"].as_str() {
                    Some("edit") => {
                        message(p, &["action", "request_id", "text", "keep"])
                            && p.get("keep").is_none_or(retained)
                            && p["text"].as_str().is_some_and(|s| {
                                s.chars().count()
                                    <= if p.get("chat_id").is_some() {
                                        16000
                                    } else {
                                        TYPED_MAX_CHARS
                                    }
                            })
                    }
                    Some("regenerate" | "continue") => message(p, &["action", "request_id"]),
                    _ => false,
                }
        }
        "agent.history.side.list" => fields(p, &["member_id", "conversation_id"]) && private(),
        "agent.history.side.read" => {
            fields(p, &["member_id", "conversation_id", "chat_id"])
                && private()
                && token(&p["chat_id"])
        }
        "agent.history.side.ask" => {
            fields(
                p,
                &[
                    "member_id",
                    "conversation_id",
                    "chat_id",
                    "question",
                    "quote",
                    "request_id",
                    "attachments",
                ],
            ) && private()
                && attachments(p)
                && p.get("chat_id").is_none_or(token)
                && request_id()
                && quote()
                && p["question"].as_str().is_some_and(|s| {
                    s.chars().count() <= 16000
                        && (!s.trim().is_empty()
                            || p["attachments"]
                                .as_array()
                                .is_some_and(|items| !items.is_empty()))
                })
        }
        "agent.history.list" => {
            fields(
                p,
                &[
                    "member_id",
                    "conversation_id",
                    "before_id",
                    "limit",
                    "after_id",
                    "around_id",
                    "turn_ids",
                ],
            ) && number(&p["member_id"])
                && thread()
                && p.get("before_id").is_none_or(number)
                && p.get("around_id").is_none_or(|id| {
                    number(id) && p.get("before_id").is_none() && p.get("after_id").is_none()
                })
                && p.get("after_id")
                    .is_none_or(|n| number(n) && p.get("before_id").is_none())
                && p.get("turn_ids").is_none_or(|v| {
                    p.get("after_id").is_some()
                        && v.as_array().is_some_and(|ids| {
                            ids.len() <= 50 && ids.iter().all(|n| number(n) && n != 0)
                        })
                })
                && p.get("limit")
                    .is_none_or(|n| n.as_u64().is_some_and(|n| (1..=200).contains(&n)))
        }
        "agent.history.stop" => {
            fields(p, &["member_id", "session_id", "turn_id"])
                && number(&p["member_id"])
                && number(&p["turn_id"])
                && p["session_id"].as_str().is_some_and(is_session_id)
        }
        "attachments.upload" => upload(p),
        "attachments.info" => fields(p, &["id"]) && stored(&p["id"]),
        "attachments.get" => {
            stored(&p["id"])
                && (fields(p, &["id"])
                    || ((fields(p, &["id", "offset", "length"])
                        || (fields(
                            p,
                            &[
                                "id",
                                "offset",
                                "length",
                                "member_id",
                                "conversation_id",
                                "chat_id",
                            ],
                        ) && private()
                            && token(&p["chat_id"])))
                        && number(&p["offset"])
                        && number(&p["length"])
                        && p["length"] != 0))
        }
        "owner_questions.answer" => {
            id() && ((fields(p, &["id", "answer"]) && answer(&p["answer"]))
                || (fields(p, &["id", "skip"]) && p["skip"] == true))
        }
        "integrations.draft_send" | "integrations.draft_discard" => {
            fields(p, &["id", "digest"]) && id() && digest()
        }
        "background.answer" => {
            fields(p, &["task_id", "question_id", "approved", "digest"])
                && digest()
                && number(&p["task_id"])
                && p["question_id"].as_str().is_some_and(is_question_id)
                && p["approved"].is_boolean()
        }
        "agent_question_answer" => {
            fields(p, &["id", "approved", "digest"])
                && digest()
                && id()
                && p["approved"].is_boolean()
        }
        "agent_ask_text" => {
            fields(
                p,
                &[
                    "text",
                    "request_id",
                    "attachments",
                    "quote",
                    "member_id",
                    "conversation_id",
                ],
            ) && number(&p["member_id"])
                && thread()
                && quote()
                && request_id()
                && p["text"]
                    .as_str()
                    .is_some_and(|s| s.chars().count() <= TYPED_MAX_CHARS)
                && attachments(p)
        }
        _ => return Err(Error::Unauthorized),
    };
    ok.then_some(()).ok_or(Error::Invalid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn every_window_setting_has_one_local_place() {
        let settings =
            serde_json::to_value(crate::device_settings::DeviceSettings::default()).unwrap();
        let places = PLACES["window"].as_object().unwrap();
        assert_eq!(places.len(), settings.as_object().unwrap().len());
        for (key, place) in places {
            assert!(settings.get(key).is_some(), "{key}");
            assert!(matches!(place.as_str(), Some("computer" | "device")));
        }
        for (key, place) in PLACES["core"].as_object().unwrap() {
            assert_eq!(
                check(&Request {
                    method: "settings.set".into(),
                    params: json!({"key":key,"value":false})
                })
                .is_ok(),
                place == "shared",
                "{key}"
            );
        }
    }

    #[test]
    fn exact_names_and_closed_parameters() {
        let request = |method: &str, params| {
            check(&Request {
                method: method.into(),
                params,
            })
        };
        assert_eq!(
            request("agent.history.clear", json!({})),
            Err(Error::Unauthorized)
        );
        for method in [
            "members.delete",
            "proactive.task_delete",
            "proactive.builtin_set",
            "agent.history.side.delete",
            "agent.history.side.stop",
            "agent.history.send_now",
            "routines.delete",
            "rooms.delete",
            "dictation.start",
            "computer.viewer_open",
        ] {
            assert_eq!(request(method, json!({})), Err(Error::Unauthorized));
        }
        assert_eq!(request("members.list", json!({})), Ok(()));
        for method in ["remote.read", "remote.write", "remote.call"] {
            assert!(!crate::commands::is_allowed_method(method));
        }
    }

    #[test]
    fn exchanges_and_secret_cards_take_only_the_displayed_identifiers() {
        let request = |method: &str, params| {
            check(&Request {
                method: method.into(),
                params,
            })
        };
        let id = "a".repeat(16);
        for method in [
            "secrets.save",
            "secrets.resume",
            "secrets.close",
            "secrets.guide",
        ] {
            let mut params = json!({"id":id});
            if method == "secrets.save" {
                params["value"] = json!("\u{1f30a}".repeat(8192));
            }
            assert_eq!(request(method, params.clone()), Ok(()));
            for invalid in [
                json!(1),
                json!("abc"),
                json!("g".repeat(16)),
                json!("A".repeat(16)),
            ] {
                params["id"] = invalid;
                assert_eq!(request(method, params.clone()), Err(Error::Invalid));
            }
            assert_eq!(
                request(method, json!({"id":id,"value":"","name":"Maps"})),
                Err(Error::Invalid)
            );
            if method != "secrets.save" {
                assert_eq!(
                    request(method, json!({"id":id,"value":"extra"})),
                    Err(Error::Invalid)
                );
            }
        }
        for value in [
            json!(""),
            json!("a".repeat(8193)),
            json!(false),
            json!({"username":"Sam"}),
        ] {
            assert_eq!(
                request("secrets.save", json!({"id":id,"value":value})),
                Err(Error::Invalid)
            );
        }
        for method in [
            "integrations.card_save",
            "integrations.card_close",
            "integrations.card_resume",
            "connectors.toolkit",
        ] {
            assert_eq!(request(method, json!({"id":id})), Err(Error::Unauthorized));
        }
        for (mut place, field) in [
            (json!({"member_id":0,"conversation_id":1}), "turn_ids"),
            (json!({"room_id":1}), "task_ids"),
        ] {
            place[field] = json!((1..=30).collect::<Vec<_>>());
            assert_eq!(request("exchanges.read", place.clone()), Ok(()));
            for bad in [
                json!([]),
                json!([0]),
                json!([-1]),
                json!([true]),
                json!(1),
                json!([1, "2"]),
                json!(vec![1; 31]),
            ] {
                place[field] = bad;
                assert_eq!(
                    request("exchanges.read", place.clone()),
                    Err(Error::Invalid)
                );
            }
        }
        for params in [
            json!({"room_id":1,"thread_id":0,"task_ids":[1]}),
            json!({"room_id":1,"turn_ids":[1]}),
            json!({"room_id":1,"member_id":0,"task_ids":[1]}),
            json!({"conversation_id":1,"turn_ids":[1]}),
            json!({"member_id":0,"conversation_id":0,"turn_ids":[1]}),
            json!({"member_id":0,"conversation_id":1,"task_ids":[1]}),
        ] {
            assert_eq!(request("exchanges.read", params), Err(Error::Invalid));
        }
    }

    #[test]
    fn pages_are_read_and_their_state_kept_and_nothing_else_of_them_passes() {
        let request = |method: &str, params| {
            check(&Request {
                method: method.into(),
                params,
            })
        };
        let id = "Ab_-".repeat(8);
        let chat = "8".repeat(32);
        for params in [
            json!({"id":id,"theme":"light"}),
            json!({"id":id,"theme":"dark","offset":0,"length":1}),
            json!({"id":id,"theme":"dark","member_id":0,"conversation_id":3,"chat_id":chat}),
        ] {
            assert_eq!(request("pages.read", params), Ok(()));
        }
        assert_eq!(
            request("pages.state", json!({"id":id,"state":{"custom":1}})),
            Ok(())
        );
        for params in [
            json!({"id":id}),
            json!({"id":id,"theme":"sepia"}),
            json!({"id":"short","theme":"light"}),
            json!({"id":id,"theme":"light","length":0}),
            json!({"id":id,"theme":"light","chat_id":chat}),
            json!({"id":id,"theme":"light","html":"x"}),
        ] {
            assert_eq!(request("pages.read", params), Err(Error::Invalid));
        }
        for params in [json!({"id":id}), json!({"id":id,"state":"text"})] {
            assert_eq!(request("pages.state", params), Err(Error::Invalid));
        }
        for method in [
            "pages.open",
            "pages.file_frame",
            "pages.video_base",
            "pages.viewing",
            "pages.tool_call",
            "pages.export",
        ] {
            assert_eq!(request(method, json!({"id":id})), Err(Error::Unauthorized));
        }
        assert_eq!(
            request("members.library", json!({"member_id":0,"pages":true})),
            Ok(())
        );
        assert_eq!(
            request("members.library", json!({"member_id":0,"pages":1})),
            Err(Error::Invalid)
        );
    }

    #[test]
    fn usage_and_fast_mode_take_only_their_own_fields() {
        let request = |method: &str, params| {
            check(&Request {
                method: method.into(),
                params,
            })
        };
        for params in [json!({}), json!({"refresh":true}), json!({"refresh":false})] {
            assert_eq!(request("usage.allowances", params), Ok(()));
        }
        for params in [
            json!({"refresh":"true"}),
            json!({"refresh":null}),
            json!({"provider":"codex"}),
        ] {
            assert_eq!(request("usage.allowances", params), Err(Error::Invalid));
        }
        assert_eq!(
            request("members.set_fast", json!({"member_id":0,"fast":true})),
            Ok(())
        );
        for params in [
            json!({"member_id":7}),
            json!({"member_id":7,"fast":1}),
            json!({"member_id":"7","fast":true}),
            json!({"member_id":-1,"fast":true}),
            json!({"member_id":7,"fast":true,"model":"x"}),
            json!({"fast":true}),
        ] {
            assert_eq!(request("members.set_fast", params), Err(Error::Invalid));
        }
        for method in ["status.get", "usage.analytics", "chatgpt.status"] {
            assert_eq!(request(method, json!({})), Err(Error::Unauthorized));
        }
        assert_eq!(
            request("settings.set", json!({"key":"fast_members","value":[]})),
            Err(Error::Invalid)
        );
    }

    #[test]
    fn changes_are_scoped_to_the_selected_revision() {
        for example in [
            include_str!("../../link/contract/messages.control.json"),
            include_str!("../../link/contract/messages.revise.json"),
            include_str!("../../link/contract/messages.suggest.json"),
            include_str!("../../link/contract/rooms.report_file.json"),
            include_str!("../../link/contract/agent.history.subagent.json"),
            include_str!("../../link/contract/composer.history.json"),
            include_str!("../../link/contract/rooms.create.json"),
            include_str!("../../link/contract/rooms.update.json"),
            include_str!("../../link/contract/agent.history.side.ask.json"),
            include_str!("../../link/contract/attachments.get.json"),
        ] {
            let wire: Value = serde_json::from_str(example).unwrap();
            let method = wire["method"].as_str().unwrap();
            let request = |params| {
                check(&Request {
                    method: method.into(),
                    params,
                })
            };
            for item in
                std::iter::once(&wire).chain(wire["examples"].as_array().into_iter().flatten())
            {
                let mut params = item["params"].clone();
                assert_eq!(request(params.clone()), Ok(()), "{method}");
                params["path"] = json!("file");
                assert_eq!(request(params), Err(Error::Invalid));
                if method.starts_with("messages.") {
                    for key in ["turn_id", "revision", "member_id", "conversation_id"] {
                        let mut broken = item["params"].clone();
                        broken.as_object_mut().unwrap().remove(key);
                        assert_eq!(request(broken), Err(Error::Invalid));
                    }
                    let mut broken = item["params"].clone();
                    broken["action"] = json!("delete");
                    assert_eq!(request(broken), Err(Error::Invalid));
                }
            }
        }
    }

    #[test]
    fn refuses_unneeded_parameters() {
        for (method, params) in [
            ("members.list", json!({"panel_member_id":0})),
            (
                "viewer.input",
                json!({"target":"9".repeat(32),"version":1,"kind":"text","text":"one","session":1}),
            ),
            (
                "viewer.input",
                json!({"target":"9".repeat(32),"version":1,"kind":"mouse","x":0,"y":0}),
            ),
            (
                "viewer.control",
                json!({"target":"9".repeat(32),"version":1,"held":true,"takeover":"own"}),
            ),
            (
                "viewer.open",
                json!({"member_id":7,"conversation_id":42,"url":"local"}),
            ),
            ("viewer.renew", json!({"target":"9".repeat(32),"version":0})),
            ("cache.removed", json!({"turn_ids": [1, "2"]})),
            (
                "voice.transcribe",
                json!({"action":"begin","format":"pcm_s16le","channels":1,"sample_rate":16000,"size":6}),
            ),
            ("members.update", json!({"id":7,"avatar":"file:other.png"})),
            ("members.update", json!({"id":7,"tools":[]})),
            (
                "agent.history.side.ask",
                json!({"member_id": 1, "conversation_id": 3,"request_id":"send","question":"Hi","quote":{"text":"Hi","path":"file"}}),
            ),
            (
                "rooms.update",
                json!({"room_id":5,"read":true,"unread":true}),
            ),
            ("rooms.update", json!({"room_id":5,"instructions":"Hi"})),
            ("rooms.update", json!({"room_id":5,"roles":{"1":"admin"}})),
            (
                "rooms.report_file",
                json!({"room_id":5,"thread_id":8,"message_id":85,"id":"secret","offset":0,"length":5}),
            ),
            (
                "rooms.report_file",
                json!({"room_id":5,"thread_id":8,"message_id":85,"id":"b".repeat(64),"offset":0,"length":0}),
            ),
            (
                "rooms.report_file",
                json!({"room_id":5,"thread_id":8,"message_id":85,"id":"b".repeat(64),"offset":0,"length":5,"path":"here"}),
            ),
            (
                "rooms.update",
                json!({"room_id":5,"roles":{"1":"moderator","2":"moderator"}}),
            ),
            ("rooms.update", json!({"room_id":5,"hidden":2})),
            (
                "rooms.update",
                json!({"room_id":5,"pinned":true,"read":true}),
            ),
            (
                "rooms.create",
                json!({"name":"Day","member_ids":[1,2],"request_id":"hi","default_responder":"optional"}),
            ),
            ("members.update", json!({"id":7,"instructions":[]})),
            ("members.update", json!({"id":7,"model":"other"})),
            ("members.library", json!({"member_id":1,"offset":-1})),
            (
                "proactive.step_answer",
                json!({"task_id":7,"step_id":1,"approved":1}),
            ),
            (
                "members.library_file",
                json!({"id":"../file","member_id":7,"offset":0,"length":1}),
            ),
            (
                "rooms.send",
                json!({"room_id":5,"request_id":"send","text":"Hi","quote":{"message_id":1,"text":"Hi","path":"file"}}),
            ),
            ("rooms.update", json!({"room_id":5,"member_ids":[1,"2"]})),
            (
                "routines.update",
                json!({"id":5,"schedule":{"kind":"daily","webhook":true}}),
            ),
            (
                "agent.history.list",
                json!({"member_id":1,"around_id":2,"after_id":1}),
            ),
            (
                "voice.transcribe",
                json!({"action":"begin","size":1,"format":"pcm_s16le","sample_rate":16000,"channels":1}),
            ),
            (
                "agent_question_answer",
                json!({"id":"a","approved":true,"always":true}),
            ),
            (
                "agent_ask_text",
                json!({"text":"hello","request_id":"a","member_id":0,"intent":"run"}),
            ),
            (
                "attachments.upload",
                json!({"action":"begin","name":"../a.png","mime":"image/png","size":1}),
            ),
            (
                "background.answer",
                json!({"task_id":2,"question_id":"a","approved":true,"never":true}),
            ),
        ] {
            assert_eq!(
                check(&Request {
                    method: method.into(),
                    params
                }),
                Err(Error::Invalid)
            );
        }
    }
}
