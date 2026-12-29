use super::*;
use crate::commands::MainEvent;

impl From<QuestionNews> for MainEvent {
    fn from(news: QuestionNews) -> Self {
        match news {
            QuestionNews::Open(prompt) => Self::AgentQuestion(*prompt),
            QuestionNews::Closed(id) => Self::AgentQuestionClosed { id },
        }
    }
}

impl<C: CoreApi, O: OverlayApi, P: Paster, S: CancelSwitch> DictationController<C, O, P, S> {
    pub fn open_question(&self) -> Option<AskPrompt> {
        let own = lock(&self.state).ask.as_ref().map(PendingAsk::remaining);
        own.or_else(|| {
            self.voice
                .is_none()
                .then(|| {
                    self.typed_contexts()
                        .iter()
                        .find_map(|turn| turn.open_question())
                })
                .flatten()
        })
    }

    #[cfg(test)]
    pub fn on_answer(&self, id: &str, approved: bool, always: bool, in_app: bool) {
        self.on_answer_with_drafts(Confirmation {
            typed: None,
            id: id.to_owned(),
            approved,
            in_app,
            always,
            drafts: None,
            groups: None,
        });
    }

    pub fn on_answer_with_drafts(&self, confirmation: Confirmation) {
        if self.voice.is_none() {
            let turn = self.typed_contexts().into_iter().find(|turn| {
                lock(&turn.state)
                    .ask
                    .as_ref()
                    .is_some_and(|ask| ask.prompt.id == confirmation.id)
            });
            if let Some(turn) = turn {
                turn.on_answer_with_drafts(confirmation);
                return;
            }
        }
        let Confirmation {
            typed,
            id,
            approved,
            in_app,
            always,
            drafts,
            groups,
        } = confirmation;
        let pending = {
            let mut state = lock(&self.state);
            let Some(ask) = state.ask.as_ref().filter(|ask| ask.prompt.id == id) else {
                drop(state);
                log::debug!("agent: an answer for no open question is dropped");
                return;
            };
            let armed = ask.shown.elapsed() >= Duration::from_millis(agent::T3_ARMS_AFTER_MS);
            if approved && (ask.prompt.tier == Tier::T3 || typed.is_some()) && !armed {
                drop(state);
                log::warn!("agent: a YES to a question that cannot be undone came too early");
                return;
            }
            state.drafts = if approved { drafts } else { None };
            state.group_drafts = if approved { groups } else { None };
            state.take_ask()
        };
        if let Some(pending) = pending {
            log::info!(
                "agent: the question was answered ({})",
                if in_app { "main window" } else { "overlay" }
            );
            let always = approved && always;
            let _ = pending.answer.send(Answer {
                typed,
                approved,
                in_app,
                always,
            });
        }
    }

    pub(super) fn on_waiting_card(&self, params: &Value) {
        let Some(id) = params.get("waiting_session").and_then(Value::as_str) else {
            return;
        };
        let _transition = lock(&self.transitions);
        if let Some(turn) = self.typed_contexts().into_iter().find(|t| t.is_current(id)) {
            turn.leave_card_in_chat();
        }
    }

    pub(super) fn leave_card_in_chat(&self) {
        let mut state = lock(&self.state);
        if state.agent != Some(AgentStage::Speaking) && std::mem::take(&mut state.on_overlay) {
            drop(state);
            self.overlay.complete();
        }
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
            let shown = lock(&old.state).on_overlay;
            lock(&old.state).go_idle();
            old.set_cancel(false);
            old.forget_typed();
            if shown && self.phase() == Phase::Idle {
                self.overlay.hide();
            }
        }
    }

    pub(super) async fn answer_questions(
        &self,
        id: &str,
        mut reply: Result<Value, RpcError>,
        member: u64,
        conversation_id: Option<u64>,
    ) {
        let spoken = lock(&self.state).spoken_order.is_some();
        let mut asked = 0;
        loop {
            let notify = spoken || self.member_notifies(member).await;
            lock(&self.state).notify_overlay = notify;
            let may_ask = asked < MAX_QUESTIONS_IN_A_TURN;
            let Some((prompt, answer)) =
                self.show_reply(id, reply, may_ask, member, conversation_id)
            else {
                return;
            };
            asked += 1;
            let notify_member = (!spoken).then_some(member);
            let Some(answer) = self.await_answer(id, &prompt, answer, notify_member).await else {
                return;
            };
            let mut params = json!({ "id": prompt.id, "approved": answer.approved });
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
