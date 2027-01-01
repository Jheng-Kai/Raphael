use crate::commands::MainEvent;
use raphael_link::Events;
use serde_json::{Value, json};
use std::sync::{Arc, OnceLock};

static EVENTS: OnceLock<Arc<Events>> = OnceLock::new();

pub(super) fn bus() -> Arc<Events> {
    EVENTS.get_or_init(Default::default).clone()
}

fn name(method: &str) -> Option<&'static str> {
    match method {
        "core.ready" | "core.restarted" => Some("resync"),
        "agent.turn" => Some("agent.turn"),
        "providers.changed" | "brains.changed" => Some("models.changed"),
        "settings.changed" => Some("settings.changed"),
        "quota.changed" | "quota.warning" => Some("usage.changed"),
        "proactive.changed" => Some("proactive.changed"),
        "rooms.changed" => Some("rooms.changed"),
        "routines.changed" => Some("routines.changed"),
        "members.changed" | "member.activity" => Some("members.changed"),
        "conversations.changed" => Some("conversations.changed"),
        "worker.changed" | "background.question" => Some("background.waiting"),
        _ => None,
    }
}
fn event(method: &str, params: &Value) -> Option<(&'static str, Value)> {
    if method == "agent.turn"
        && params["chat_id"].is_string()
        && params["member_id"].is_u64()
        && params["conversation_id"].is_u64()
    {
        return Some(("side.changed", Value::Null));
    }
    if params["remote_hidden"] == true || params["chat_id"].is_string() {
        return None;
    }
    let mut name = name(method)?;
    if params["room_id"].is_number() {
        if !matches!(name, "rooms.changed" | "background.waiting" | "agent.turn") {
            return None;
        }
        name = "rooms.changed";
    }
    if name == "rooms.changed" && !params["room_id"].is_u64() {
        return None;
    }
    let mut data = json!({});
    let fields: &[&str] = match name {
        "agent.turn" => &["member_id", "conversation_id", "turn_id"],
        "rooms.changed" => &["room_id"],
        "routines.changed" => &["member_id"],
        "members.changed" if method == "member.activity" => &["member_id"],
        "conversations.changed" => &["member_id", "conversation_id"],
        "background.waiting" => &["member_id", "task_id", "conversation_id", "turn_id"],
        _ => &[],
    };
    for field in fields {
        if let Some(id) = params[*field].as_u64() {
            data[*field] = json!(id);
        }
    }
    Some((name, if fields.is_empty() { Value::Null } else { data }))
}

pub(super) fn core(method: &str, params: &Value) {
    if let Some((name, data)) = event(method, params) {
        bus().publish(name, data);
    }
}

pub fn window(event: &MainEvent) {
    match event {
        MainEvent::AgentQuestion(prompt) if prompt.chat_id.is_none() => {
            let mut data = json!({"member_id":prompt.member_id.unwrap_or_default()});
            if let Some(id) = prompt.conversation_id {
                data["conversation_id"] = json!(id);
            }
            bus().publish("agent.question", data)
        }
        MainEvent::AgentQuestionClosed { .. } => bus().publish("agent.question", Value::Null),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn events_are_exact_and_carry_no_core_payload() {
        use serde_json::{Value, json};
        let data = json!({"member_id":7,"conversation_id":42,"turn_id":91});
        let mut params = data.clone();
        params["text"] = json!("hidden");
        assert_eq!(
            super::event("agent.turn", &params),
            Some(("agent.turn", data))
        );
        params["remote_hidden"] = json!(true);
        assert!(super::event("agent.turn", &params).is_none());
        assert_eq!(
            super::event("member.activity", &json!({"member_id":7,"label":"hidden"})),
            Some(("members.changed", json!({"member_id":7})))
        );
        let room = json!({"room_id":5,"member_id":8,"text":"hidden"});
        assert_eq!(
            super::event("rooms.changed", &room),
            Some(("rooms.changed", json!({"room_id":5})))
        );
        assert!(super::event("rooms.deleted", &room).is_none());
        assert!(super::event("rooms.changed", &json!({})).is_none());
        assert_eq!(super::name("agent.turn.secret"), None);
        let side =
            json!({"member_id":7,"conversation_id":42,"chat_id":"hidden","remote_hidden":true});
        assert_eq!(
            super::event("agent.turn", &side),
            Some(("side.changed", Value::Null))
        );
        assert_eq!(super::event("agent.turn.secret", &side), None);
        for name in ["settings.changed", "proactive.changed"] {
            assert_eq!(
                super::event(name, &json!({"value":"hidden","owner_name":"private"})),
                Some((name, Value::Null))
            );
        }
        for name in ["quota.changed", "quota.warning"] {
            assert_eq!(
                super::event(name, &json!({"provider":"codex","remaining_percent":6})),
                Some(("usage.changed", Value::Null))
            );
        }
        assert_eq!(
            super::name("background.question"),
            Some("background.waiting")
        );
    }
}
