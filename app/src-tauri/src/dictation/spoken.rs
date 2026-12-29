use super::*;

fn spoken_notice(params: &Value) -> Option<Notice> {
    match params.get("state")?.as_str()? {
        "done" => Some(notices::SPOKEN_DONE),
        "answered" => Some(notices::SPOKEN_ANSWERED),
        "waiting" => Some(notices::SPOKEN_WAITING),
        "failed" => Some(notices::SPOKEN_FAILED),
        _ => None,
    }
}

impl<C: CoreApi, O: OverlayApi, P: Paster, S: CancelSwitch> DictationController<C, O, P, S> {
    pub(super) fn on_spoken(&self, params: &Value) {
        let Some(notice) = spoken_notice(params) else {
            log::debug!("agent.spoken ignored: {params}");
            return;
        };
        if params.get("open").and_then(Value::as_bool) == Some(true) && self.app_in_front() {
            return;
        }
        let _transition = lock(&self.transitions);
        let waiting = lock(&self.state).spoken.replace(notice).is_some();
        if self.say_spoken() || waiting {
            return;
        }
        let this = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(FRONT_POLL).await;
                let _transition = lock(&this.transitions);
                if this.say_spoken() {
                    return;
                }
            }
        });
    }

    fn say_spoken(&self) -> bool {
        let notice = {
            let mut state = lock(&self.state);
            if state.spoken.is_none() {
                return true;
            }
            if state.phase != Phase::Idle || self.overlay.notice_stands() {
                return false;
            }
            state.spoken.take()
        };
        if let Some(notice) = notice {
            self.show(notice);
        }
        true
    }
}
