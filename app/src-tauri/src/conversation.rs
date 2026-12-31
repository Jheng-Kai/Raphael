use crate::commands::{
    AGENT_OFF, is_question_id, typed_attachments, typed_question_with, typed_quote,
};
use crate::dictation::{DeskHandle, TypedQuestion};
use crate::overlay::{AskPrompt, Confirmation};
use serde_json::Value;
use tauri::{AppHandle, Manager};

pub fn prepare<'a>(
    text: &'a str,
    request_id: Option<&str>,
    attachments: Option<Vec<Value>>,
    resume: bool,
) -> Result<(&'a str, Vec<Value>), String> {
    if request_id.is_some_and(|id| !is_question_id(id)) {
        return Err("invalid request id".to_owned());
    }
    let attachments = typed_attachments(attachments)?;
    let text = typed_question_with(text, !attachments.is_empty() || resume)?;
    Ok((text, attachments))
}

#[allow(clippy::too_many_arguments)]
pub async fn ask(
    app: AppHandle,
    text: String,
    attachments: Option<Vec<Value>>,
    member_id: Option<u64>,
    request_id: Option<String>,
    replace_turn_id: Option<u64>,
    resume_turn_id: Option<u64>,
    quote: Option<Value>,
    conversation_id: Option<u64>,
    intent: Option<String>,
) -> Result<(), String> {
    let (text, attachments) = prepare(
        &text,
        request_id.as_deref(),
        attachments,
        resume_turn_id.is_some(),
    )?;
    let quote = typed_quote(quote)?;
    let desk = app
        .try_state::<DeskHandle>()
        .map(|desk| desk.inner().clone())
        .ok_or(AGENT_OFF)?;
    let turn = desk
        .0
        .ask_conversation(TypedQuestion {
            intent,
            text,
            attachments,
            member: member_id.unwrap_or(0),
            request_id,
            replace_turn_id,
            resume_turn_id,
            quote,
            conversation_id,
        })
        .map_err(|_| "拉斐爾正在忙，請稍後再問".to_owned())?;
    match turn.await {
        Ok(Some(refused)) => Err(refused.to_string()),
        Ok(None) => Ok(()),
        Err(err) => {
            log::warn!("a typed question's task ended badly: {err}");
            Ok(())
        }
    }
}

pub fn open(desk: Option<&DeskHandle>) -> Option<AskPrompt> {
    desk.and_then(|desk| desk.0.open_questions().into_iter().next())
}

pub fn find(desk: Option<&DeskHandle>, id: &str) -> Option<AskPrompt> {
    let open = desk?.0.open_questions();
    open.into_iter().find(|prompt| prompt.id == id)
}

pub fn answer(desk: Option<&DeskHandle>, answer: Confirmation) -> Result<(), String> {
    if !is_question_id(&answer.id) {
        return Err("invalid question".into());
    }
    desk.ok_or(AGENT_OFF)?
        .0
        .answer(answer)
        .then_some(())
        .ok_or_else(|| "question unavailable".to_owned())
}
