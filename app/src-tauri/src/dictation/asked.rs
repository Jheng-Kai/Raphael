use super::*;
use crate::commands::MainEvent;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Answer {
    pub(super) typed: Option<Value>,
    pub(super) approved: bool,
    pub(super) origin: Origin,
    pub(super) always: bool,
}

impl Answer {
    pub(super) const NO: Self = Self {
        typed: None,
        approved: false,
        origin: Origin::Window,
        always: false,
    };
}

impl From<QuestionNews> for MainEvent {
    fn from(news: QuestionNews) -> Self {
        match news {
            QuestionNews::Open(prompt) => Self::AgentQuestion(prompt),
            QuestionNews::Closed(id) => Self::AgentQuestionClosed { id },
        }
    }
}

impl<C: CoreApi, O: OverlayApi, P: Paster, S: CancelSwitch> DictationController<C, O, P, S> {
    pub fn open_questions(&self) -> Vec<AskPrompt> {
        let own = lock(&self.state).ask.as_ref().map(PendingAsk::remaining);
        let mut open: Vec<_> = own.into_iter().collect();
        if self.voice.is_none() {
            let turns = self.typed_contexts();
            open.extend(turns.iter().flat_map(|turn| turn.open_questions()));
        }
        open
    }

    #[cfg(test)]
    pub fn open_question(&self) -> Option<AskPrompt> {
        self.open_questions().into_iter().next()
    }

    #[cfg(test)]
    pub fn on_answer(&self, id: &str, approved: bool, always: bool) {
        self.accept_answer(Confirmation {
            typed: None,
            id: id.to_owned(),
            approved,
            origin: Origin::Window,
            always,
            drafts: None,
            groups: None,
        });
    }

    pub(super) fn accept_answer(&self, confirmation: Confirmation) -> bool {
        if self.voice.is_none() {
            let turn = self.typed_contexts().into_iter().find(|turn| {
                lock(&turn.state)
                    .ask
                    .as_ref()
                    .is_some_and(|ask| ask.prompt.id == confirmation.id)
            });
            if let Some(turn) = turn {
                return turn.accept_answer(confirmation);
            }
        }
        let Confirmation {
            typed,
            id,
            approved,
            origin,
            always,
            drafts,
            groups,
        } = confirmation;
        let pending = {
            let mut state = lock(&self.state);
            let Some(ask) = state.ask.as_ref().filter(|ask| ask.prompt.id == id) else {
                drop(state);
                log::debug!("agent: an answer for no open question is dropped");
                return false;
            };
            if origin == Origin::Phone
                && (ask.prompt.phone.is_none()
                    || always
                    || typed.is_some()
                    || drafts.is_some()
                    || groups.is_some())
            {
                return false;
            }
            let armed = ask.shown.elapsed() >= Duration::from_millis(agent::T3_ARMS_AFTER_MS);
            if approved && (ask.prompt.tier == Tier::T3 || typed.is_some()) && !armed {
                drop(state);
                log::warn!("agent: a YES to a question that cannot be undone came too early");
                return false;
            }
            state.drafts = if approved { drafts } else { None };
            state.group_drafts = if approved { groups } else { None };
            state.take_ask()
        };
        if let Some(pending) = pending {
            log::info!(
                "agent: the question was answered ({})",
                match origin {
                    Origin::Window => "main window",
                    Origin::Phone => "phone",
                }
            );
            let always = approved && always;
            return pending
                .answer
                .send(Answer {
                    typed,
                    approved,
                    origin,
                    always,
                })
                .is_ok();
        }
        false
    }

    pub(super) fn on_agent_asked(&self, params: &Value) {
        let text = |value: Option<&Value>| {
            value
                .and_then(Value::as_str)
                .filter(|text| !text.is_empty())
                .map(str::to_owned)
        };
        let (Some(id), Some(member), Some(conversation), Some(_), Some("confirm")) = (
            text(params.get("session_id")),
            params.get("member_id").and_then(Value::as_u64),
            params.get("conversation_id").and_then(Value::as_u64),
            text(params.pointer("/confirm/id")),
            params.get("status").and_then(Value::as_str),
        ) else {
            log::warn!("agent.asked ignored: the parameters are malformed");
            return;
        };
        let _transition = lock(&self.transitions);
        self.replace_context(&id);
        let turn = self.own_turn(&id, member, Some(conversation));
        log::info!("agent: a turn that nothing waited for asks the owner");
        let reply = Ok(params.clone());
        tokio::spawn(async move {
            turn.answer_questions(&id, reply, member, Some(conversation))
                .await;
        });
    }

    fn replace_context(&self, id: &str) {
        for old in self.typed_contexts() {
            if old.cancel_owner != id {
                continue;
            }
            lock(&old.state).go_idle();
            old.set_cancel(false);
            old.forget_typed();
        }
    }

    pub(super) async fn answer_questions(
        &self,
        id: &str,
        mut reply: Result<Value, RpcError>,
        member: u64,
        conversation_id: Option<u64>,
    ) {
        let mut asked = 0;
        loop {
            let may_ask = asked < MAX_QUESTIONS_IN_A_TURN;
            let Some((prompt, answer)) =
                self.show_reply(id, reply, may_ask, member, conversation_id)
            else {
                return;
            };
            asked += 1;
            let Some(answer) = self.await_answer(id, &prompt, answer).await else {
                return;
            };
            let mut params = json!({ "id": prompt.id, "approved": answer.approved });
            if answer.origin == Origin::Phone {
                params["source"] = json!("phone");
                params["digest"] = prompt
                    .phone
                    .as_ref()
                    .map(|card| card["digest"].clone())
                    .unwrap_or_default();
            }
            if let Some(typed) = answer.typed {
                params["typed"] = typed;
            }
            if answer.approved && answer.always && prompt.always.is_some() {
                params["always"] = json!(true);
            }
            if let Some(drafts) = lock(&self.state).drafts.take()
                && answer.approved
            {
                params["drafts"] = Value::Array(drafts);
            }
            if let Some(groups) = lock(&self.state).group_drafts.take()
                && answer.approved
            {
                params["groups"] = Value::Array(groups);
            }
            reply = self.core.call("agent.confirm", params).await;
        }
    }
}
