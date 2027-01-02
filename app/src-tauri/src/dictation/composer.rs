use super::*;
use tauri::ipc::Channel;

#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum DraftEvent {
    Words(String),
    Level { level: f32 },
    Notice { notice: String },
    Status { phase: DictationPhase },
}

#[derive(Clone)]
pub struct VoiceBox {
    pub id: u32,
    channel: Channel<DraftEvent>,
    conversation: Option<(u64, u64)>,
    visible: bool,
    keep: bool,
}

impl std::fmt::Debug for VoiceBox {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("VoiceBox").field(&self.id).finish()
    }
}

impl PartialEq for VoiceBox {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
    }
}

impl VoiceBox {
    pub fn new(id: u32, channel: Channel<DraftEvent>, conversation: Option<(u64, u64)>) -> Self {
        Self {
            id,
            channel,
            conversation,
            visible: true,
            keep: conversation.is_none(),
        }
    }

    fn notify(&self, text: &str) -> bool {
        self.visible
            && self
                .channel
                .send(DraftEvent::Notice {
                    notice: text.to_owned(),
                })
                .is_ok()
    }

    fn status(&self, phase: DictationPhase) {
        let _ = self.channel.send(DraftEvent::Status { phase });
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum ComposerEdge {
    Start(VoiceBox),
    Down(u32),
    Up(u32),
    Cancel(u32),
    Keep(u32),
    Visible(u32, bool),
}

impl ComposerEdge {
    pub(super) fn unavailable(&self, text: &str) {
        if let Self::Start(target) = self {
            target.notify(text);
            target.status(DictationPhase::Failed);
        }
    }

    pub fn discard(&self) {
        if let Self::Start(target) = self {
            target.status(DictationPhase::Cancelled);
        }
    }
}

impl<C: CoreApi, O: OverlayApi, P: Paster, S: CancelSwitch> DictationController<C, O, P, S> {
    pub(super) fn composer_edge(&self, edge: ComposerEdge, now_ms: u64) -> Option<JoinHandle<()>> {
        if let ComposerEdge::Start(target) = edge {
            let conversation = target.conversation;
            {
                let mut state = lock(&self.state);
                if state.phase != Phase::Idle {
                    drop(state);
                    target.status(DictationPhase::Cancelled);
                    return None;
                }
                state.composer = Some(target);
            }
            let start = match conversation {
                Some((member, id)) => self.agent_down(now_ms, member, Some(id)),
                None => self.agent_down(now_ms, 0, None),
            };
            if start.is_none() {
                self.report_composer(DictationPhase::Cancelled);
            }
            return start;
        }
        let id = lock(&self.state).composer.as_ref()?.id;
        match edge {
            ComposerEdge::Down(key) if id == key => self.agent_down(now_ms, 0, None),
            ComposerEdge::Up(key) if id == key => self.agent_up(now_ms),
            ComposerEdge::Cancel(key) if id == key => self.cancel_current(),
            ComposerEdge::Keep(key) if id == key => {
                let mut state = lock(&self.state);
                if state.phase != Phase::Recording {
                    return None;
                }
                state.composer.as_mut()?.keep = true;
                state.agent_holdtap.reset();
                drop(state);
                self.stop_agent(now_ms)
            }
            ComposerEdge::Visible(key, visible) if id == key => {
                self.sync_composer(Some(visible));
                None
            }
            _ => None,
        }
    }

    pub(super) fn report_composer(&self, phase: DictationPhase) -> bool {
        let target = {
            let mut state = lock(&self.state);
            match phase {
                DictationPhase::Listening | DictationPhase::Processing => state.composer.clone(),
                _ => state.composer.take(),
            }
        };
        if let Some(target) = target {
            target.status(phase);
            return true;
        }
        false
    }

    fn composer_in_front(&self, target: &VoiceBox) -> bool {
        target.visible && self.front.as_ref().is_none_or(|front| front())
    }

    pub(super) fn hears(&self, session: &str, kind: Kind) {
        let _transition = lock(&self.transitions);
        if !self.is_current(session) {
            return;
        }
        let (recording, desktop) = {
            let state = lock(&self.state);
            (state.phase == Phase::Recording, state.composer.is_none())
        };
        match kind {
            Kind::Agent if !desktop => {
                self.sync_composer(None);
            }
            Kind::Agent => {
                lock(&self.state).on_overlay = true;
                if recording {
                    self.overlay
                        .greet(notices::GREETING.text(&self.language.get()));
                } else {
                    self.overlay.show(Mode::Thinking);
                }
            }
            Kind::Dictation if recording => self.overlay.show(Mode::Listening),
            Kind::Dictation => self.overlay.show(Mode::Thinking),
        }
        if recording {
            self.tell(DictationPhase::Listening, kind == Kind::Agent);
        }
    }

    pub(super) fn sync_composer(&self, requested: Option<bool>) -> bool {
        let mut state = lock(&self.state);
        let Some(target) = state.composer.as_mut() else {
            return false;
        };
        if let Some(visible) = requested {
            target.visible = visible;
        }
        let visible = self.composer_in_front(target);
        if state.on_overlay == visible {
            state.on_overlay = !visible;
            let phase = state.phase;
            drop(state);
            if visible {
                self.overlay.hide();
            } else {
                self.overlay.show(if phase == Phase::Recording {
                    Mode::Listening
                } else {
                    Mode::Thinking
                });
            }
        }
        visible
    }

    pub(super) fn composer_notice(&self, notice: Notice) -> bool {
        let target = lock(&self.state).composer.clone();
        target.is_some_and(|target| {
            self.composer_in_front(&target)
                && (notice == notices::NO_SOUND || target.notify(notice.text(&self.language.get())))
        })
    }

    pub(super) fn recording_failed(&self, agent: bool, notice: Option<Notice>) {
        let inside = agent && notice.is_some_and(|reason| self.composer_notice(reason));
        self.tell(DictationPhase::Failed, agent);
        if !inside {
            match notice {
                Some(reason) => self.show(reason),
                None => self.overlay.hide(),
            }
        }
    }

    pub(super) fn on_voice_level(&self, level: f32) {
        let state = lock(&self.state);
        if state.phase != Phase::Recording {
            return;
        }
        let channel = state.composer.as_ref().map(|target| target.channel.clone());
        drop(state);
        if let Some(channel) = channel
            && self.sync_composer(None)
        {
            let _ = channel.send(DraftEvent::Level { level });
            return;
        }
        self.overlay.level(level);
    }

    pub(super) fn question_or_draft(&self, id: &str, question: &str) -> Option<VoiceExtra> {
        let _transition = lock(&self.transitions);
        let mut state = lock(&self.state);
        if state.session.as_ref()?.id != id {
            return None;
        }
        let extra = state.voice_extra.take().unwrap_or_default();
        let target = state.composer.take();
        if target
            .as_ref()
            .is_some_and(|target| target.keep || question.is_empty())
        {
            let shown = state.on_overlay;
            state.go_idle();
            self.set_cancel(false);
            drop(state);
            if shown {
                if question.is_empty() {
                    self.overlay.hide();
                } else {
                    self.overlay.complete();
                }
            }
            if let Some(target) = target {
                let _ = target.channel.send(DraftEvent::Words(question.to_owned()));
            }
            return None;
        }
        state.agent = Some(AgentStage::Thinking);
        drop(state);
        if let Some(target) = target {
            target.status(DictationPhase::Pasted);
        }
        Some(extra)
    }

    pub(super) fn agent_up(&self, now_ms: u64) -> Option<JoinHandle<()>> {
        let action = lock(&self.state).agent_holdtap.on_up();
        match action {
            Action::StopRecording => self.stop_agent(now_ms),
            Action::StartRecording | Action::None => None,
        }
    }

    pub(super) fn agent_down(
        &self,
        now_ms: u64,
        member: u64,
        conversation_id: Option<u64>,
    ) -> Option<JoinHandle<()>> {
        let mode = self.mode.get();
        let action = {
            let mut state = lock(&self.state);
            if state.phase == Phase::Processing {
                log::debug!("agent key ignored: still processing the last one");
                return None;
            }
            if state.phase == Phase::Recording
                && state.kind() == Some(Kind::Dictation)
                && (!state.holdtap.is_held()
                    || now_ms.saturating_sub(state.started_ms) >= CHORD_CANCELS_WITHIN_MS)
            {
                log::debug!("agent key ignored: a dictation is under way");
                return None;
            }
            state.agent_holdtap.on_down(mode)
        };
        match action {
            Action::StartRecording => {
                log::info!("agent: listening ({} mode)", mode.as_str());
                self.start_in(Kind::Agent, now_ms, member, conversation_id)
            }
            Action::StopRecording => {
                log::info!("agent: stopping");
                self.stop_agent(now_ms)
            }
            Action::None => None,
        }
    }

    pub(super) fn stop_agent(&self, now_ms: u64) -> Option<JoinHandle<()>> {
        let (session, wait, composer, shown) = {
            let mut state = lock(&self.state);
            if state.phase != Phase::Recording || state.kind() != Some(Kind::Agent) {
                return None;
            }
            let session = state.session.clone()?;
            state.phase = Phase::Processing;
            self.set_cancel(false);
            state.agent = Some(AgentStage::Transcribing);
            state.media.end();
            (
                session,
                stop_timeout(&state, now_ms),
                state.composer.is_some(),
                state.on_overlay,
            )
        };
        let target = if composer && session.conversation_id.is_none() {
            None
        } else {
            self.paster.foreground()
        };
        if shown {
            self.overlay.set_mode(Mode::Thinking);
        }
        self.tell(DictationPhase::Processing, true);

        let this = self.clone();
        Some(tokio::spawn(async move {
            this.agent_turn(session, target, wait).await;
        }))
    }
}
