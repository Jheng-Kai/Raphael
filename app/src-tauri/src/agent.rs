use serde_json::Value;

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum Tier {
    T2,
    T3,
}

impl Tier {
    pub fn parse(tier: &str) -> Self {
        match tier {
            "T2" => Tier::T2,
            _ => Tier::T3,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AskPrompt {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub member_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    pub tier: Tier,
    pub prefix: String,
    pub text: String,
    pub yes: String,
    pub no: String,
    pub timeout_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub always: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drafts: Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub groups: Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub facts: Option<Value>,
}

#[cfg(test)]
impl AskPrompt {
    pub fn sample() -> Self {
        Self {
            id: "c-1".into(),
            member_id: None,
            conversation_id: None,
            chat_id: None,
            tier: Tier::T2,
            prefix: "問".into(),
            text: "要複製到剪貼簿嗎？".into(),
            yes: "是".into(),
            no: "否".into(),
            timeout_ms: 30_000,
            always: None,
            drafts: None,
            groups: None,
            facts: None,
        }
    }
}

pub const ASK_TIMEOUT_DEFAULT_MS: u64 = 600_000;
pub const ASK_TIMEOUT_MAX_MS: u64 = ASK_TIMEOUT_DEFAULT_MS;

pub const T3_ARMS_AFTER_MS: u64 = 600;

pub const SAY_BASE_MS: u64 = 1_500;
pub const SAY_PER_CHAR_MS: u64 = 150;
pub const SAY_MAX_MS: u64 = 12_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reply {
    Accepted,
    Say { prefix: String, text: String },
    Ask(Box<AskPrompt>),
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Malformed {
    pub confirm_id: Option<String>,
}

pub fn parse_reply(reply: &Value) -> Result<Reply, Malformed> {
    match reply.get("status").and_then(Value::as_str) {
        Some("queued") => Ok(Reply::Accepted),
        Some("done") if reply.get("steered").and_then(Value::as_bool) == Some(true) => {
            Ok(Reply::Accepted)
        }
        Some("done")
            if reply.get("silent").and_then(Value::as_bool) == Some(true)
                && reply
                    .get("text")
                    .and_then(Value::as_str)
                    .is_some_and(|text| text.trim().is_empty()) =>
        {
            Ok(Reply::Accepted)
        }
        Some("done") => parse_say(reply),
        Some("confirm") => parse_ask(reply.get("confirm")),
        _ => Err(Malformed::default()),
    }
}

pub fn parse_answer(reply: &Value) -> Result<Reply, Malformed> {
    match parse_reply(reply)? {
        Reply::Accepted => Ok(Reply::Accepted),
        say @ Reply::Say { .. } => Ok(say),
        Reply::Ask(prompt) => Err(Malformed {
            confirm_id: Some(prompt.id),
        }),
    }
}

fn parse_say(reply: &Value) -> Result<Reply, Malformed> {
    let prefix = reply.get("prefix").and_then(Value::as_str);
    let text = reply
        .get("messages")
        .and_then(Value::as_array)
        .and_then(|messages| messages.last())
        .and_then(Value::as_str)
        .or_else(|| reply.get("text").and_then(Value::as_str));
    match (prefix, text) {
        (Some(prefix), Some(text)) if !prefix.trim().is_empty() => Ok(Reply::Say {
            prefix: prefix.to_owned(),
            text: text.to_owned(),
        }),
        _ => Err(Malformed::default()),
    }
}

fn parse_ask(confirm: Option<&Value>) -> Result<Reply, Malformed> {
    let Some(confirm) = confirm else {
        return Err(Malformed::default());
    };
    let id = confirm
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty());
    let words = |name: &str| {
        confirm
            .get(name)
            .and_then(Value::as_str)
            .filter(|words| !words.trim().is_empty())
    };
    let (Some(id), Some(prefix), Some(text), Some(yes), Some(no)) = (
        id,
        words("prefix"),
        words("text"),
        words("yes"),
        words("no"),
    ) else {
        return Err(Malformed {
            confirm_id: id.map(str::to_owned),
        });
    };
    Ok(Reply::Ask(Box::new(AskPrompt {
        id: id.to_owned(),
        member_id: None,
        conversation_id: None,
        chat_id: words("chat_id").map(str::to_owned),
        tier: Tier::parse(confirm.get("tier").and_then(Value::as_str).unwrap_or("")),
        prefix: prefix.to_owned(),
        text: text.to_owned(),
        yes: yes.to_owned(),
        no: no.to_owned(),
        timeout_ms: ask_timeout_ms(confirm.get("timeout_ms")),
        always: words("always").map(str::to_owned),
        drafts: confirm.get("drafts").and_then(Value::as_array).cloned(),
        groups: confirm.get("groups").and_then(Value::as_array).cloned(),
        facts: confirm.get("facts").filter(|v| v.is_object()).cloned(),
    })))
}

pub fn ask_timeout_ms(timeout_ms: Option<&Value>) -> u64 {
    let named = timeout_ms.and_then(|value| {
        value.as_u64().or_else(|| {
            value
                .as_f64()
                .filter(|number| number.is_finite() && *number >= 1.0)
                .map(|number| number as u64)
        })
    });
    match named {
        Some(0) => 0,
        None => ASK_TIMEOUT_DEFAULT_MS,
        Some(named) => named.min(ASK_TIMEOUT_MAX_MS),
    }
}

pub fn say_hold_ms(text: &str) -> u64 {
    let chars = u64::try_from(text.chars().count()).unwrap_or(u64::MAX);
    SAY_BASE_MS
        .saturating_add(SAY_PER_CHAR_MS.saturating_mul(chars))
        .min(SAY_MAX_MS)
}

pub fn remembered(reply: &Value) -> bool {
    reply.get("notice").and_then(Value::as_str) == Some("remembered")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_reply_says_when_a_memory_was_written_beside_the_answer() {
        let done = json!({"status": "done", "prefix": "答", "text": "好。", "turn_id": 3});
        assert!(!remembered(&done));
        let mut noted = done.clone();
        noted["notice"] = json!("remembered");
        assert!(remembered(&noted));
        for other in [json!("REMEMBERED"), json!(true), json!(null), json!("x")] {
            noted["notice"] = other;
            assert!(!remembered(&noted));
        }
    }

    fn confirm(extra: Value) -> Value {
        let mut confirm = json!({
            "id": "c-1",
            "tier": "T2",
            "prefix": "問",
            "text": "要複製到剪貼簿嗎？",
            "yes": "是",
            "no": "否",
            "timeout_ms": 30_000,
        });
        for (name, value) in extra.as_object().unwrap() {
            if value.is_null() {
                confirm.as_object_mut().unwrap().remove(name);
            } else {
                confirm[name] = value.clone();
            }
        }
        json!({"status": "confirm", "turn_id": 4, "confirm": confirm})
    }

    #[test]
    fn a_done_reply_is_raphaels_answer() {
        let reply = json!({"status": "done", "turn_id": 3, "prefix": "答", "text": "三點開會。"});
        assert_eq!(
            parse_reply(&reply),
            Ok(Reply::Say {
                prefix: "答".into(),
                text: "三點開會。".into()
            })
        );
        let reply = json!({"status": "done", "prefix": "了", "text": ""});
        assert_eq!(
            parse_reply(&reply),
            Ok(Reply::Say {
                prefix: "了".into(),
                text: String::new()
            })
        );
    }

    #[test]
    fn a_done_reply_needs_a_prefix_and_a_text() {
        for reply in [
            json!({"status": "done"}),
            json!({"status": "done", "text": "好"}),
            json!({"status": "done", "prefix": "答"}),
            json!({"status": "done", "prefix": "", "text": "好"}),
            json!({"status": "done", "prefix": "  ", "text": "好"}),
            json!({"status": "done", "prefix": 1, "text": "好"}),
            json!({"status": "done", "prefix": "答", "text": null}),
        ] {
            assert_eq!(parse_reply(&reply), Err(Malformed::default()), "{reply}");
        }
    }

    #[test]
    fn queued_and_steered_are_accepted_without_an_answer_prefix() {
        for reply in [
            json!({"status":"queued","turn_id":7}),
            json!({"status":"done","steered":true,"prefix":"","text":""}),
        ] {
            assert_eq!(parse_reply(&reply), Ok(Reply::Accepted));
            assert_eq!(parse_answer(&reply), Ok(Reply::Accepted));
        }
        assert_eq!(
            parse_reply(&json!({"status":"done","prefix":"","text":"Answer"})),
            Err(Malformed::default())
        );
    }

    #[test]
    fn a_side_confirmation_keeps_the_chat_that_raised_it() {
        let Ok(Reply::Ask(prompt)) = parse_reply(&confirm(json!({"chat_id":"review"}))) else {
            panic!("missing side approval")
        };
        assert_eq!(prompt.chat_id.as_deref(), Some("review"));
    }

    #[test]
    fn an_approval_carries_the_display_facts_beside_the_original_question() {
        let facts = json!({"area":"files","action":"save","target":"numbers.txt"});
        let input = confirm(json!({"facts":facts}));
        let Ok(Reply::Ask(prompt)) = parse_reply(&input) else {
            panic!("missing approval")
        };
        let displayed = serde_json::to_value(prompt).unwrap();
        assert_eq!(displayed["facts"], facts);
        assert_eq!(displayed["text"], input["confirm"]["text"]);
    }

    #[test]
    fn a_confirm_reply_is_a_question() {
        assert_eq!(
            parse_reply(&confirm(json!({}))),
            Ok(Reply::Ask(Box::new(AskPrompt::sample())))
        );
        let Ok(Reply::Ask(prompt)) = parse_reply(&confirm(json!({"tier": "T3"}))) else {
            panic!("not a question");
        };
        assert_eq!(prompt.tier, Tier::T3);
    }

    #[test]
    fn a_question_about_an_app_has_a_third_answer() {
        let Ok(Reply::Ask(prompt)) = parse_reply(&confirm(json!({"always": "一律允許"})))
        else {
            panic!("not a question");
        };
        assert_eq!(prompt.always.as_deref(), Some("一律允許"));
        for none in [json!(null), json!(""), json!("  "), json!(3)] {
            let Ok(Reply::Ask(prompt)) = parse_reply(&confirm(json!({ "always": none }))) else {
                panic!("not a question");
            };
            assert_eq!(prompt.always, None, "{none}");
        }
    }

    #[test]
    fn a_question_with_an_odd_tier_is_the_careful_one() {
        for tier in [json!("T9"), json!(""), json!(2), json!(null)] {
            let Ok(Reply::Ask(prompt)) = parse_reply(&confirm(json!({"tier": tier}))) else {
                panic!("not a question");
            };
            assert_eq!(prompt.tier, Tier::T3, "{tier}");
        }
    }

    #[test]
    fn a_question_that_cannot_be_shown_still_names_its_id() {
        for missing in ["prefix", "text", "yes", "no"] {
            let reply = confirm(json!({ missing: null }));
            assert_eq!(
                parse_reply(&reply),
                Err(Malformed {
                    confirm_id: Some("c-1".into())
                }),
                "{missing}"
            );
        }
        let reply = confirm(json!({"yes": "  "}));
        assert_eq!(
            parse_reply(&reply),
            Err(Malformed {
                confirm_id: Some("c-1".into())
            })
        );
        for id in [json!(null), json!(""), json!(3)] {
            assert_eq!(
                parse_reply(&confirm(json!({"id": id}))),
                Err(Malformed::default()),
                "{id}"
            );
        }
        assert_eq!(
            parse_reply(&json!({"status": "confirm", "turn_id": 1})),
            Err(Malformed::default())
        );
        assert_eq!(
            parse_reply(&json!({"status": "confirm", "confirm": "c-1"})),
            Err(Malformed::default())
        );
    }

    #[test]
    fn other_replies_cannot_be_shown() {
        for reply in [
            json!({}),
            json!(null),
            json!("done"),
            json!({"status": "error", "prefix": "否", "text": "x"}),
            json!({"status": 1}),
        ] {
            assert_eq!(parse_reply(&reply), Err(Malformed::default()), "{reply}");
        }
    }

    #[test]
    fn the_answer_to_a_confirmation_is_an_answer_and_never_another_question() {
        let reply = json!({"status": "done", "turn_id": 5, "prefix": "了", "text": "已複製。"});
        assert_eq!(
            parse_answer(&reply),
            Ok(Reply::Say {
                prefix: "了".into(),
                text: "已複製。".into()
            })
        );
        assert_eq!(
            parse_answer(&confirm(json!({"id": "c-2"}))),
            Err(Malformed {
                confirm_id: Some("c-2".into())
            })
        );
        assert_eq!(parse_answer(&json!({})), Err(Malformed::default()));
    }

    #[test]
    fn a_question_waits_as_long_as_the_core_says_within_reason() {
        let wait = |value: Value| ask_timeout_ms(Some(&value));
        assert_eq!(wait(json!(30_000)), 30_000);
        assert_eq!(wait(json!(5_000)), 5_000);
        assert_eq!(wait(json!(1)), 1);
        assert_eq!(wait(json!(0)), 0);
        assert_eq!(wait(json!(45_000.0)), 45_000);
        assert_eq!(wait(json!(ASK_TIMEOUT_MAX_MS)), ASK_TIMEOUT_MAX_MS);
        assert_eq!(wait(json!(ASK_TIMEOUT_MAX_MS + 1)), ASK_TIMEOUT_MAX_MS);
        assert_eq!(wait(json!(u64::MAX)), ASK_TIMEOUT_MAX_MS);
        for odd in [json!(-5), json!(0.4), json!("30000"), json!(null)] {
            assert_eq!(wait(odd.clone()), ASK_TIMEOUT_DEFAULT_MS, "{odd}");
        }
        assert_eq!(ask_timeout_ms(None), ASK_TIMEOUT_DEFAULT_MS);
    }

    #[test]
    fn an_answer_stays_for_a_second_and_a_half_and_a_bit_more_for_every_character() {
        assert_eq!(say_hold_ms(""), 1_500);
        assert_eq!(say_hold_ms("好"), 1_650);
        assert_eq!(say_hold_ms("三點開會。"), 1_500 + 5 * 150);
        assert_eq!(say_hold_ms("𠮷"), 1_650);
        assert_eq!(say_hold_ms("a\u{301}"), 1_500 + 2 * 150);
        assert_eq!(say_hold_ms(&"字".repeat(70)), 12_000);
    }

    #[test]
    fn an_answer_never_stays_longer_than_twelve_seconds() {
        assert_eq!(say_hold_ms(&"字".repeat(70)), SAY_MAX_MS);
        assert_eq!(say_hold_ms(&"字".repeat(69)), 1_500 + 69 * 150);
        assert_eq!(say_hold_ms(&"x".repeat(100_000)), SAY_MAX_MS);
    }

    #[test]
    fn local_command_flow_silent_empty_reply_is_accepted_but_real_failures_remain_malformed() {
        let reply = json!({"status":"done", "prefix":"", "text":"", "silent":true});
        assert_eq!(parse_reply(&reply), Ok(Reply::Accepted));
        assert_eq!(parse_answer(&reply), Ok(Reply::Accepted));
        for silent in [json!(false), json!("true"), json!(null)] {
            assert!(
                parse_reply(&json!({"status":"done", "prefix":"", "text":"", "silent":silent}))
                    .is_err()
            );
        }
        assert!(parse_reply(&json!({"status":"error", "silent":true, "text":""})).is_err());
        assert!(parse_reply(&json!({"status":"done", "silent":true, "text":"Failure"})).is_err());
    }
}
