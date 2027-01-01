use super::{Remote, State};
use crate::{
    conversation,
    core_process::CoreApi,
    overlay::{Confirmation, Origin},
    rpc::{CORE_EXITED, TIMEOUT},
};
use raphael_link::{Connection, Error, Request, Result};
use serde_json::{Value, json};
use tokio::sync::MutexGuard;

pub(super) async fn dispatch(
    remote: &Remote<impl CoreApi>,
    peer: &Connection,
    mut request: Request,
    state: MutexGuard<'_, State>,
) -> Result<Value> {
    let params = &mut request.params;
    match request.method.as_str() {
        "agent_question_open" => {
            let Some(prompt) = conversation::open(remote.desk.as_ref()) else {
                return Ok(Value::Null);
            };
            return Ok(phone_prompt(prompt));
        }
        "agent_question_answer" => {
            let shown = params["id"]
                .as_str()
                .and_then(|id| conversation::find(remote.desk.as_ref(), id))
                .and_then(|prompt| prompt.phone);
            if shown.is_none_or(|card| card["digest"] != params["digest"]) {
                return Err(Error::OpenComputer);
            }
            let answer = Confirmation {
                id: params["id"].as_str().ok_or(Error::Invalid)?.into(),
                approved: params["approved"].as_bool().ok_or(Error::Invalid)?,
                origin: Origin::Phone,
                always: false,
                drafts: None,
                groups: None,
                typed: None,
            };
            conversation::answer(remote.desk.as_ref(), answer).map_err(|_| Error::OpenComputer)?;
            return Ok(json!({}));
        }
        "agent_ask_text" => {
            let (text, _) = conversation::prepare(
                params["text"].as_str().ok_or(Error::Invalid)?,
                params["request_id"].as_str(),
                params["attachments"].as_array().cloned(),
                false,
            )
            .map_err(|_| Error::Invalid)?;
            params["text"] = json!(text);
        }
        _ => {}
    }
    drop(state);
    if peer.close_reason().is_some() {
        return Err(Error::Unauthorized);
    }
    let connection = peer.stable_id();
    let key = peer.remote_id().to_string();
    let result = forward(remote.core.as_ref(), &request, &key, connection).await?;
    if request.method == "viewer.open" {
        let core = remote.core.clone();
        let peer = peer.clone();
        let mut pull = json!({"method":"viewer.frame","peer":key,"connection":connection,
            "params":{"target":result["target"],"version":result["version"]}});
        tokio::spawn(async move {
            let _ = raphael_link::send_pictures(&peer, || {
                let next = core.call("remote.call", pull.clone());
                async move {
                    let frame = next.await.ok().filter(|v| !v.is_null())?;
                    tokio::task::spawn_blocking(move || super::picture::encode(frame))
                        .await
                        .ok()?
                }
            })
            .await;
            pull["method"] = json!("viewer.close");
            let _ = core.call("remote.call", pull).await;
        });
    }
    Ok(result)
}

pub(super) async fn forward(
    core: &impl CoreApi,
    request: &Request,
    key: &str,
    connection: usize,
) -> Result<Value> {
    core.call(
        "remote.call",
        json!({"method":request.method,"params":request.params,"peer":key,"connection":connection}),
    )
    .await
    .map_err(|error| match error.code {
        CORE_EXITED | TIMEOUT => Error::Offline,
        _ => Error::Invalid,
    })
}

fn phone_prompt(prompt: crate::agent::AskPrompt) -> Value {
    let (Some(mut permission), Some(facts)) = (prompt.phone, prompt.facts) else {
        return json!({"title_key":"cards.waiting","params":{},"open_computer":true});
    };
    permission["facts"] = facts;
    json!({
        "id":prompt.id, "tier":prompt.tier, "member_id":prompt.member_id.unwrap_or_default(),
        "conversation_id":prompt.conversation_id, "timeout_ms":prompt.timeout_ms,
        "permission":permission
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_phone_prompt_contains_no_window_labels() {
        let contract: Value =
            serde_json::from_str(include_str!("../../link/contract/agent_question_open.json"))
                .unwrap();
        for example in std::iter::once(&contract).chain(contract["examples"].as_array().unwrap()) {
            let expected = &example["result"];
            let Some(mut permission) = expected["permission"].as_object().cloned() else {
                continue;
            };
            let facts = permission.remove("facts").unwrap();
            let input = json!({
                "status":"confirm","turn_id":91,
                "confirm":{"id":expected["id"], "tier":"T3","timeout_ms":0,
                    "prefix":"window","text":"window","yes":"yes","no":"no","always":"always",
                    "phone":permission,"facts":facts}
            });
            let Ok(crate::agent::Reply::Ask(mut prompt)) = crate::agent::parse_reply(&input) else {
                panic!("missing prompt");
            };
            let mut missing = input.clone();
            missing["confirm"]["facts"] = Value::Null;
            assert!(
                matches!(crate::agent::parse_reply(&missing), Ok(crate::agent::Reply::Ask(p)) if p.phone.is_none())
            );
            prompt.member_id = Some(7);
            prompt.conversation_id = Some(42);
            assert_eq!(phone_prompt(*prompt.clone()), *expected);
            let window = serde_json::to_value(&prompt).unwrap();
            assert_eq!(window["facts"], facts);
            assert!(window.get("phone").is_none());
            prompt.phone = None;
            assert_eq!(
                phone_prompt(*prompt),
                json!({"title_key":"cards.waiting","params":{},"open_computer":true})
            );
        }
    }
}
