use super::*;

impl<C: CoreApi, O: OverlayApi, P: Paster, S: CancelSwitch> DictationController<C, O, P, S> {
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
        let turn = self.own_turn(&id, member, Some(conversation), false);
        log::info!("agent: a turn that nothing waited for asks the owner");
        let reply = Ok(params.clone());
        tokio::spawn(async move {
            turn.answer_questions(&id, reply, member, Some(conversation), false)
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
        desktop: bool,
    ) {
        let mut asked = 0;
        loop {
            let notify = desktop || self.member_notifies(member).await;
            lock(&self.state).notify_overlay = notify;
            let may_ask = asked < MAX_QUESTIONS_IN_A_TURN;
            let Some((prompt, answer)) =
                self.show_reply(id, reply, may_ask, member, conversation_id)
            else {
                return;
            };
            asked += 1;
            let notify_member = (!desktop).then_some(member);
            let Some(answer) = self.await_answer(id, &prompt, answer, notify_member).await else {
                return;
            };
            let mut params = json!({ "id": prompt.id, "approved": answer.approved });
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
