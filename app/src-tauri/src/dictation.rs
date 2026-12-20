use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle;

use crate::agent::{self, Reply};
use crate::background::ReportStage;
use crate::commands::DictationPhase;
use crate::core_process::{CORE_DOWN, CORE_RESTARTED, dictation_stop_timeout, tidy_timeout};
use crate::device_settings::DictationMode;
use crate::holdtap::{Action, HoldTap};
use crate::hotkey::{CancelSwitch, HotkeyEvent};
use crate::learn::AfterPaste;
use crate::media::{MediaHold, MediaPauser};
use crate::notices::{self, LanguageCell, Notice};
use crate::overlay::{AskPrompt, Confirmation, Mode, OverlayApi, Progress, Stage, Tier};
use crate::paste::{CopyReason, PasteDelivery, PasteOutcome, Paster, Selection, Target};
use crate::rpc::{CORE_EXITED, CoreApi, Notification, RpcError, TIMEOUT, lock};

const BUSY: i64 = 1003;
const NO_MICROPHONE: i64 = 1004;
const NOT_CONFIGURED: i64 = 1001;
const NO_LOCAL_MODEL: i64 = 1006;
const CHORD_CANCELS_WITHIN_MS: u64 = 1000;
const TIDY_MAX_CHARS: usize = 30_000;
const TIDY_CHARS_PER_SECOND: f32 = 5.0;

#[derive(Clone, Debug, Default)]
pub struct ModeCell(Arc<Mutex<DictationMode>>);

impl ModeCell {
    pub fn get(&self) -> DictationMode {
        *lock(&self.0)
    }

    pub fn set(&self, mode: DictationMode) {
        *lock(&self.0) = mode;
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Idle,
    Recording,
    Processing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Dictation,
    Agent,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AgentStage {
    Listening,
    Transcribing,
    Thinking,
    Asking,
    Confirming,
    Speaking,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Started {
    Pending,
    Yes,
    Failed,
}

#[derive(Clone)]
struct Session {
    id: String,
    kind: Kind,
    member: u64,
    conversation_id: Option<u64>,
    quick: bool,
    started: watch::Receiver<Started>,
}

impl Session {
    async fn start_succeeded(&self) -> bool {
        let mut started = self.started.clone();
        let answer = started
            .wait_for(|started| *started != Started::Pending)
            .await
            .map(|started| *started);
        matches!(answer, Ok(Started::Yes))
    }
}

struct PendingAsk {
    prompt: AskPrompt,
    shown: tokio::time::Instant,
    answer: oneshot::Sender<Answer>,
}

impl PendingAsk {
    fn remaining(&self) -> AskPrompt {
        let spent = u64::try_from(self.shown.elapsed().as_millis()).unwrap_or(u64::MAX);
        let mut prompt = self.prompt.clone();
        if prompt.timeout_ms != 0 {
            prompt.timeout_ms = prompt.timeout_ms.saturating_sub(spent).max(1);
        }
        prompt
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Answer {
    approved: bool,
    in_app: bool,
    always: bool,
}

impl Answer {
    const NO: Self = Self {
        approved: false,
        in_app: false,
        always: false,
    };
}

pub const MAX_QUESTIONS_IN_A_TURN: usize = 12;

#[derive(Clone, Debug, PartialEq)]
pub enum QuestionNews {
    Open(Box<AskPrompt>),
    Closed(String),
}

pub type QuestionReport = Arc<dyn Fn(QuestionNews) + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Busy;

pub struct TypedQuestion<'a> {
    pub intent: Option<String>,
    pub text: &'a str,
    pub attachments: Vec<Value>,
    pub member: u64,
    pub request_id: Option<String>,
    pub replace_turn_id: Option<u64>,
    pub resume_turn_id: Option<u64>,
    pub quote: Option<Value>,
    pub conversation_id: Option<u64>,
    pub quick: bool,
}

#[derive(Default)]
pub struct VoiceExtra {
    pub text: String,
    pub attachments: Vec<Value>,
    pub quote: Option<Value>,
}

struct AgentQuestion<'a> {
    intent: Option<String>,
    text: &'a str,
    target_app: Option<String>,
    source: Option<&'a str>,
    attachments: Vec<Value>,
    member: u64,
    replace_turn_id: Option<u64>,
    resume_turn_id: Option<u64>,
    quote: Option<Value>,
    conversation_id: Option<u64>,
    quick: bool,
    transcript_ms: Option<f64>,
}

pub trait Desk: Send + Sync {
    fn ask_typed(
        &self,
        text: &str,
        attachments: Vec<Value>,
        member: u64,
        request_id: Option<String>,
        replace_turn_id: Option<u64>,
        quote: Option<Value>,
    ) -> Result<JoinHandle<Option<RpcError>>, Busy>;
    fn ask_conversation(
        &self,
        question: TypedQuestion<'_>,
    ) -> Result<JoinHandle<Option<RpcError>>, Busy> {
        self.ask_typed(
            question.text,
            question.attachments,
            question.member,
            question.request_id,
            question.replace_turn_id,
            question.quote,
        )
    }
    fn retract(
        &self,
        session: String,
        member: u64,
        turn_id: Option<u64>,
    ) -> JoinHandle<Result<Value, RpcError>>;
    fn voice_composed(&self, member: u64, conversation: u64, extra: VoiceExtra) -> bool;
    fn open_question(&self) -> Option<AskPrompt>;
}

#[derive(Clone)]
pub struct DeskHandle(pub Arc<dyn Desk>);

pub type AppFront = Arc<dyn Fn() -> bool + Send + Sync>;

pub type MicrophoneGate = Arc<dyn Fn() -> Option<Notice> + Send + Sync>;

const FRONT_POLL: Duration = Duration::from_millis(250);

pub const TYPED_SOURCE: &str = "app";

pub const QUICK_DESTINATION: &str = "quick";

struct State {
    phase: Phase,
    holdtap: HoldTap,
    agent_holdtap: HoldTap,
    session: Option<Session>,
    agent: Option<AgentStage>,
    ask: Option<PendingAsk>,
    drafts: Option<Vec<Value>>,
    group_drafts: Option<Vec<Value>>,
    voice_extra: Option<VoiceExtra>,
    started_ms: u64,
    paste_generation: u64,
    shown: Vec<Notice>,
    down_noticed: bool,
    media: MediaHold,
    questions: Option<QuestionReport>,
    on_overlay: bool,
    notify_overlay: bool,
    quick_order: Option<u64>,
    reading: Option<(String, String)>,
    speech: u64,
}

#[derive(Default)]
struct QuickLedger {
    asked: AtomicU64,
    presented: AtomicU64,
}

type TypedTurns = Arc<Mutex<BTreeMap<String, Arc<Mutex<State>>>>>;

impl State {
    fn kind(&self) -> Option<Kind> {
        self.session.as_ref().map(|session| session.kind)
    }

    fn go_idle(&mut self) -> Option<Session> {
        self.media.end();
        self.phase = Phase::Idle;
        self.holdtap.reset();
        self.agent_holdtap.reset();
        self.agent = None;
        self.on_overlay = false;
        self.reading = None;
        self.speech += 1;
        self.drafts = None;
        self.group_drafts = None;
        self.voice_extra = None;
        self.take_ask();
        self.session.take()
    }

    fn open_ask(&mut self, ask: PendingAsk) {
        if let Some(report) = &self.questions {
            report(QuestionNews::Open(Box::new(ask.prompt.clone())));
        }
        self.ask = Some(ask);
    }

    fn take_ask(&mut self) -> Option<PendingAsk> {
        let ask = self.ask.take();
        if let (Some(ask), Some(report)) = (&ask, &self.questions) {
            report(QuestionNews::Closed(ask.prompt.id.clone()));
        }
        ask
    }
}

pub type PhaseReport = Arc<dyn Fn(DictationPhase, bool, Option<u64>) + Send + Sync>;

pub type VoiceLevelReport = Arc<dyn Fn(f32) + Send + Sync>;

pub struct DictationController<C: CoreApi, O: OverlayApi, P: Paster, S: CancelSwitch> {
    core: Arc<C>,
    overlay: Arc<O>,
    paster: Arc<P>,
    cancel: Arc<S>,
    mode: ModeCell,
    language: LanguageCell,
    state: Arc<Mutex<State>>,
    typed: TypedTurns,
    voice: Option<Arc<Mutex<State>>>,
    cancel_owners: Arc<Mutex<BTreeSet<(bool, String)>>>,
    cancel_owner: String,
    transitions: Arc<Mutex<()>>,
    after_paste: Option<Arc<dyn AfterPaste>>,
    phase_report: Option<PhaseReport>,
    voice_level: Option<VoiceLevelReport>,
    front: Option<AppFront>,
    quick: Arc<QuickLedger>,
    microphone: Option<MicrophoneGate>,
}

impl<C: CoreApi, O: OverlayApi, P: Paster, S: CancelSwitch> Clone
    for DictationController<C, O, P, S>
{
    fn clone(&self) -> Self {
        Self {
            core: self.core.clone(),
            overlay: self.overlay.clone(),
            paster: self.paster.clone(),
            cancel: self.cancel.clone(),
            mode: self.mode.clone(),
            language: self.language.clone(),
            state: self.state.clone(),
            typed: self.typed.clone(),
            voice: self.voice.clone(),
            cancel_owners: self.cancel_owners.clone(),
            cancel_owner: self.cancel_owner.clone(),
            transitions: self.transitions.clone(),
            after_paste: self.after_paste.clone(),
            phase_report: self.phase_report.clone(),
            voice_level: self.voice_level.clone(),
            front: self.front.clone(),
            quick: self.quick.clone(),
            microphone: self.microphone.clone(),
        }
    }
}

impl<C: CoreApi, O: OverlayApi, P: Paster, S: CancelSwitch> DictationController<C, O, P, S> {
    pub fn new(
        core: Arc<C>,
        overlay: Arc<O>,
        paster: Arc<P>,
        cancel: Arc<S>,
        mode: ModeCell,
    ) -> Self {
        Self {
            core,
            overlay,
            paster,
            cancel,
            mode,
            language: LanguageCell::default(),
            state: Arc::new(Mutex::new(State {
                phase: Phase::Idle,
                holdtap: HoldTap::new(),
                agent_holdtap: HoldTap::new(),
                session: None,
                agent: None,
                ask: None,
                drafts: None,
                group_drafts: None,
                voice_extra: None,
                started_ms: 0,
                paste_generation: 0,
                shown: Vec::new(),
                down_noticed: false,
                media: MediaHold::default(),
                questions: None,
                on_overlay: false,
                notify_overlay: true,
                quick_order: None,
                reading: None,
                speech: 0,
            })),
            transitions: Arc::new(Mutex::new(())),
            typed: Arc::new(Mutex::new(BTreeMap::new())),
            voice: None,
            cancel_owners: Arc::new(Mutex::new(BTreeSet::new())),
            cancel_owner: String::new(),
            after_paste: None,
            phase_report: None,
            voice_level: None,
            front: None,
            quick: Arc::new(QuickLedger::default()),
            microphone: None,
        }
    }

    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn with_microphone_gate(mut self, gate: MicrophoneGate) -> Self {
        self.microphone = Some(gate);
        self
    }

    pub fn with_app_front(mut self, front: AppFront) -> Self {
        self.front = Some(front);
        self
    }

    fn cancels_immediately(&self) -> bool {
        let state = lock(&self.state);
        state.phase != Phase::Idle
            && (state.agent.is_none()
                || matches!(
                    state.agent,
                    Some(AgentStage::Listening | AgentStage::Transcribing)
                ))
    }

    fn app_shows_question(&self) -> bool {
        self.front.as_ref().is_some_and(|front| front())
    }

    fn app_owns_question(&self) -> bool {
        let state = lock(&self.state);
        !state.notify_overlay
            || (self.app_shows_question()
                && state.quick_order.is_none()
                && (self.voice.is_some()
                    || state
                        .session
                        .as_ref()
                        .is_some_and(|session| session.conversation_id.is_some())))
    }

    fn question_on_overlay(&self, call: impl FnOnce(&O)) -> bool {
        if self.app_owns_question() {
            let shown = std::mem::replace(&mut lock(&self.state).on_overlay, false);
            if shown {
                self.overlay.hide();
            }
            return false;
        }
        if !self.overlay_available() {
            return false;
        }
        self.claim_typed_overlay();
        lock(&self.state).on_overlay = true;
        call(&self.overlay);
        true
    }

    fn typed_contexts(&self) -> Vec<Self> {
        let turns: Vec<_> = lock(&self.typed)
            .iter()
            .map(|(id, state)| (id.clone(), state.clone()))
            .collect();
        turns
            .into_iter()
            .map(|(id, state)| {
                let mut turn = self.clone();
                turn.voice = Some(self.voice.as_ref().unwrap_or(&self.state).clone());
                turn.state = state;
                turn.cancel_owner = id;
                turn
            })
            .collect()
    }

    fn set_cancel(&self, on: bool) {
        let mut owners = lock(&self.cancel_owners);
        let owner = (self.voice.is_some(), self.cancel_owner.clone());
        if on {
            owners.insert(owner);
        } else {
            owners.remove(&owner);
        }
        self.cancel.set(!owners.is_empty());
    }

    fn overlay_available(&self) -> bool {
        let Some(voice) = &self.voice else {
            return true;
        };
        if lock(voice).phase != Phase::Idle {
            return false;
        }
        let others: Vec<_> = self
            .typed_contexts()
            .into_iter()
            .filter(|turn| turn.cancel_owner != self.cancel_owner)
            .collect();
        if others.iter().any(|turn| {
            let state = lock(&turn.state);
            state.on_overlay && state.agent != Some(AgentStage::Speaking)
        }) {
            return false;
        }
        true
    }

    fn claim_typed_overlay(&self) {
        if self.voice.is_some() {
            for turn in self.typed_contexts() {
                if turn.cancel_owner != self.cancel_owner {
                    lock(&turn.state).on_overlay = false;
                }
            }
        }
    }

    fn take_voice_overlay(&self) {
        let mut shown = false;
        for turn in self.typed_contexts() {
            let was = std::mem::replace(&mut lock(&turn.state).on_overlay, false);
            shown |= was && !turn.hold_answer();
        }
        if shown {
            self.overlay.hide();
        }
    }

    fn hold_answer(&self) -> bool {
        let (id, round) = {
            let mut state = lock(&self.state);
            if state.quick_order.is_none()
                || state.agent != Some(AgentStage::Speaking)
                || state.reading.is_none()
            {
                return false;
            }
            let Some(id) = state.session.as_ref().map(|session| session.id.clone()) else {
                return false;
            };
            state.speech += 1;
            (id, state.speech)
        };
        log::info!("agent: a recording takes the overlay; the answer waits");
        self.wait_for_overlay(&id, round);
        true
    }

    fn quick_superseded(&self, order: u64) -> bool {
        self.quick.presented.load(Ordering::SeqCst) > order
            || self
                .typed_contexts()
                .iter()
                .any(|turn| lock(&turn.state).quick_order > Some(order))
    }

    fn wait_for_overlay(&self, id: &str, round: u64) {
        let (this, id) = (self.clone(), id.to_owned());
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(FRONT_POLL).await;
                let _transition = lock(&this.transitions);
                let (order, reading) = {
                    let state = lock(&this.state);
                    let waiting = state.agent == Some(AgentStage::Speaking)
                        && state.speech == round
                        && state
                            .session
                            .as_ref()
                            .is_some_and(|session| session.id == id);
                    match (waiting, state.quick_order, state.reading.clone()) {
                        (true, Some(order), Some(reading)) => (order, reading),
                        _ => return,
                    }
                };
                if this.quick_superseded(order) {
                    this.end_session(&id);
                    return;
                }
                if !this.overlay_available() {
                    continue;
                }
                this.claim_typed_overlay();
                let round = {
                    let mut state = lock(&this.state);
                    state.on_overlay = true;
                    state.speech += 1;
                    state.speech
                };
                log::info!("agent: the overlay is free; the held answer is shown");
                this.overlay.say(&reading.0, &reading.1);
                this.finish_after_reading(&id, &reading.1, round);
                return;
            }
        });
    }

    fn forget_typed(&self) {
        if self.voice.is_some() {
            lock(&self.typed).remove(&self.cancel_owner);
        }
    }

    pub fn with_phase_report(mut self, report: PhaseReport) -> Self {
        self.phase_report = Some(report);
        self
    }

    pub fn with_voice_level(mut self, report: VoiceLevelReport) -> Self {
        self.voice_level = Some(report);
        self
    }

    pub fn with_question_report(self, report: QuestionReport) -> Self {
        lock(&self.state).questions = Some(report);
        self
    }

    fn tell(&self, phase: DictationPhase, agent: bool) {
        if let Some(report) = &self.phase_report {
            let member = lock(&self.state)
                .session
                .as_ref()
                .map(|session| session.member);
            report(phase, agent, member.filter(|member| agent && *member != 0));
        }
    }

    pub fn with_media(self, media: Arc<dyn MediaPauser>) -> Self {
        lock(&self.state).media = MediaHold::new(media);
        self
    }

    pub fn with_after_paste(mut self, hook: Arc<dyn AfterPaste>) -> Self {
        self.after_paste = Some(hook);
        self
    }

    pub fn with_language(mut self, language: LanguageCell) -> Self {
        self.language = language;
        self
    }

    pub fn phase(&self) -> Phase {
        lock(&self.state).phase
    }

    fn is_quiet(&self) -> bool {
        let state = lock(&self.state);
        state.phase == Phase::Idle || state.agent == Some(AgentStage::Speaking)
    }

    pub fn on_hotkey(&self, ev: HotkeyEvent, now_ms: u64) -> Option<JoinHandle<()>> {
        let _transition = lock(&self.transitions);
        match ev {
            HotkeyEvent::DictationDisabled => {
                let mut state = lock(&self.state);
                state.paste_generation += 1;
                state.holdtap.reset();
                if state.kind() != Some(Kind::Dictation) {
                    return None;
                }
                drop(state);
                self.cancel_current()
            }
            HotkeyEvent::CancelKey | HotkeyEvent::CancelReset => None,
            HotkeyEvent::DictationDown => {
                self.end_speaking();
                let mode = self.mode.get();
                let action = {
                    let mut state = lock(&self.state);
                    if state.phase == Phase::Processing {
                        log::debug!("dictation key ignored: still processing the last one");
                        return None;
                    }
                    if state.kind() == Some(Kind::Agent) {
                        if state.agent_holdtap.on_stop_key() != Action::StopRecording {
                            log::debug!("dictation key ignored: Raphael is listening");
                            return None;
                        }
                        drop(state);
                        log::info!("agent: stopping (dictation key)");
                        return self.stop_agent(now_ms);
                    }
                    state.holdtap.on_down(mode)
                };
                self.act(action, now_ms)
            }
            HotkeyEvent::DictationUp => {
                let action = lock(&self.state).holdtap.on_up();
                self.act(action, now_ms)
            }
            HotkeyEvent::AgentDown => self.agent_down(now_ms, 0, None),
            HotkeyEvent::ConversationDown {
                member,
                conversation,
                quick,
            } => self.agent_down(now_ms, member, Some((conversation, quick))),
            HotkeyEvent::AgentUp => {
                let action = lock(&self.state).agent_holdtap.on_up();
                match action {
                    Action::StopRecording => {
                        log::info!("agent: stopping");
                        self.stop_agent(now_ms)
                    }
                    Action::StartRecording | Action::None => None,
                }
            }
            HotkeyEvent::Cancel => self.cancel_current(),
            HotkeyEvent::PasteLast => {
                if self.chord_question_waits(now_ms) {
                    log::debug!("paste-last key ignored: Raphael is asking");
                    return None;
                }
                Some(self.paste_last_at(now_ms))
            }
            HotkeyEvent::Tidy => {
                if self.chord_question_waits(now_ms) {
                    log::debug!("tidy key ignored: Raphael is asking");
                    return None;
                }
                self.tidy_at(now_ms)
            }
        }
    }

    fn question_waits(&self) -> bool {
        lock(&self.state).agent == Some(AgentStage::Asking)
            || (self.phase() == Phase::Idle
                && self
                    .typed_contexts()
                    .iter()
                    .any(|turn| lock(&turn.state).agent == Some(AgentStage::Asking)))
    }

    fn chord_question_waits(&self, now_ms: u64) -> bool {
        let fresh_chord = {
            let state = lock(&self.state);
            state.phase == Phase::Recording
                && state.kind() == Some(Kind::Dictation)
                && now_ms.saturating_sub(state.started_ms) < CHORD_CANCELS_WITHIN_MS
        };
        self.question_waits()
            || (fresh_chord
                && self
                    .typed_contexts()
                    .iter()
                    .any(|turn| lock(&turn.state).agent == Some(AgentStage::Asking)))
    }

    pub fn on_level(&self, level: f32) {
        let _transition = lock(&self.transitions);
        if self.phase() == Phase::Recording {
            let question = lock(&self.state).kind() == Some(Kind::Agent);
            self.overlay.level(level);
            if let (true, Some(report)) = (question, &self.voice_level) {
                report(level);
            }
        }
    }

    pub fn on_notification(&self, notification: &Notification, now_ms: u64) {
        match notification.method.as_str() {
            "audio.level" => {
                if let Some(level) = notification.params.get("level").and_then(Value::as_f64) {
                    self.on_level(level as f32);
                }
            }
            "dictation.progress" => self.on_progress(&notification.params),
            "agent.progress" => self.on_agent_progress(&notification.params),
            "dictation.silence" => drop(self.on_silence(&notification.params, now_ms)),
            "dictation.sound" => self.on_sound(&notification.params),
            CORE_RESTARTED => {
                self.on_core_restarted();
                self.overlay
                    .notice(notices::CORE_RECOVERED.text(&self.language.get()));
            }
            CORE_DOWN => self.on_core_down(),
            _ => {}
        }
    }

    fn on_agent_progress(&self, params: &Value) {
        let Some(session) = params.get("session_id").and_then(Value::as_str) else {
            return;
        };
        let Some(text) = params
            .get("text")
            .and_then(Value::as_str)
            .filter(|text| !text.trim().is_empty())
        else {
            return;
        };
        let language = params
            .get("language")
            .and_then(Value::as_str)
            .unwrap_or("zh-TW");
        let _transition = lock(&self.transitions);
        if self.is_current(session) && lock(&self.state).agent == Some(AgentStage::Thinking) {
            self.question_on_overlay(|overlay| overlay.step(text, language));
            return;
        }
        let quick = self.typed_contexts().into_iter().find(|turn| {
            let state = lock(&turn.state);
            state.quick_order.is_some()
                && state.on_overlay
                && state.agent == Some(AgentStage::Thinking)
                && state
                    .session
                    .as_ref()
                    .is_some_and(|current| current.id == session)
        });
        if let Some(turn) = quick {
            turn.question_on_overlay(|overlay| overlay.step(text, language));
        }
    }

    pub fn on_progress(&self, params: &Value) {
        let Some((session, progress)) = parse_progress(params) else {
            log::debug!("dictation.progress ignored: {params}");
            return;
        };
        let _transition = lock(&self.transitions);
        let current = {
            let state = lock(&self.state);
            state.phase == Phase::Processing
                && state.session.as_ref().is_some_and(|current| {
                    current.id == session
                        && (current.kind == Kind::Dictation || current.conversation_id.is_some())
                })
        };
        if current {
            self.overlay.progress(progress);
        }
    }

    pub fn on_silence(&self, params: &Value, now_ms: u64) -> Option<JoinHandle<()>> {
        let Some(session) = params.get("session_id").and_then(Value::as_str) else {
            log::debug!("dictation.silence ignored: {params}");
            return None;
        };
        let _transition = lock(&self.transitions);
        let kind = {
            let mut state = lock(&self.state);
            let current = state.phase == Phase::Recording
                && state
                    .session
                    .as_ref()
                    .is_some_and(|current| current.id == session);
            if !current {
                log::debug!("dictation.silence ignored: not the session that is recording");
                return None;
            }
            state.holdtap.reset();
            state.agent_holdtap.reset();
            state.kind()
        };
        match kind {
            Some(Kind::Dictation) => {
                log::info!("dictation: stopping (silence)");
                self.stop(now_ms)
            }
            Some(Kind::Agent) => {
                log::info!("agent: stopping (silence)");
                self.stop_agent(now_ms)
            }
            None => None,
        }
    }

    pub fn on_sound(&self, params: &Value) {
        let (Some(session), Some(heard)) = (
            params.get("session_id").and_then(Value::as_str),
            params.get("heard").and_then(Value::as_bool),
        ) else {
            log::debug!("dictation.sound ignored: {params}");
            return;
        };
        let _transition = lock(&self.transitions);
        {
            let state = lock(&self.state);
            let current = state.phase == Phase::Recording
                && state
                    .session
                    .as_ref()
                    .is_some_and(|current| current.id == session);
            let shown = match state.kind() {
                Some(Kind::Dictation) => true,
                Some(Kind::Agent) => state.on_overlay,
                None => false,
            };
            if !current || !shown {
                log::debug!("dictation.sound ignored: not a recording on the emblem");
                return;
            }
        }
        if heard {
            self.overlay.show(Mode::Listening);
        } else {
            log::info!("dictation: the microphone gives no sound");
            self.overlay
                .greet(notices::MIC_QUIET.text(&self.language.get()));
        }
    }

    pub fn on_core_restarted(&self) {
        lock(&self.state).down_noticed = false;
        self.reset();
    }

    pub fn on_core_down(&self) {
        self.reset();
    }

    fn reset(&self) {
        let _transition = lock(&self.transitions);
        for turn in self.typed_contexts() {
            let (shown, answer) = {
                let state = lock(&turn.state);
                (
                    state.on_overlay,
                    state.quick_order.is_some() && state.agent == Some(AgentStage::Speaking),
                )
            };
            lock(&turn.state).go_idle();
            turn.set_cancel(false);
            turn.forget_typed();
            if shown && !answer && self.phase() == Phase::Idle {
                self.overlay.hide();
            }
        }
        let (was, stage) = {
            let mut state = lock(&self.state);
            let before = (state.phase, state.agent);
            state.go_idle();
            self.set_cancel(false);
            before
        };
        if was != Phase::Idle {
            log::warn!("the core restarted during a session; it is lost");
            self.tell(DictationPhase::Failed, stage.is_some());
            if stage != Some(AgentStage::Speaking) {
                self.overlay.hide();
            }
        }
    }

    fn act(&self, action: Action, now_ms: u64) -> Option<JoinHandle<()>> {
        match action {
            Action::StartRecording => {
                log::info!("dictation: recording ({} mode)", self.mode.get().as_str());
                self.start(Kind::Dictation, now_ms, 0)
            }
            Action::StopRecording => {
                log::info!("dictation: stopping");
                self.stop(now_ms)
            }
            Action::None => None,
        }
    }

    fn start(&self, kind: Kind, now_ms: u64, member: u64) -> Option<JoinHandle<()>> {
        self.start_in(kind, now_ms, member, None)
    }

    fn start_in(
        &self,
        kind: Kind,
        now_ms: u64,
        member: u64,
        destination: Option<(u64, bool)>,
    ) -> Option<JoinHandle<()>> {
        if let Some(gate) = &self.microphone {
            let free = {
                let state = lock(&self.state);
                match state.phase {
                    Phase::Idle => true,
                    Phase::Recording => {
                        kind == Kind::Agent && state.kind() == Some(Kind::Dictation)
                    }
                    Phase::Processing => false,
                }
            };
            if free && let Some(notice) = gate() {
                log::info!("the microphone is not allowed for this app; nothing is recorded");
                self.tell(DictationPhase::Failed, kind == Kind::Agent);
                self.show(notice);
                return None;
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        let (answered, started) = watch::channel(Started::Pending);
        let replaced = {
            let mut state = lock(&self.state);
            let replaced = match state.phase {
                Phase::Idle => None,
                Phase::Recording
                    if kind == Kind::Agent && state.kind() == Some(Kind::Dictation) =>
                {
                    state.holdtap.reset();
                    state.session.take()
                }
                Phase::Recording | Phase::Processing => return None,
            };
            state.phase = Phase::Recording;
            state.session = Some(Session {
                id: id.clone(),
                kind,
                member,
                conversation_id: destination.map(|(id, _)| id),
                quick: destination.map_or(member == 0, |(_, quick)| quick),
                started,
            });
            state.agent = (kind == Kind::Agent).then_some(AgentStage::Listening);
            state.voice_extra = None;
            state.on_overlay = kind == Kind::Agent && replaced.is_some();
            state.started_ms = now_ms;
            self.set_cancel(true);
            state.media.begin();
            replaced
        };
        self.take_voice_overlay();
        if let Some(hook) = &self.after_paste {
            match kind {
                Kind::Dictation => hook.dictation_started(),
                Kind::Agent => hook.stop_watching(),
            }
        }
        let desktop = destination.is_none();
        match kind {
            Kind::Agent if desktop => {
                lock(&self.state).notify_overlay = true;
                let greeting = notices::GREETING.text(&self.language.get());
                self.question_on_overlay(|overlay| overlay.greet(greeting));
            }
            Kind::Agent => {
                {
                    let mut state = lock(&self.state);
                    state.notify_overlay = false;
                    state.on_overlay = true;
                }
                self.overlay.show(Mode::Listening);
            }
            Kind::Dictation => self.overlay.show(Mode::Listening),
        }
        self.tell(DictationPhase::Listening, kind == Kind::Agent);

        let ui_language = self.language.get();
        let this = self.clone();
        Some(tokio::spawn(async move {
            if let Some(old) = &replaced {
                cancel_after_start(this.core.as_ref(), old).await;
                if !this.is_current(&id) {
                    log::info!("the question was cancelled before it started; no dictation.start");
                    answered.send_replace(Started::Failed);
                    return;
                }
            }
            let params = match kind {
                Kind::Dictation => json!({ "session_id": id, "ui_language": ui_language }),
                Kind::Agent => {
                    json!({ "session_id": id, "purpose": "agent", "ui_language": ui_language })
                }
            };
            let reply = this.core.call("dictation.start", params).await;
            let Err(err) = reply else {
                answered.send_replace(Started::Yes);
                return;
            };
            match err.code {
                BUSY => log::error!(
                    "dictation.start: the core is busy with another dictation session ({err}); \
                     this dictation is dropped and the stuck session is cancelled"
                ),
                TIMEOUT => log::error!(
                    "dictation.start timed out ({err}); the core may start it late, so it is \
                     cancelled"
                ),
                _ => log::warn!("dictation.start failed: {err}"),
            }
            if matches!(err.code, BUSY | TIMEOUT) && this.is_current(&id) {
                recovery_cancel(this.core.as_ref()).await;
            }
            this.finish(&id, |this| this.show_failure(&err, kind == Kind::Agent));
            answered.send_replace(Started::Failed);
        }))
    }

    fn stop(&self, now_ms: u64) -> Option<JoinHandle<()>> {
        let (session, wait) = {
            let mut state = lock(&self.state);
            if state.phase != Phase::Recording || state.kind() != Some(Kind::Dictation) {
                return None;
            }
            let session = state.session.clone()?;
            state.phase = Phase::Processing;
            self.set_cancel(false);
            state.media.end();
            (session, stop_timeout(&state, now_ms))
        };
        let target = self.paster.foreground();
        self.overlay.set_mode(Mode::Thinking);
        self.tell(DictationPhase::Processing, false);

        let this = self.clone();
        Some(tokio::spawn(async move {
            if !session.start_succeeded().await {
                log::info!("dictation.start failed; no dictation.stop to send");
                return;
            }
            if !this.is_current(&session.id) {
                log::info!("the dictation was cancelled before it started; no dictation.stop");
                return;
            }
            let id = session.id;
            let target_app = target.as_ref().map(|target| target.process_name.clone());
            let reply = this
                .core
                .call_within(
                    "dictation.stop",
                    json!({ "session_id": id, "target_app": target_app }),
                    wait,
                )
                .await;
            if !this.is_current(&id) {
                log::info!("dropping the result of a dictation that was cancelled");
                return;
            }
            let reply = match reply {
                Ok(reply) => reply,
                Err(err) => {
                    log::warn!("dictation.stop failed: {err}");
                    this.finish(&id, |this| this.show_failure(&err, false));
                    return;
                }
            };
            let text = reply.get("text").and_then(Value::as_str).unwrap_or("");
            if text.is_empty() {
                let silent = reply
                    .get("silent")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if silent {
                    log::info!("the dictation has no text and the microphone was silent");
                    this.finish(&id, |this| {
                        this.tell(DictationPhase::Failed, false);
                        this.show(notices::NO_SOUND);
                    });
                } else {
                    log::info!("the dictation has no text; nothing to paste");
                    this.finish(&id, |this| {
                        this.tell(DictationPhase::Failed, false);
                        this.overlay.hide();
                    });
                }
                return;
            }
            {
                let _transition = lock(&this.transitions);
                if !this.is_current(&id) {
                    return;
                }
                this.overlay.progress(Progress::DONE);
            }
            let reason = reply
                .get("fallback_reason")
                .and_then(Value::as_str)
                .map(str::to_owned);

            let delivery = this
                .deliver(text.to_owned(), target.clone(), Some(&id))
                .await;
            let incomplete = reply
                .get("incomplete")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            this.finish(&id, |this| {
                let pasted = delivery
                    .as_ref()
                    .is_some_and(|item| item.outcome == PasteOutcome::Pasted);
                this.tell(
                    if pasted {
                        DictationPhase::Pasted
                    } else {
                        DictationPhase::Failed
                    },
                    false,
                );
                let fallback = if incomplete {
                    Some(notices::INCOMPLETE)
                } else {
                    match notices::notice_for_fallback(reason.as_deref()) {
                        Some(notices::NOT_CLEANED) => Some(notices::NOT_CLEANED),
                        other => this.first_time(other),
                    }
                };
                let language = reply
                    .get("ui_language")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or_else(|| this.language.get());
                this.report_in_language(delivery.as_ref(), fallback, true, &language);
                this.learn_after_paste(text, target.as_ref(), delivery);
            });
        }))
    }

    fn cancel_current(&self) -> Option<JoinHandle<()>> {
        if self.voice.is_none() && self.phase() == Phase::Idle {
            let turns = self.typed_contexts();
            if let Some(turn) = turns
                .iter()
                .find(|turn| lock(&turn.state).on_overlay)
                .or_else(|| turns.first())
            {
                return turn.cancel_current();
            }
        }
        let (session, stage, shown) = {
            let mut state = lock(&self.state);
            if state.phase == Phase::Idle {
                return None;
            }
            let stage = state.agent;
            if stage == Some(AgentStage::Asking) {
                let pending = state.take_ask();
                drop(state);
                log::info!("agent: Esc denies the question");
                if let Some(pending) = pending {
                    let _ = pending.answer.send(Answer::NO);
                }
                return None;
            }
            let shown = state.on_overlay;
            let session = state.go_idle();
            self.set_cancel(false);
            (session, stage, shown)
        };
        log::info!(
            "{}: cancelled",
            if stage.is_some() {
                "agent"
            } else {
                "dictation"
            }
        );
        if self.voice.is_none() || shown {
            self.overlay.hide();
        }
        self.forget_typed();
        self.tell(DictationPhase::Cancelled, stage.is_some());
        let session = session?;
        let core = self.core.clone();
        Some(tokio::spawn(async move {
            match stage {
                Some(AgentStage::Thinking | AgentStage::Confirming) => {
                    agent_cancel(core.as_ref(), &session.id).await
                }
                Some(AgentStage::Speaking) => {}
                _ => cancel_after_start(core.as_ref(), &session).await,
            }
        }))
    }

    fn paste_last_at(&self, now_ms: u64) -> JoinHandle<()> {
        if let Some(hook) = &self.after_paste {
            hook.stop_watching();
        }
        let (cancelled, generation) = {
            let mut state = lock(&self.state);
            let fresh = state.phase == Phase::Recording
                && state.kind() == Some(Kind::Dictation)
                && now_ms.saturating_sub(state.started_ms) < CHORD_CANCELS_WITHIN_MS;
            let cancelled = if fresh {
                self.set_cancel(false);
                state.go_idle()
            } else {
                None
            };
            (cancelled, state.paste_generation)
        };
        if cancelled.is_some() {
            self.overlay.hide();
        }
        let target = self.paster.foreground();

        let this = self.clone();
        tokio::spawn(async move {
            let cancel = async {
                if let Some(session) = &cancelled {
                    cancel_after_start(this.core.as_ref(), session).await;
                }
            };
            tokio::join!(cancel, this.paste_latest(target, generation));
        })
    }

    async fn paste_latest(&self, target: Option<Target>, generation: u64) {
        let Some(text) = self.latest_text().await else {
            return;
        };
        let delivery = self
            .deliver_checked(text.clone(), target.clone(), None, None, Some(generation))
            .await;
        let _transition = lock(&self.transitions);
        if lock(&self.state).paste_generation != generation {
            return;
        }
        self.report(delivery.as_ref(), None, false);
        if self.is_quiet() {
            self.learn_after_paste(&text, target.as_ref(), delivery);
        }
    }

    fn tidy_at(&self, now_ms: u64) -> Option<JoinHandle<()>> {
        let id = uuid::Uuid::new_v4().to_string();
        let (_answered, started) = watch::channel(Started::Yes);
        let dropped = {
            let mut state = lock(&self.state);
            let fresh = state.phase == Phase::Recording
                && state.kind() == Some(Kind::Dictation)
                && now_ms.saturating_sub(state.started_ms) < CHORD_CANCELS_WITHIN_MS;
            if !fresh && state.phase != Phase::Idle && state.agent != Some(AgentStage::Speaking) {
                log::debug!("tidy key ignored: Raphael is busy");
                return None;
            }
            let dropped = state.go_idle();
            state.phase = Phase::Processing;
            state.session = Some(Session {
                id: id.clone(),
                kind: Kind::Dictation,
                member: 0,
                conversation_id: None,
                quick: false,
                started,
            });
            state.started_ms = now_ms;
            self.set_cancel(false);
            dropped
        };
        log::info!("tidy: the selection is copied");
        if let Some(hook) = &self.after_paste {
            hook.stop_watching();
        }
        self.take_voice_overlay();
        let target = self.paster.foreground();
        self.overlay.show(Mode::Thinking);

        let this = self.clone();
        Some(tokio::spawn(async move {
            let cancel = async {
                if let Some(session) = &dropped {
                    cancel_after_start(this.core.as_ref(), session).await;
                }
            };
            tokio::join!(cancel, this.tidy_selection(id, target));
        }))
    }

    async fn tidy_selection(&self, id: String, target: Option<Target>) {
        let paster = self.paster.clone();
        let at_key = target.clone();
        let copied =
            tokio::task::spawn_blocking(move || paster.copy_selection(at_key.as_ref())).await;
        let text = match copied {
            Ok(Selection::Text(text)) => text,
            Ok(Selection::Nothing) => {
                log::info!("tidy: nothing is selected");
                self.finish(&id, |this| this.show(notices::NOTHING_SELECTED));
                return;
            }
            Ok(Selection::Refused(CopyReason::NoPermission)) => {
                log::info!("tidy: no Accessibility permission");
                self.finish(&id, |this| this.show(notices::NO_TIDY_PERMISSION));
                return;
            }
            Ok(Selection::Refused(reason)) => {
                log::info!("tidy: the window cannot be copied from ({reason:?})");
                self.finish(&id, |this| this.show(notices::TIDY_FAILED));
                return;
            }
            Ok(Selection::Failed) => {
                log::warn!("tidy: the selection could not be copied");
                self.finish(&id, |this| this.show(notices::TIDY_FAILED));
                return;
            }
            Err(err) => {
                log::error!("tidy: copying failed: {err}");
                self.finish(&id, |this| this.show(notices::TIDY_FAILED));
                return;
            }
        };
        let chars = text.chars().count();
        if chars > TIDY_MAX_CHARS {
            log::info!("tidy: {chars} characters are more than a selection may hold");
            self.finish(&id, |this| this.show(notices::TIDY_FAILED));
            return;
        }
        {
            let _transition = lock(&self.transitions);
            if !self.is_current(&id) {
                return;
            }
            self.overlay.progress(Progress {
                stage: Stage::Cleaning,
                done: 0,
                total: 0,
                audio_seconds: chars as f32 / TIDY_CHARS_PER_SECOND,
            });
        }
        let target_app = target.as_ref().map(|target| target.process_name.clone());
        let reply = self
            .core
            .call_within(
                "dictation.tidy",
                json!({ "text": text, "target_app": target_app }),
                tidy_timeout(chars),
            )
            .await;
        if !self.is_current(&id) {
            log::info!("dropping the result of a tidy that was cancelled");
            return;
        }
        let tidied = match &reply {
            Ok(reply) if reply.get("cleaned").and_then(Value::as_bool) == Some(true) => reply
                .get("text")
                .and_then(Value::as_str)
                .filter(|text| !text.trim().is_empty())
                .map(str::to_owned),
            Ok(reply) => {
                log::info!(
                    "tidy: not tidied ({})",
                    reply
                        .get("fallback_reason")
                        .and_then(Value::as_str)
                        .unwrap_or("no reason")
                );
                None
            }
            Err(err) => {
                log::warn!("dictation.tidy failed: {err}");
                None
            }
        };
        let Some(tidied) = tidied else {
            let notice = match &reply {
                Err(err) if err.code == CORE_EXITED => {
                    self.failure_notice(err).unwrap_or(notices::TIDY_FAILED)
                }
                Err(err) if err.code == TIMEOUT => notices::TIDY_TIMEOUT,
                Ok(reply) => match reply.get("fallback_reason").and_then(Value::as_str) {
                    Some("no_model") => notices::TIDY_MODEL,
                    Some("no_key" | "error:auth" | "error:auth_expired") => {
                        notices::TIDY_CONNECTION
                    }
                    Some("timeout" | "error:timeout") => notices::TIDY_TIMEOUT,
                    Some("error:usage_limit") => notices::TIDY_LIMIT,
                    _ => notices::TIDY_FAILED,
                },
                _ => notices::TIDY_FAILED,
            };
            let connection = reply
                .as_ref()
                .ok()
                .and_then(|reply| reply.get("connection"))
                .and_then(Value::as_str)
                .filter(|_| notice == notices::TIDY_CONNECTION)
                .map(str::to_owned);
            self.finish(&id, |this| this.show_with_connection(notice, connection));
            return;
        };
        {
            let _transition = lock(&self.transitions);
            if !self.is_current(&id) {
                return;
            }
            self.overlay.progress(Progress::DONE);
        }
        let delivery = self
            .deliver_checked(tidied, target, Some(&id), Some(text), None)
            .await;
        let language = self.language.get();
        self.finish(&id, |this| {
            if delivery
                .as_ref()
                .is_some_and(|d| d.outcome == PasteOutcome::CopiedOnly(CopyReason::NoTarget))
            {
                this.show(notices::TIDY_COPIED);
            } else {
                this.report_in_language(delivery.as_ref(), None, true, &language);
            }
        });
    }

    fn learn_after_paste(
        &self,
        text: &str,
        target: Option<&Target>,
        delivery: Option<PasteDelivery>,
    ) {
        if let Some(PasteDelivery {
            outcome: PasteOutcome::Pasted,
            receipt: Some(receipt),
        }) = delivery
            && let (Some(hook), Some(target)) = (&self.after_paste, target)
        {
            hook.pasted_with_receipt(text, target, receipt);
        }
    }

    async fn latest_text(&self) -> Option<String> {
        let latest = match self.core.call("history.latest", json!({})).await {
            Ok(latest) => latest,
            Err(err) => {
                log::error!("history.latest failed: {err}");
                return None;
            }
        };
        let text = latest
            .get("item")
            .and_then(|item| item.get("text"))
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty());
        if text.is_none() {
            log::info!("paste last: the history is empty");
        }
        text.map(str::to_owned)
    }

    async fn deliver(
        &self,
        text: String,
        target: Option<Target>,
        session: Option<&str>,
    ) -> Option<PasteDelivery> {
        self.deliver_checked(text, target, session, None, None)
            .await
    }

    async fn deliver_checked(
        &self,
        text: String,
        target: Option<Target>,
        session: Option<&str>,
        selection: Option<String>,
        paste_generation: Option<u64>,
    ) -> Option<PasteDelivery> {
        let this = self.clone();
        let session = session.map(str::to_owned);
        let delivered = tokio::task::spawn_blocking(move || {
            if paste_generation
                .is_some_and(|generation| lock(&this.state).paste_generation != generation)
            {
                return None;
            }
            if let Some(session) = &session
                && !this.is_current(session)
            {
                log::info!("the dictation was cancelled before it was pasted; not pasting");
                return None;
            }
            let mut destination = target.as_ref();
            if let Some(original) = selection {
                if this.paster.copy_selection(destination) != Selection::Text(original) {
                    destination = None;
                }
                if session.as_ref().is_some_and(|id| !this.is_current(id)) {
                    return None;
                }
            }
            Some(this.paster.deliver_with_receipt(&text, destination))
        })
        .await;
        match delivered {
            Ok(outcome) => outcome,
            Err(err) => {
                log::error!("pasting failed: {err}");
                None
            }
        }
    }

    fn report(
        &self,
        delivery: Option<&PasteDelivery>,
        fallback: Option<Notice>,
        hide_if_quiet: bool,
    ) {
        self.report_in_language(delivery, fallback, hide_if_quiet, &self.language.get());
    }

    fn report_in_language(
        &self,
        delivery: Option<&PasteDelivery>,
        fallback: Option<Notice>,
        hide_if_quiet: bool,
        language: &str,
    ) {
        let outcome = delivery.map(|item| item.outcome);
        let completed = hide_if_quiet
            && delivery
                .is_some_and(|item| item.outcome == PasteOutcome::Pasted && item.receipt.is_some());
        if completed {
            self.overlay.complete();
        }
        let copied = match outcome {
            Some(PasteOutcome::CopiedOnly(CopyReason::Elevated)) => Some(notices::ELEVATED),
            Some(PasteOutcome::CopiedOnly(CopyReason::FocusChanged | CopyReason::NoTarget)) => {
                Some(notices::FOCUS_CHANGED)
            }
            Some(PasteOutcome::CopiedOnly(CopyReason::NoPermission)) => {
                Some(notices::NO_PASTE_PERMISSION)
            }
            Some(PasteOutcome::Pasted) | None => None,
        };
        let mut shown = false;
        for notice in copied.into_iter().chain(fallback) {
            self.overlay.notice(notice.text(language));
            shown = true;
        }
        if !shown && hide_if_quiet && !completed {
            self.overlay.hide();
        }
    }

    fn show(&self, notice: Notice) {
        self.show_with_connection(notice, None);
    }

    fn show_with_connection(&self, notice: Notice, connection: Option<String>) {
        let show = move |this: &Self| {
            let language = this.language.get();
            let text = notice.text(&language);
            if let Some(connection) = connection.as_ref() {
                this.overlay
                    .notice(&format!("{} ({connection})》", text.trim_end_matches('》')));
            } else {
                this.overlay.notice(text);
            }
        };
        if self.voice.is_some() && !self.overlay_available() {
            let this = self.clone();
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(FRONT_POLL).await;
                    let _transition = lock(&this.transitions);
                    if this.overlay_available() {
                        this.claim_typed_overlay();
                        show(&this);
                        break;
                    }
                }
            });
            return;
        }
        self.claim_typed_overlay();
        show(self);
    }

    fn show_failure(&self, err: &RpcError, agent: bool) {
        self.tell(DictationPhase::Failed, agent);
        match self.failure_notice(err) {
            Some(notice) => self.show(notice),
            None => self.overlay.hide(),
        }
    }

    fn failure_notice(&self, err: &RpcError) -> Option<Notice> {
        match err.code {
            NO_MICROPHONE => Some(notices::NO_MIC),
            NOT_CONFIGURED => Some(
                if err
                    .data
                    .as_ref()
                    .and_then(|data| data.get("missing"))
                    .and_then(|missing| missing.get("requirement"))
                    .and_then(Value::as_str)
                    == Some("local_model")
                {
                    notices::LOCAL_MODEL_MISSING
                } else if err
                    .data
                    .as_ref()
                    .and_then(|data| data.get("missing"))
                    .and_then(|missing| missing.get("requirement"))
                    .and_then(Value::as_str)
                    == Some("cloud_credentials")
                {
                    notices::CLOUD_STT_MISSING
                } else {
                    notices::NOT_READY
                },
            ),
            NO_LOCAL_MODEL => Some(notices::NO_LOCAL_MODEL),
            CORE_EXITED => {
                let mut state = lock(self.voice.as_ref().unwrap_or(&self.state));
                if state.down_noticed {
                    return None;
                }
                state.down_noticed = true;
                Some(notices::CORE_DOWN)
            }
            _ => None,
        }
    }

    fn first_time(&self, notice: Option<Notice>) -> Option<Notice> {
        let notice = notice?;
        let mut state = lock(&self.state);
        if state.shown.contains(&notice) {
            return None;
        }
        state.shown.push(notice);
        Some(notice)
    }

    fn is_current(&self, session: &str) -> bool {
        lock(&self.state)
            .session
            .as_ref()
            .is_some_and(|current| current.id == session)
    }

    fn end_session(&self, session: &str) -> bool {
        let mut state = lock(&self.state);
        if state
            .session
            .as_ref()
            .is_none_or(|current| current.id != session)
        {
            return false;
        }
        state.go_idle();
        self.set_cancel(false);
        drop(state);
        self.forget_typed();
        true
    }

    fn agent_down(
        &self,
        now_ms: u64,
        member: u64,
        destination: Option<(u64, bool)>,
    ) -> Option<JoinHandle<()>> {
        self.end_speaking();
        let recording_question = {
            let state = lock(&self.state);
            state.phase == Phase::Recording && state.kind() == Some(Kind::Agent)
        };
        if !recording_question
            && self.typed_contexts().iter().any(|turn| {
                let state = lock(&turn.state);
                state.quick_order.is_some() && state.agent == Some(AgentStage::Asking)
            })
        {
            log::debug!("agent key ignored: Raphael is asking");
            return None;
        }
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
                self.start_in(Kind::Agent, now_ms, member, destination)
            }
            Action::StopRecording => {
                log::info!("agent: stopping");
                self.stop_agent(now_ms)
            }
            Action::None => None,
        }
    }

    fn stop_agent(&self, now_ms: u64) -> Option<JoinHandle<()>> {
        let (session, wait) = {
            let mut state = lock(&self.state);
            if state.phase != Phase::Recording || state.kind() != Some(Kind::Agent) {
                return None;
            }
            let session = state.session.clone()?;
            state.phase = Phase::Processing;
            self.set_cancel(false);
            state.agent = Some(AgentStage::Transcribing);
            state.media.end();
            (session, stop_timeout(&state, now_ms))
        };
        let target = self.paster.foreground();
        if session.conversation_id.is_some() {
            self.overlay.set_mode(Mode::Thinking);
        } else {
            self.question_on_overlay(|overlay| overlay.think_quietly(&[]));
        }
        self.tell(DictationPhase::Processing, true);

        let released = std::time::Instant::now();
        let this = self.clone();
        Some(tokio::spawn(async move {
            this.agent_turn(session, target, wait, released).await;
        }))
    }

    async fn agent_turn(
        &self,
        session: Session,
        target: Option<Target>,
        wait: Duration,
        released: std::time::Instant,
    ) {
        if !session.start_succeeded().await {
            log::info!("dictation.start failed; no dictation.stop to send");
            return;
        }
        if !self.is_current(&session.id) {
            log::info!("the question was cancelled before it started; no dictation.stop");
            return;
        }
        let id = session.id;
        let target_app = target.map(|target| target.process_name);
        let transcript = self
            .core
            .call_within(
                "dictation.stop",
                json!({ "session_id": id, "target_app": target_app, "member_id": session.member }),
                wait,
            )
            .await;
        if !self.is_current(&id) {
            log::info!("dropping the transcript of a question that was cancelled");
            return;
        }
        let transcript = match transcript {
            Ok(transcript) => transcript,
            Err(err) => {
                log::warn!("dictation.stop failed: {err}");
                self.finish(&id, |this| this.show_failure(&err, true));
                return;
            }
        };
        let question = transcript
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if question.is_empty() {
            let silent = transcript
                .get("silent")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if silent {
                log::info!("the question has no text and the microphone was silent");
                self.finish(&id, |this| {
                    this.tell(DictationPhase::Failed, true);
                    this.show(notices::NO_SOUND);
                });
            } else {
                log::info!("the question has no text; nothing to ask");
                self.finish(&id, |this| {
                    this.tell(DictationPhase::Failed, true);
                    this.overlay.hide();
                });
            }
            return;
        }
        if !self.set_stage(&id, AgentStage::Thinking) {
            return;
        }
        let transcript_ms = released.elapsed().as_secs_f64() * 1000.0;
        let VoiceExtra {
            text: typed,
            attachments,
            quote,
        } = lock(&self.state).voice_extra.take().unwrap_or_default();
        let question = match (typed.trim(), question) {
            ("", spoken) => spoken.to_owned(),
            (typed, spoken) => format!("{typed} {spoken}"),
        };
        let turn = self.hand_over(&id);
        turn.as_ref()
            .unwrap_or(self)
            .converse(
                &id,
                AgentQuestion {
                    intent: None,
                    text: &question,
                    target_app,
                    source: None,
                    attachments,
                    member: session.member,
                    replace_turn_id: None,
                    resume_turn_id: None,
                    quote,
                    conversation_id: session.conversation_id,
                    quick: session.quick,
                    transcript_ms: Some(transcript_ms),
                },
            )
            .await;
    }

    #[cfg(test)]
    pub fn ask_typed(&self, text: &str) -> Result<JoinHandle<Option<RpcError>>, Busy> {
        self.ask_typed_with(text, Vec::new(), 0)
    }

    #[cfg(test)]
    pub fn ask_typed_with(
        &self,
        text: &str,
        attachments: Vec<Value>,
        member: u64,
    ) -> Result<JoinHandle<Option<RpcError>>, Busy> {
        self.ask_composed(text, attachments, member, None, None, None)
    }

    pub fn ask_composed(
        &self,
        text: &str,
        attachments: Vec<Value>,
        member: u64,
        request_id: Option<String>,
        replace_turn_id: Option<u64>,
        quote: Option<Value>,
    ) -> Result<JoinHandle<Option<RpcError>>, Busy> {
        self.ask_composed_in(TypedQuestion {
            intent: None,
            text,
            attachments,
            member,
            request_id,
            replace_turn_id,
            resume_turn_id: None,
            quote,
            conversation_id: None,
            quick: false,
        })
    }

    pub fn ask_composed_in(
        &self,
        question: TypedQuestion<'_>,
    ) -> Result<JoinHandle<Option<RpcError>>, Busy> {
        let TypedQuestion {
            intent,
            text,
            attachments,
            member,
            request_id,
            replace_turn_id,
            resume_turn_id,
            quote,
            conversation_id,
            quick,
        } = question;
        let _transition = lock(&self.transitions);
        let id = request_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        if lock(&self.typed).contains_key(&id) {
            return Err(Busy);
        }
        let turn = self.own_turn(&id, member, conversation_id, quick);
        log::info!("agent: a typed question");
        let (this, text) = (turn, text.to_owned());
        Ok(tokio::spawn(async move {
            this.converse(
                &id,
                AgentQuestion {
                    text: &text,
                    target_app: None,
                    source: Some(TYPED_SOURCE),
                    intent,
                    attachments,
                    member,
                    replace_turn_id,
                    resume_turn_id,
                    quote,
                    conversation_id,
                    quick,
                    transcript_ms: None,
                },
            )
            .await
        }))
    }

    fn hand_over(&self, id: &str) -> Option<Self> {
        let _transition = lock(&self.transitions);
        let (session, shown) = {
            let mut state = lock(&self.state);
            if !state
                .session
                .as_ref()
                .is_some_and(|session| session.id == id)
            {
                return None;
            }
            let shown = state.on_overlay;
            let session = state.go_idle()?;
            self.set_cancel(false);
            (session, shown)
        };
        let spoken = session.conversation_id.is_none();
        if shown && !spoken {
            self.overlay.complete();
        }
        let turn = self.own_turn(id, session.member, session.conversation_id, session.quick);
        if spoken {
            let order = self.quick.asked.fetch_add(1, Ordering::SeqCst) + 1;
            {
                let mut state = lock(&turn.state);
                state.quick_order = Some(order);
                state.on_overlay = shown;
            }
            for older in self.typed_contexts() {
                let waiting = {
                    let mut state = lock(&older.state);
                    let waiting = state.quick_order < Some(order)
                        && state.quick_order.is_some()
                        && state.agent == Some(AgentStage::Speaking);
                    if waiting {
                        state.go_idle();
                    }
                    waiting
                };
                if waiting {
                    log::info!("agent: a newer question replaces the answer that waited");
                    older.forget_typed();
                }
            }
        }
        Some(turn)
    }

    fn own_turn(&self, id: &str, member: u64, conversation_id: Option<u64>, quick: bool) -> Self {
        let mut turn = Self::new(
            self.core.clone(),
            self.overlay.clone(),
            self.paster.clone(),
            self.cancel.clone(),
            self.mode.clone(),
        );
        turn.transitions = self.transitions.clone();
        turn.typed = self.typed.clone();
        turn.voice = Some(self.state.clone());
        turn.cancel_owners = self.cancel_owners.clone();
        turn.cancel_owner = id.to_owned();
        turn.language = self.language.clone();
        turn.front = self.front.clone();
        turn.quick = self.quick.clone();
        turn.phase_report = self.phase_report.clone();
        {
            let mut state = lock(&turn.state);
            let (_, started) = watch::channel(Started::Yes);
            state.phase = Phase::Processing;
            state.session = Some(Session {
                id: id.to_owned(),
                kind: Kind::Agent,
                member,
                conversation_id,
                quick,
                started,
            });
            state.agent = Some(AgentStage::Thinking);
            state.questions = lock(&self.state).questions.clone();
        }
        lock(&self.typed).insert(id.to_owned(), turn.state.clone());
        turn
    }

    async fn converse(&self, id: &str, question: AgentQuestion<'_>) -> Option<RpcError> {
        let AgentQuestion {
            intent,
            text,
            target_app,
            source,
            attachments,
            member,
            replace_turn_id,
            resume_turn_id,
            quote,
            conversation_id,
            quick,
            transcript_ms,
        } = question;
        let mut params = json!({
            "session_id": id,
            "text": text,
            "ui_language": self.language.get(),
            "target_app": target_app,
        });
        if let Some(intent) = intent {
            params["intent"] = json!(intent);
        }
        if let Some(ms) = transcript_ms {
            params["transcript_ms"] = json!(ms);
        }
        if let Some(source) = source {
            params["source"] = json!(source);
        }
        if quick {
            params["destination"] = json!(QUICK_DESTINATION);
        }
        if !attachments.is_empty() {
            params["attachments"] = Value::Array(attachments);
        }
        if member != 0 {
            params["member_id"] = json!(member);
        }
        if let Some(conversation) = conversation_id {
            params["conversation_id"] = json!(conversation);
        }
        if let Some(turn) = resume_turn_id {
            params["resume_turn_id"] = json!(turn);
        }
        if let Some(turn) = replace_turn_id {
            params["replace_turn_id"] = json!(turn);
        }
        if let Some(quote) = quote {
            params["quote"] = quote;
        }
        let desktop = source.is_none() && conversation_id.is_none();
        let shown = lock(&self.state).on_overlay;
        if shown && !desktop && !self.member_notifies(member).await {
            let hide = {
                let mut state = lock(&self.state);
                state.notify_overlay = false;
                std::mem::replace(&mut state.on_overlay, false)
            };
            if hide {
                self.overlay.hide();
            }
        }
        let mut reply = self.core.call("agent.ask", params).await;
        let refused = reply
            .as_ref()
            .err()
            .filter(|err| err.not_admitted())
            .cloned();
        let mut asked = 0;
        loop {
            let notify = desktop || self.member_notifies(member).await;
            lock(&self.state).notify_overlay = notify;
            let may_ask = asked < MAX_QUESTIONS_IN_A_TURN;
            let Some((prompt, answer)) =
                self.show_reply(id, reply, may_ask, member, conversation_id)
            else {
                return refused;
            };
            asked += 1;
            let notify_member = (!desktop).then_some(member);
            let answer = self
                .await_answer(id, &prompt, answer, notify_member)
                .await?;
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

    fn show_reply(
        &self,
        id: &str,
        reply: Result<Value, RpcError>,
        may_ask: bool,
        member: u64,
        conversation_id: Option<u64>,
    ) -> Option<(AskPrompt, oneshot::Receiver<Answer>)> {
        let _transition = lock(&self.transitions);
        if !self.is_current(id) {
            log::info!("dropping the reply to a question that was cancelled");
            if let Ok(value) = &reply
                && let Some(confirm) = value
                    .get("confirm")
                    .and_then(|confirm| confirm.get("id"))
                    .and_then(Value::as_str)
            {
                self.deny_in_background(confirm.to_owned());
            }
            return None;
        }
        let reply = match reply {
            Ok(reply) => reply,
            Err(err) => {
                log::warn!("the agent failed (code {})", err.code);
                if err.code == TIMEOUT {
                    self.cancel_in_background(id.to_owned());
                }
                if self.end_session(id) {
                    self.tell(DictationPhase::Failed, true);
                }
                let gone = (err.code == CORE_EXITED)
                    .then(|| self.failure_notice(&err))
                    .flatten();
                if lock(&self.state).notify_overlay {
                    self.show(gone.unwrap_or(notices::ASK_FAILED));
                }
                return None;
            }
        };
        let added = agent::parse_reply(&reply) == Ok(Reply::Accepted);
        if added || (member != 0 && reply.get("status").and_then(Value::as_str) == Some("done")) {
            let shown = lock(&self.state).on_overlay;
            self.end_session(id);
            if shown || (!added && self.voice.is_none() && lock(&self.state).notify_overlay) {
                self.overlay.hide();
            }
            return None;
        }
        let parsed = if may_ask {
            agent::parse_reply(&reply)
        } else {
            agent::parse_answer(&reply)
        };
        match parsed {
            Ok(Reply::Accepted) => {
                self.end_session(id);
                None
            }
            Ok(Reply::Say { prefix, text }) => {
                let shown = self.speak(id, &prefix, &text);
                if shown && agent::remembered(&reply) {
                    self.show(notices::REMEMBERED);
                }
                None
            }
            Ok(Reply::Ask(mut prompt)) => {
                prompt.member_id = (self.voice.is_some() || member != 0).then_some(member);
                prompt.conversation_id = reply
                    .get("conversation_id")
                    .and_then(Value::as_u64)
                    .or(conversation_id);
                let (answer, wait) = oneshot::channel();
                {
                    let mut state = lock(&self.state);
                    state.agent = Some(AgentStage::Asking);
                    state.open_ask(PendingAsk {
                        prompt: prompt.clone(),
                        shown: tokio::time::Instant::now(),
                        answer,
                    });
                }
                if prompt.timeout_ms != 0 {
                    self.question_on_overlay(|overlay| overlay.ask(&prompt));
                }
                Some((prompt, wait))
            }
            Err(bad) => {
                log::warn!("the agent's reply cannot be shown");
                if let Some(confirm) = bad.confirm_id {
                    self.deny_in_background(confirm);
                }
                if self.end_session(id) {
                    self.tell(DictationPhase::Failed, true);
                }
                if lock(&self.state).notify_overlay {
                    self.show(notices::ASK_FAILED);
                }
                None
            }
        }
    }

    async fn member_notifies(&self, member: u64) -> bool {
        self.notify_switch(member).await.unwrap_or(false)
    }

    async fn notify_switch(&self, member: u64) -> Option<bool> {
        tokio::time::timeout(
            Duration::from_millis(500),
            self.core
                .call("members.notification_enabled", json!({"member_id": member})),
        )
        .await
        .ok()
        .and_then(Result::ok)
        .and_then(|result| result.get("notify").and_then(Value::as_bool))
    }

    async fn await_answer(
        &self,
        id: &str,
        prompt: &AskPrompt,
        mut wait: oneshot::Receiver<Answer>,
        notify_member: Option<u64>,
    ) -> Option<Answer> {
        let before = self.paster.foreground();
        let deadline = tokio::time::sleep(Duration::from_millis(prompt.timeout_ms));
        tokio::pin!(deadline);
        let mut front = (self.front.is_some() || self.voice.is_some()).then(|| {
            let mut ticks = tokio::time::interval(FRONT_POLL);
            ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            ticks
        });
        let mut switch = notify_member.map(|_| {
            let mut ticks = tokio::time::interval(NOTIFY_POLL);
            ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            ticks
        });
        let mut reading: Option<
            std::pin::Pin<Box<dyn std::future::Future<Output = Option<bool>> + Send + '_>>,
        > = None;
        let answer = loop {
            tokio::select! {
                answer = &mut wait => break answer.unwrap_or(Answer::NO),
                () = &mut deadline, if prompt.timeout_ms != 0 => {
                    log::info!("agent: the question timed out");
                    break Answer::NO;
                }
                () = next_tick(&mut front) => self.follow_front(id),
                () = next_tick(&mut switch), if reading.is_none() => {
                    if let Some(member) = notify_member {
                        reading = Some(Box::pin(self.notify_switch(member)));
                    }
                }
                read = async { reading.as_mut().expect("a read in flight").await }, if reading.is_some() => {
                    reading = None;
                    if let Some(notify) = read {
                        lock(&self.state).notify_overlay = notify;
                    }
                }
            }
        };
        if !answer.in_app
            && stole_focus(
                before.as_ref(),
                self.paster.foreground().as_ref(),
                std::process::id(),
            )
        {
            let refocused = before
                .as_ref()
                .is_some_and(|target| self.paster.refocus(target));
            log::warn!(
                "agent: a window of Raphael's own got the focus while a question was open \
                 (the overlay may have been activated); given back: {refocused}"
            );
        }
        let _transition = lock(&self.transitions);
        let mut state = lock(&self.state);
        if state
            .session
            .as_ref()
            .is_none_or(|current| current.id != id)
        {
            return None;
        }
        state.take_ask();
        state.agent = Some(AgentStage::Confirming);
        Some(answer)
    }

    fn follow_front(&self, id: &str) {
        let _transition = lock(&self.transitions);
        if !self.overlay_available() {
            return;
        }
        let in_front = self.app_owns_question();
        let prompt = {
            let mut state = lock(&self.state);
            if state
                .ask
                .as_ref()
                .is_some_and(|ask| ask.prompt.timeout_ms == 0)
            {
                return;
            }
            let current = state.agent == Some(AgentStage::Asking)
                && state
                    .session
                    .as_ref()
                    .is_some_and(|current| current.id == id);
            if !current || state.on_overlay != in_front {
                return;
            }
            state.on_overlay = !in_front;
            if in_front {
                None
            } else {
                let Some(prompt) = state.ask.as_ref().map(PendingAsk::remaining) else {
                    state.on_overlay = false;
                    return;
                };
                Some(prompt)
            }
        };
        match prompt {
            Some(prompt) => {
                log::info!("agent: the window is left; the question goes to the overlay");
                self.claim_typed_overlay();
                self.overlay.ask(&prompt);
            }
            None => {
                log::info!("agent: the window is in front; its card has the question");
                self.overlay.hide();
            }
        }
    }

    #[cfg(test)]
    pub fn on_confirm(&self, id: &str, approved: bool) {
        self.on_answer(id, approved, false, false);
    }

    #[cfg(test)]
    pub fn on_confirm_in_app(&self, id: &str, approved: bool) {
        self.on_answer(id, approved, false, true);
    }

    #[cfg(test)]
    pub fn on_answer(&self, id: &str, approved: bool, always: bool, in_app: bool) {
        self.on_answer_with_drafts(Confirmation {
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
            if approved && ask.prompt.tier == Tier::T3 && !armed {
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
                approved,
                in_app,
                always,
            });
        }
    }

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

    fn speak(&self, id: &str, prefix: &str, text: &str) -> bool {
        let (order, round) = {
            let mut state = lock(&self.state);
            state.agent = Some(AgentStage::Speaking);
            state.speech += 1;
            if state.quick_order.is_some() {
                state.reading = Some((prefix.to_owned(), text.to_owned()));
            }
            (state.quick_order, state.speech)
        };
        if let Some(order) = order {
            if self.quick_superseded(order) {
                log::info!(
                    "agent: a newer question was asked; this answer stays in its conversation"
                );
                self.end_session(id);
                return false;
            }
            self.quick.presented.fetch_max(order, Ordering::SeqCst);
        }
        let shown = self.question_on_overlay(|overlay| overlay.say(prefix, text));
        if !shown && order.is_some() && lock(&self.state).notify_overlay {
            self.wait_for_overlay(id, round);
            return false;
        }
        self.finish_after_reading(id, text, round);
        shown
    }

    fn finish_after_reading(&self, id: &str, text: &str, round: u64) {
        let hold = Duration::from_millis(agent::say_hold_ms(text));
        let (this, id) = (self.clone(), id.to_owned());
        tokio::spawn(async move {
            tokio::time::sleep(hold).await;
            this.finish_speaking(&id, round);
        });
    }

    fn finish_speaking(&self, id: &str, round: u64) {
        let _transition = lock(&self.transitions);
        {
            let mut state = lock(&self.state);
            if state.agent != Some(AgentStage::Speaking)
                || state.speech != round
                || state
                    .session
                    .as_ref()
                    .is_none_or(|current| current.id != id)
            {
                return;
            }
            state.go_idle();
            self.set_cancel(false);
        }
        self.forget_typed();
    }

    fn say_in_background(&self, prefix: &str, text: &str) -> Option<Duration> {
        let _transition = lock(&self.transitions);
        if lock(&self.state).phase != Phase::Idle || !lock(&self.typed).is_empty() {
            return None;
        }
        self.overlay.say(prefix, text);
        Some(Duration::from_millis(agent::say_hold_ms(text)))
    }

    fn end_speaking(&self) {
        let mut state = lock(&self.state);
        if state.agent == Some(AgentStage::Speaking) {
            state.go_idle();
            self.set_cancel(false);
        }
    }

    fn set_stage(&self, id: &str, stage: AgentStage) -> bool {
        let _transition = lock(&self.transitions);
        let mut state = lock(&self.state);
        if state
            .session
            .as_ref()
            .is_none_or(|current| current.id != id)
        {
            return false;
        }
        state.agent = Some(stage);
        true
    }

    fn deny_in_background(&self, confirm: String) {
        let core = self.core.clone();
        tokio::spawn(async move {
            let denied = json!({ "id": confirm, "approved": false });
            if let Err(err) = core.call("agent.confirm", denied).await {
                log::warn!("denying an unseen confirmation failed (code {})", err.code);
            }
        });
    }

    fn cancel_in_background(&self, session: String) {
        let core = self.core.clone();
        tokio::spawn(async move { agent_cancel(core.as_ref(), &session).await });
    }

    fn finish(&self, session: &str, show: impl FnOnce(&Self)) {
        let _transition = lock(&self.transitions);
        if !self.end_session(session) {
            return;
        }
        show(self);
    }
}

impl<C: CoreApi, O: OverlayApi, P: Paster, S: CancelSwitch> ReportStage
    for DictationController<C, O, P, S>
{
    fn try_say(&self, prefix: &str, text: &str) -> Option<Duration> {
        self.say_in_background(prefix, text)
    }

    fn try_notice(&self, prefix: &str, text: &str) -> Option<Duration> {
        if self.app_shows_question() {
            return Some(Duration::ZERO);
        }
        self.say_in_background(prefix, text)
    }
}

impl<C: CoreApi, O: OverlayApi, P: Paster, S: CancelSwitch> Desk
    for DictationController<C, O, P, S>
{
    fn ask_typed(
        &self,
        text: &str,
        attachments: Vec<Value>,
        member: u64,
        request_id: Option<String>,
        replace_turn_id: Option<u64>,
        quote: Option<Value>,
    ) -> Result<JoinHandle<Option<RpcError>>, Busy> {
        self.ask_composed(
            text,
            attachments,
            member,
            request_id,
            replace_turn_id,
            quote,
        )
    }

    fn ask_conversation(
        &self,
        question: TypedQuestion<'_>,
    ) -> Result<JoinHandle<Option<RpcError>>, Busy> {
        self.ask_composed_in(question)
    }

    fn retract(
        &self,
        session: String,
        member: u64,
        turn_id: Option<u64>,
    ) -> JoinHandle<Result<Value, RpcError>> {
        if self.voice.is_none() {
            let turn = self.typed_contexts().into_iter().find(|turn| {
                lock(&turn.state)
                    .session
                    .as_ref()
                    .is_some_and(|active| active.id == session && active.member == member)
            });
            if let Some(turn) = turn {
                return turn.retract(session, member, turn_id);
            }
        }
        let _transition = lock(&self.transitions);
        let shown = lock(&self.state).on_overlay;
        let current = {
            let mut state = lock(&self.state);
            if state
                .session
                .as_ref()
                .is_some_and(|active| active.id == session && active.member == member)
            {
                state.go_idle();
                self.set_cancel(false);
                true
            } else {
                false
            }
        };
        if current {
            self.forget_typed();
            if self.voice.is_none() || shown {
                self.overlay.hide();
            }
            self.tell(DictationPhase::Cancelled, true);
        }
        let core = self.core.clone();
        tokio::spawn(async move {
            let mut params = json!({"session_id": session, "member_id": member});
            if let Some(turn_id) = turn_id {
                params["turn_id"] = json!(turn_id);
            }
            core.call("agent.history.retract", params).await
        })
    }

    fn voice_composed(&self, member: u64, conversation: u64, extra: VoiceExtra) -> bool {
        let mut state = lock(&self.state);
        let recording = state.session.as_ref().is_some_and(|session| {
            session.kind == Kind::Agent
                && session.member == member
                && session.conversation_id == Some(conversation)
        }) && matches!(
            state.agent,
            Some(AgentStage::Listening | AgentStage::Transcribing)
        );
        if recording {
            state.voice_extra = Some(extra);
        }
        recording
    }

    fn open_question(&self) -> Option<AskPrompt> {
        DictationController::open_question(self)
    }
}

fn stop_timeout(state: &State, now_ms: u64) -> Duration {
    dictation_stop_timeout(Duration::from_millis(
        now_ms.saturating_sub(state.started_ms),
    ))
}

fn parse_progress(params: &Value) -> Option<(&str, Progress)> {
    let session = params.get("session_id")?.as_str()?;
    let stage = match params.get("stage")?.as_str()? {
        "transcribing" => Stage::Transcribing,
        "cleaning" => Stage::Cleaning,
        "done" => Stage::Done,
        _ => return None,
    };
    let count = |key: &str| {
        params
            .get(key)?
            .as_u64()
            .map(|n| u32::try_from(n).unwrap_or(u32::MAX))
    };
    let audio_seconds = params
        .get("audio_seconds")
        .and_then(Value::as_f64)
        .filter(|seconds| seconds.is_finite() && *seconds >= 0.0)
        .unwrap_or(0.0) as f32;
    Some((
        session,
        Progress {
            stage,
            done: count("done")?,
            total: count("total")?,
            audio_seconds,
        },
    ))
}

async fn cancel_after_start<C: CoreApi>(core: &C, session: &Session) {
    if !session.start_succeeded().await {
        log::info!("dictation.start failed; no dictation.cancel to send");
        return;
    }
    cancel_call(core, &session.id).await;
}

fn stole_focus(before: Option<&Target>, after: Option<&Target>, own_pid: u32) -> bool {
    after.is_some_and(|after| after.pid == own_pid)
        && !before.is_some_and(|before| before.pid == own_pid)
}

const NOTIFY_POLL: Duration = Duration::from_secs(1);

async fn next_tick(ticks: &mut Option<tokio::time::Interval>) {
    match ticks {
        Some(ticks) => {
            ticks.tick().await;
        }
        None => std::future::pending().await,
    }
}

async fn agent_cancel<C: CoreApi>(core: &C, session: &str) {
    if let Err(err) = core
        .call("agent.cancel", json!({ "session_id": session }))
        .await
    {
        log::warn!("agent.cancel failed (code {})", err.code);
    }
}

async fn recovery_cancel<C: CoreApi>(core: &C) {
    if let Err(err) = core.call("dictation.cancel", json!({})).await {
        log::warn!("the recovery dictation.cancel failed: {err}");
    }
}

async fn cancel_call<C: CoreApi>(core: &C, session: &str) {
    if let Err(err) = core
        .call("dictation.cancel", json!({ "session_id": session }))
        .await
    {
        log::warn!("dictation.cancel failed: {err}");
    }
}

#[cfg(test)]
impl<C: CoreApi, O: OverlayApi, P: Paster, S: CancelSwitch> DictationController<C, O, P, S> {
    fn core(&self) -> &C {
        &self.core
    }
    fn overlay(&self) -> &O {
        &self.overlay
    }
    fn paster(&self) -> &P {
        &self.paster
    }
    fn cancel(&self) -> &S {
        &self.cancel
    }
    fn mode(&self) -> ModeCell {
        self.mode.clone()
    }
    fn language(&self) -> LanguageCell {
        self.language.clone()
    }
    fn agent_stage(&self) -> Option<AgentStage> {
        let voice = lock(&self.state).agent;
        voice.or_else(|| {
            self.typed_contexts()
                .iter()
                .find_map(|turn| lock(&turn.state).agent)
        })
    }
}

#[cfg(any(windows, target_os = "macos"))]
pub use app::spawn;

#[cfg(any(windows, target_os = "macos"))]
mod app {
    use std::future::pending;
    use std::sync::Arc;
    use std::time::Instant;

    use tauri::{AppHandle, Manager};
    use tokio::sync::broadcast::error::RecvError;
    use tokio::sync::mpsc::UnboundedReceiver;

    use super::{AppFront, DeskHandle, DictationController, ModeCell};
    use crate::core_process::CoreProcess;
    use crate::hotkey::{CancelSwitch, HotkeyEvent, HotkeyService};
    use crate::learn::Learner;
    use crate::media::SystemMedia;
    use crate::notices::{self, LanguageCell};
    use crate::overlay::{
        AskPrompt, ConfirmSender, Confirmation, Mode, Overlay, OverlayApi, Progress,
    };
    use crate::paste::SystemPaster;
    use crate::rpc::{Notification, Notifications};

    struct MaybeOverlay(Option<Arc<Overlay>>, AppHandle);

    impl OverlayApi for MaybeOverlay {
        fn cancel_key(&self, reset: bool) {
            if let Some(overlay) = &self.0 {
                overlay.cancel_key(reset);
            }
        }
        fn show(&self, mode: Mode) {
            if let Some(overlay) = &self.0 {
                overlay.show(mode);
            }
        }
        fn greet(&self, line: &str) {
            if let Some(overlay) = &self.0 {
                overlay.greet(line);
            }
        }
        fn set_mode(&self, mode: Mode) {
            if let Some(overlay) = &self.0 {
                overlay.set_mode(mode);
            }
        }
        fn think_quietly(&self, lines: &[&str]) {
            if let Some(overlay) = &self.0 {
                overlay.think_quietly(lines);
            }
        }

        fn step(&self, text: &str, language: &str) {
            if let Some(overlay) = &self.0 {
                overlay.step(text, language);
            }
        }
        fn level(&self, value: f32) {
            if let Some(overlay) = &self.0 {
                overlay.level(value);
            }
        }
        fn notice(&self, text: &str) {
            match &self.0 {
                Some(overlay) => overlay.notice(text),
                None => log::warn!("notice without an overlay: {text}"),
            }
        }
        fn learned_notice(&self, text: &str) {
            match &self.0 {
                Some(overlay) => overlay.learned_notice(text),
                None => log::warn!("learned notice without an overlay"),
            }
        }
        fn learned_batch(&self, text: &str, words: &[String], undo: Option<&str>, language: &str) {
            match &self.0 {
                Some(overlay) => overlay.learned_batch(text, words, undo, language),
                None => crate::learned::publish(&self.1, words, undo, language),
            }
        }
        fn say(&self, prefix: &str, text: &str) {
            match &self.0 {
                Some(overlay) => overlay.say(prefix, text),
                None => log::warn!("answer without an overlay"),
            }
        }
        fn ask(&self, prompt: &AskPrompt) {
            match &self.0 {
                Some(overlay) => overlay.ask(prompt),
                None => log::warn!("question without an overlay"),
            }
        }
        fn hide(&self) {
            if let Some(overlay) = &self.0 {
                overlay.hide();
            }
        }
        fn complete(&self) {
            if let Some(overlay) = &self.0 {
                overlay.complete();
            }
        }
        fn progress(&self, progress: Progress) {
            if let Some(overlay) = &self.0 {
                overlay.progress(progress);
            }
        }
        fn operate(&self, line: &str) {
            if let Some(overlay) = &self.0 {
                overlay.operate(line);
            }
        }
    }

    struct MaybeHotkeys(Option<Arc<HotkeyService>>);

    impl CancelSwitch for MaybeHotkeys {
        fn set(&self, on: bool) {
            if let Some(hotkeys) = &self.0 {
                hotkeys.set_cancel_enabled(on);
            }
        }
    }

    type Controller = DictationController<CoreProcess, MaybeOverlay, SystemPaster, MaybeHotkeys>;

    struct Inputs {
        hotkey_events: Option<UnboundedReceiver<HotkeyEvent>>,
        notifications: Option<Notifications>,
        confirmations: Option<UnboundedReceiver<Confirmation>>,
    }

    pub fn spawn(
        app: &AppHandle,
        hotkey_events: Option<UnboundedReceiver<HotkeyEvent>>,
        mode: ModeCell,
    ) {
        let core = app
            .try_state::<Arc<CoreProcess>>()
            .map(|core| core.inner().clone());
        let overlay = app
            .try_state::<Arc<Overlay>>()
            .map(|overlay| overlay.inner().clone());
        let hotkeys = app
            .try_state::<Arc<HotkeyService>>()
            .map(|hotkeys| hotkeys.inner().clone());

        app.manage(mode.clone());
        let language = LanguageCell::default();
        app.manage(language.clone());
        let learn_switch = crate::learn::LearnSwitch::default();
        app.manage(learn_switch.clone());
        let (confirmations, confirmation_rx) = tokio::sync::mpsc::unbounded_channel();
        app.manage(ConfirmSender(confirmations));

        let notifications = core.as_ref().map(|core| core.subscribe());
        let background_notifications = core.as_ref().map(|core| core.subscribe());
        let announce_notifications = core.as_ref().map(|core| core.subscribe());
        let announce_core = core.clone();
        let overlay = Arc::new(MaybeOverlay(overlay, app.clone()));
        let controller = match core {
            Some(core) => {
                let probe = Arc::new(crate::learn::SystemProbe {});
                let learner = Learner::new(core.clone(), overlay.clone(), probe)
                    .with_language(language.clone())
                    .with_switch(learn_switch.clone());
                let controller = DictationController::new(
                    core,
                    overlay.clone(),
                    Arc::new(SystemPaster::new()),
                    Arc::new(MaybeHotkeys(hotkeys)),
                    mode,
                )
                .with_language(language.clone())
                .with_phase_report(Arc::new(|phase, agent, member_id| {
                    crate::commands::tell_main_window(crate::commands::MainEvent::Dictation {
                        phase,
                        agent,
                        member_id,
                    });
                }))
                .with_question_report(Arc::new(|news| {
                    crate::commands::tell_main_window(crate::commands::MainEvent::from(news));
                }))
                .with_voice_level(Arc::new(|value| {
                    crate::commands::tell_main_window(crate::commands::MainEvent::VoiceLevel {
                        value: value.clamp(0.0, 1.0),
                    });
                }))
                .with_after_paste(Arc::new(learner))
                .with_media(Arc::new(SystemMedia::start()));
                #[cfg(target_os = "macos")]
                let controller =
                    controller.with_microphone_gate(Arc::new(super::macos_microphone_gate));
                Some(match app_front(app) {
                    Some(front) => controller.with_app_front(front),
                    None => controller,
                })
            }
            None => {
                log::error!("dictation is off: the Python core is not running");
                None
            }
        };
        if let Some(controller) = &controller {
            app.manage(DeskHandle(Arc::new(controller.clone())));
        }
        if let (Some(controller), Some(notifications)) = (&controller, background_notifications) {
            crate::background::spawn(app, Arc::new(controller.clone()), notifications);
            if let (Some(core), Some(announce)) = (announce_core, announce_notifications) {
                crate::background::announce_pending(core, announce);
            }
        }
        let inputs = Inputs {
            hotkey_events,
            notifications,
            confirmations: Some(confirmation_rx),
        };
        tauri::async_runtime::spawn(run(controller, overlay, language, inputs));
    }

    #[cfg(target_os = "macos")]
    fn app_front(app: &AppHandle) -> Option<AppFront> {
        app.get_webview_window(crate::MAIN_WINDOW)?;
        Some(Arc::new(|| {
            crate::commands::agent_page_on_screen() && crate::main_window_focused()
        }))
    }

    #[cfg(windows)]
    fn app_front(app: &AppHandle) -> Option<AppFront> {
        let window = app.get_webview_window(crate::MAIN_WINDOW)?;
        let hwnd = match window.hwnd() {
            Ok(hwnd) => hwnd.0 as isize,
            Err(err) => {
                log::warn!("no handle for the main window; questions all go to the overlay: {err}");
                return None;
            }
        };
        Some(Arc::new(move || {
            crate::commands::agent_page_on_screen() && main_window_in_front(hwnd)
        }))
    }

    #[cfg(windows)]
    fn main_window_in_front(hwnd: isize) -> bool {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, IsIconic, IsWindowVisible,
        };

        let hwnd = HWND(hwnd as *mut _);
        unsafe {
            GetForegroundWindow() == hwnd
                && IsWindowVisible(hwnd).as_bool()
                && !IsIconic(hwnd).as_bool()
        }
    }

    async fn run(
        controller: Option<Controller>,
        overlay: Arc<MaybeOverlay>,
        language: LanguageCell,
        inputs: Inputs,
    ) {
        let Inputs {
            mut hotkey_events,
            mut notifications,
            mut confirmations,
        } = inputs;
        let clock = Instant::now();
        let now_ms = || u64::try_from(clock.elapsed().as_millis()).unwrap_or(u64::MAX);
        let mut told_no_core = false;

        loop {
            tokio::select! {
                event = next(&mut hotkey_events) => match event {
                    Some(event) => {
                        if matches!(event, HotkeyEvent::CancelKey | HotkeyEvent::CancelReset) {
                            let reset = event == HotkeyEvent::CancelReset;
                            if !reset && controller.as_ref().is_some_and(|c| c.cancels_immediately()) {
                                if let Some(controller) = &controller { drop(controller.on_hotkey(HotkeyEvent::Cancel, now_ms())); }
                                continue;
                            }
                            #[cfg(windows)]
                            if !reset && overlay.0.as_ref().is_some_and(|overlay| overlay.dismiss_caption()) {
                                continue;
                            }
                            if !reset && !controller.as_ref().is_some_and(|c| c.app_shows_question()) { continue; }
                            if reset || controller.as_ref().is_some_and(|c| c.app_shows_question()) {
                                crate::commands::report_hotkey(event);
                            }
                            if reset || !controller.as_ref().is_some_and(|c| c.app_shows_question()) {
                                overlay.cancel_key(reset);
                            }
                            continue;
                        }
                        let acts = crate::commands::report_hotkey(event);
                        match &controller {
                            Some(controller) if acts => drop(controller.on_hotkey(event, now_ms())),
                            Some(_) => log::debug!("hotkey {event:?} only reported: the guide practises"),
                            None => {
                                log::info!("hotkey {event:?} ignored: the core is not running");
                                if matches!(
                                    event,
                                    HotkeyEvent::DictationDown
                                        | HotkeyEvent::AgentDown
                                        | HotkeyEvent::Tidy
                                        | HotkeyEvent::ConversationDown { .. }
                                ) && !told_no_core
                                {
                                    told_no_core = true;
                                    overlay.notice(notices::CORE_DOWN.text(&language.get()));
                                }
                            }
                        }
                    }
                    None => hotkey_events = None,
                },
                notification = next_notification(&mut notifications) => {
                    let Some(controller) = &controller else { continue };
                    match notification {
                        Ok(notification) => controller.on_notification(&notification, now_ms()),
                        Err(RecvError::Lagged(missed)) => {
                            log::warn!("missed {missed} notifications from the core; resetting the dictation");
                            drop(controller.on_hotkey(HotkeyEvent::Cancel, now_ms()));
                            controller.on_core_restarted();
                        }
                        Err(RecvError::Closed) => notifications = None,
                    }
                }
                answer = next(&mut confirmations) => match answer {
                    Some(confirmation) => match &controller {
                        Some(controller) => controller.on_answer_with_drafts(confirmation),

                        None => log::info!("an answer to a question is dropped: the core is not running"),
                    },
                    None => confirmations = None,
                },
            }
        }
    }

    async fn next<T>(receiver: &mut Option<UnboundedReceiver<T>>) -> Option<T> {
        match receiver {
            Some(receiver) => receiver.recv().await,
            None => pending().await,
        }
    }

    async fn next_notification(
        receiver: &mut Option<Notifications>,
    ) -> Result<Notification, RecvError> {
        match receiver {
            Some(receiver) => receiver.recv().await,
            None => pending().await,
        }
    }
}

#[cfg(target_os = "macos")]
fn macos_microphone_gate() -> Option<Notice> {
    use crate::macos::permissions::{self, Microphone};
    match permissions::microphone() {
        Microphone::Authorized => None,
        Microphone::Denied | Microphone::Restricted => Some(notices::MIC_DENIED),
        Microphone::NotDetermined => {
            permissions::ask_microphone();
            Some(notices::MIC_ASKED)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::device_settings::DeviceSettings;
    use crate::hotkey::{CancelSwitch, HotkeyEvent};
    use crate::notices::{
        ASK_FAILED, BUDGET, CORE_DOWN, ELEVATED, FOCUS_CHANGED, GREETING, INCOMPLETE, MIC_ASKED,
        MIC_DENIED, MIC_QUIET, NO_LOCAL_MODEL as NO_LOCAL_NOTICE, NO_MIC, NO_PASTE_PERMISSION,
        NO_SOUND, NO_TIDY_PERMISSION, NOT_READY, NOTHING_SELECTED, OFFLINE, TIDY_FAILED,
    };
    use crate::overlay::{Mode, OverlayApi, OverlayEvent, Progress, takes_clicks};
    use crate::paste::{CopyReason, PasteOutcome, Paster, Selection, Target};
    use crate::rpc::{CORE_EXITED, CoreApi, RpcError, TIMEOUT};
    use serde_json::{Value, json};
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use tokio::sync::Notify;

    #[derive(Default)]
    struct FakeCore {
        results: Mutex<HashMap<String, Result<Value, RpcError>>>,
        each: Mutex<HashMap<String, std::collections::VecDeque<Result<Value, RpcError>>>>,
        calls: Mutex<Vec<(String, Value)>>,
        order: Mutex<Vec<String>>,
        gate: Option<(String, Arc<Notify>)>,
        timeouts: Mutex<Vec<(String, Duration)>>,
        notify_hangs: std::sync::atomic::AtomicBool,
    }

    impl FakeCore {
        fn with(method: &str, result: Value) -> Self {
            let core = Self::default();
            core.script(method, Ok(result));
            core
        }

        fn failing(method: &str, err: RpcError) -> Self {
            let core = Self::default();
            core.script(method, Err(err));
            core
        }

        fn gated(mut self, method: &str) -> (Self, Arc<Notify>) {
            let gate = Arc::new(Notify::new());
            self.gate = Some((method.to_owned(), gate.clone()));
            (self, gate)
        }

        fn script(&self, method: &str, result: Result<Value, RpcError>) {
            self.results
                .lock()
                .unwrap()
                .insert(method.to_owned(), result);
        }

        fn script_each(&self, method: &str, replies: Vec<Value>) {
            self.each
                .lock()
                .unwrap()
                .insert(method.to_owned(), replies.into_iter().map(Ok).collect());
        }

        fn count(&self, method: &str) -> usize {
            self.calls
                .lock()
                .unwrap()
                .iter()
                .filter(|(m, _)| m == method)
                .count()
        }

        fn order(&self) -> Vec<String> {
            self.order.lock().unwrap().clone()
        }

        fn call_params(&self, method: &str) -> Value {
            self.calls
                .lock()
                .unwrap()
                .iter()
                .rev()
                .find(|(m, _)| m == method)
                .map(|(_, params)| params.clone())
                .unwrap_or_else(|| panic!("{method} was never called"))
        }
    }

    impl CoreApi for FakeCore {
        async fn call(&self, method: &str, params: Value) -> Result<Value, RpcError> {
            if method == "members.notification_enabled" {
                if self.notify_hangs.load(std::sync::atomic::Ordering::SeqCst) {
                    std::future::pending::<()>().await;
                }
                return self
                    .results
                    .lock()
                    .unwrap()
                    .get(method)
                    .cloned()
                    .unwrap_or_else(|| Ok(json!({"notify": false})));
            }
            self.calls.lock().unwrap().push((method.to_owned(), params));
            self.order.lock().unwrap().push(method.to_owned());
            if let Some((gated, gate)) = &self.gate
                && gated == method
            {
                gate.notified().await;
                self.order.lock().unwrap().push(format!("{method}:reply"));
            }
            let next = self
                .each
                .lock()
                .unwrap()
                .get_mut(method)
                .and_then(std::collections::VecDeque::pop_front);
            if let Some(reply) = next {
                return reply;
            }
            let scripted = self.results.lock().unwrap().get(method).cloned();
            scripted.unwrap_or_else(|| Ok(json!({})))
        }

        async fn call_within(
            &self,
            method: &str,
            params: Value,
            timeout: Duration,
        ) -> Result<Value, RpcError> {
            self.timeouts
                .lock()
                .unwrap()
                .push((method.to_owned(), timeout));
            self.call(method, params).await
        }
    }

    impl FakeCore {
        fn timeout(&self, method: &str) -> Option<Duration> {
            self.timeouts
                .lock()
                .unwrap()
                .iter()
                .rev()
                .find(|(m, _)| m == method)
                .map(|(_, timeout)| *timeout)
        }
    }

    #[derive(Default)]
    struct FakeOverlay {
        completions: Mutex<u32>,
        quiet_thoughts: Mutex<u32>,
        quiet_lines: Mutex<Vec<Vec<String>>>,
        greetings: Mutex<Vec<String>>,
        events: Mutex<Vec<String>>,
        timeline: Mutex<Vec<String>>,
        question_open: Mutex<bool>,
        mouse: Mutex<bool>,
        paused_hide: Mutex<
            Option<(
                std::sync::mpsc::SyncSender<()>,
                std::sync::mpsc::Receiver<()>,
            )>,
        >,
    }

    impl FakeOverlay {
        fn events(&self) -> Vec<String> {
            self.events.lock().unwrap().clone()
        }

        fn timeline(&self) -> Vec<String> {
            self.timeline.lock().unwrap().clone()
        }

        fn progress(&self) -> Vec<String> {
            self.timeline()
                .into_iter()
                .filter(|event| event.starts_with("progress:"))
                .collect()
        }

        fn push(&self, event: String) {
            self.timeline.lock().unwrap().push(event.clone());
            self.events.lock().unwrap().push(event);
        }

        fn mouse(&self) -> bool {
            *self.mouse.lock().unwrap()
        }

        fn question_open(&self) -> bool {
            *self.question_open.lock().unwrap()
        }

        fn track(&self, event: OverlayEvent) {
            match &event {
                OverlayEvent::Ask(_) => *self.question_open.lock().unwrap() = true,
                OverlayEvent::Show { .. }
                | OverlayEvent::Mode { .. }
                | OverlayEvent::Say { .. }
                | OverlayEvent::Notice { .. }
                | OverlayEvent::Operate { .. }
                | OverlayEvent::Hide
                | OverlayEvent::Complete => {
                    *self.question_open.lock().unwrap() = false;
                }
                _ => {}
            }
            if let Some(on) = takes_clicks(&event) {
                *self.mouse.lock().unwrap() = on;
            }
        }
    }

    fn mode_name(mode: Mode) -> String {
        format!("{mode:?}").to_lowercase()
    }

    impl OverlayApi for FakeOverlay {
        fn show(&self, mode: Mode) {
            self.track(OverlayEvent::Show { mode, line: None });
            self.push(format!("show:{}", mode_name(mode)));
        }
        fn greet(&self, line: &str) {
            self.track(OverlayEvent::Show {
                mode: Mode::Listening,
                line: Some(line.to_owned()),
            });
            self.greetings.lock().unwrap().push(line.to_owned());
            self.push("greet".to_owned());
        }
        fn set_mode(&self, mode: Mode) {
            self.track(OverlayEvent::Mode {
                mode,
                quiet: false,
                lines: Vec::new(),
            });
            self.push(format!("mode:{}", mode_name(mode)));
        }
        fn think_quietly(&self, lines: &[&str]) {
            self.track(OverlayEvent::Mode {
                mode: Mode::Thinking,
                quiet: true,
                lines: lines.iter().map(|&line| line.to_owned()).collect(),
            });
            *self.quiet_thoughts.lock().unwrap() += 1;
            self.quiet_lines
                .lock()
                .unwrap()
                .push(lines.iter().map(|&line| line.to_owned()).collect());
            self.push("mode:thinking".to_owned());
        }
        fn level(&self, value: f32) {
            self.track(OverlayEvent::Level { value });
            self.push(format!("level:{value}"));
        }
        fn notice(&self, text: &str) {
            self.track(OverlayEvent::Notice {
                text: text.to_owned(),
            });
            self.push(format!("notice:{text}"));
        }
        fn say(&self, prefix: &str, text: &str) {
            self.track(OverlayEvent::Say {
                prefix: prefix.to_owned(),
                text: text.to_owned(),
            });
            self.push(format!("say:{prefix}|{text}"));
        }
        fn ask(&self, prompt: &AskPrompt) {
            self.track(OverlayEvent::Ask(prompt.clone()));
            self.push(format!(
                "ask:{}|{:?}|{}|{}|{}|{}|{}",
                prompt.id,
                prompt.tier,
                prompt.prefix,
                prompt.text,
                prompt.yes,
                prompt.no,
                prompt.timeout_ms
            ));
        }
        fn hide(&self) {
            self.track(OverlayEvent::Hide);
            if let Some((entered, resume)) = self.paused_hide.lock().unwrap().take() {
                entered.send(()).unwrap();
                resume.recv().unwrap();
            }
            self.push("hide".to_owned());
        }
        fn complete(&self) {
            *self.completions.lock().unwrap() += 1;
            self.hide();
        }
        fn progress(&self, progress: Progress) {
            self.track(OverlayEvent::Progress(progress));
            let stage = format!("{:?}", progress.stage).to_lowercase();
            self.timeline.lock().unwrap().push(format!(
                "progress:{stage}:{}/{}:{}",
                progress.done, progress.total, progress.audio_seconds
            ));
        }
    }

    struct FakePaster {
        foreground: Option<Target>,
        outcome: PasteOutcome,
        delivered: Mutex<Vec<String>>,
        gate: Option<(Arc<Notify>, Mutex<std::sync::mpsc::Receiver<()>>)>,
        stolen: Mutex<bool>,
        refocused: Mutex<Vec<Target>>,
        selection: Selection,
        next_selection: Option<Selection>,
        copies: Mutex<u32>,
        clipboard: Mutex<String>,
    }

    impl FakePaster {
        fn target(process_name: &str) -> Target {
            Target {
                hwnd: 42,
                pid: 7,
                process_name: process_name.to_owned(),
                is_elevated: false,
            }
        }

        fn pasting(process_name: &str) -> Self {
            Self {
                foreground: Some(Self::target(process_name)),
                outcome: PasteOutcome::Pasted,
                delivered: Mutex::default(),
                gate: None,
                stolen: Mutex::default(),
                refocused: Mutex::default(),
                selection: Selection::Nothing,
                next_selection: None,
                copies: Mutex::default(),
                clipboard: Mutex::new(USER_CLIPBOARD.to_owned()),
            }
        }

        fn selecting(self, selection: Selection) -> Self {
            Self { selection, ..self }
        }

        fn copies(&self) -> u32 {
            *self.copies.lock().unwrap()
        }

        fn clipboard(&self) -> String {
            self.clipboard.lock().unwrap().clone()
        }

        fn gated(mut self) -> (Self, Arc<Notify>, std::sync::mpsc::Sender<()>) {
            let entered = Arc::new(Notify::new());
            let (release, waiting) = std::sync::mpsc::channel();
            self.gate = Some((entered.clone(), Mutex::new(waiting)));
            (self, entered, release)
        }

        fn copying(process_name: &str, reason: CopyReason) -> Self {
            Self {
                outcome: PasteOutcome::CopiedOnly(reason),
                ..Self::pasting(process_name)
            }
        }

        fn delivered(&self) -> Vec<String> {
            self.delivered.lock().unwrap().clone()
        }
    }

    const USER_CLIPBOARD: &str = "我自己複製的";

    impl Paster for FakePaster {
        fn copy_selection(&self, at_key: Option<&Target>) -> Selection {
            assert_eq!(
                at_key,
                self.foreground.as_ref(),
                "copied in the window that had focus when the key was pressed"
            );
            *self.copies.lock().unwrap() += 1;
            if self.copies() > 1
                && let Some(next) = &self.next_selection
            {
                return next.clone();
            }
            self.selection.clone()
        }

        fn foreground(&self) -> Option<Target> {
            if *self.stolen.lock().unwrap() {
                return Some(Target {
                    hwnd: 99,
                    pid: std::process::id(),
                    process_name: "app.exe".to_owned(),
                    is_elevated: false,
                });
            }
            self.foreground.clone()
        }

        fn refocus(&self, target: &Target) -> bool {
            self.refocused.lock().unwrap().push(target.clone());
            *self.stolen.lock().unwrap() = false;
            true
        }

        fn deliver(&self, text: &str, at_stop: Option<&Target>) -> PasteOutcome {
            if at_stop.is_none() && self.foreground.is_some() {
                *self.clipboard.lock().unwrap() = text.to_owned();
                return PasteOutcome::CopiedOnly(CopyReason::NoTarget);
            }
            assert_eq!(
                at_stop,
                self.foreground.as_ref(),
                "delivered to the target taken at stop"
            );
            self.delivered.lock().unwrap().push(text.to_owned());
            if let Some((entered, waiting)) = &self.gate {
                entered.notify_one();
                waiting.lock().unwrap().recv().unwrap();
            }
            if matches!(self.outcome, PasteOutcome::CopiedOnly(_)) {
                *self.clipboard.lock().unwrap() = text.to_owned();
            }
            self.outcome
        }
    }

    #[derive(Default)]
    struct FakeCancel {
        last: Mutex<Option<bool>>,
        probe: Mutex<Option<Arc<Mutex<State>>>>,
        sets: Mutex<Vec<(bool, bool)>>,
    }

    impl FakeCancel {
        fn last(&self) -> Option<bool> {
            *self.last.lock().unwrap()
        }

        fn sets(&self) -> Vec<(bool, bool)> {
            self.sets.lock().unwrap().clone()
        }
    }

    impl CancelSwitch for FakeCancel {
        fn set(&self, on: bool) {
            let held = self.probe.lock().unwrap().as_ref().is_some_and(|state| {
                matches!(state.try_lock(), Err(std::sync::TryLockError::WouldBlock))
            });
            self.sets.lock().unwrap().push((on, held));
            *self.last.lock().unwrap() = Some(on);
        }
    }

    type Ctl = DictationController<FakeCore, FakeOverlay, FakePaster, FakeCancel>;

    fn controller_in(mode: DictationMode, core: FakeCore, paster: FakePaster) -> Ctl {
        let cell = ModeCell::default();
        cell.set(mode);
        DictationController::new(
            Arc::new(core),
            Arc::new(FakeOverlay::default()),
            Arc::new(paster),
            Arc::new(FakeCancel::default()),
            cell,
        )
    }

    fn controller(core: FakeCore, paster: FakePaster) -> Ctl {
        controller_in(DictationMode::Hold, core, paster)
    }

    const BOTH_MODES: [DictationMode; 2] = [DictationMode::Toggle, DictationMode::Hold];

    fn stop_result(text: &str, fallback_reason: Option<&str>) -> Value {
        json!({"id": 1, "text": text, "fallback_reason": fallback_reason})
    }

    async fn run(c: &Ctl, ev: HotkeyEvent, t: u64) {
        if let Some(h) = c.on_hotkey(ev, t) {
            h.await.unwrap();
        }
    }

    fn notice(zh: &str) -> String {
        format!("notice:{zh}")
    }

    async fn settle() {
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
    }

    fn position(order: &[String], what: &str) -> usize {
        order
            .iter()
            .position(|entry| entry == what)
            .unwrap_or_else(|| panic!("{what} is not in {order:?}"))
    }

    #[tokio::test]
    async fn hold_then_release_pastes_cleaned_text() {
        let c = controller(
            FakeCore::with(
                "dictation.stop",
                json!({"text": "明天下午三點開會。", "fallback_reason": null}),
            ),
            FakePaster::pasting("Code.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.cancel().last(), Some(true));
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(c.paster().delivered(), vec!["明天下午三點開會。"]);
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "mode:thinking", "hide"]
        );
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        assert_eq!(
            c.core().call_params("dictation.stop")["target_app"],
            "Code.exe"
        );
        let session = c.core().call_params("dictation.start")["session_id"].clone();
        assert!(session.as_str().is_some_and(|s| !s.is_empty()));
        assert_eq!(
            c.core().call_params("dictation.stop")["session_id"],
            session
        );
    }

    #[tokio::test]
    async fn a_word_said_again_and_again_never_reaches_the_dictionary() {
        let core = FakeCore::with("dictation.stop", stop_result("用 Tailscale 連回家。", None));
        let c = controller(core, FakePaster::pasting("Code.exe"));
        for round in 0..10 {
            let at = round * 2000;
            run(&c, HotkeyEvent::DictationDown, at).await;
            run(&c, HotkeyEvent::DictationUp, at + 900).await;
        }
        assert_eq!(c.paster().delivered().len(), 10);
        assert!(
            c.core()
                .order()
                .iter()
                .all(|method| !method.starts_with("dictionary.")),
            "{:?}",
            c.core().order()
        );
    }

    fn toggle_controller(core: FakeCore, paster: FakePaster) -> Ctl {
        controller_in(DictationMode::Toggle, core, paster)
    }

    #[test]
    fn the_mode_cell_starts_in_toggle_mode_like_the_settings() {
        assert_eq!(ModeCell::default().get(), DictationMode::Toggle);
        assert_eq!(
            ModeCell::default().get(),
            DeviceSettings::default().dictation_mode
        );
    }

    #[tokio::test]
    async fn toggle_a_press_starts_its_release_does_nothing_the_next_press_stops() {
        let c = toggle_controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.cancel().last(), Some(true));
        run(&c, HotkeyEvent::DictationUp, 120).await;
        assert_eq!(c.phase(), Phase::Recording, "the release does not stop it");
        assert_eq!(c.core().count("dictation.stop"), 0);
        run(&c, HotkeyEvent::DictationDown, 2000).await;
        assert_eq!(c.paster().delivered(), vec!["好"]);
        assert_eq!(c.phase(), Phase::Idle);
        run(&c, HotkeyEvent::DictationUp, 2100).await;
        assert_eq!(
            c.phase(),
            Phase::Idle,
            "the release of the stopping press does nothing"
        );
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "mode:thinking", "hide"]
        );
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[tokio::test]
    async fn toggle_holding_the_key_long_changes_nothing() {
        let c = toggle_controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 10_000).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.core().count("dictation.stop"), 0);
        run(&c, HotkeyEvent::DictationDown, 30_000).await;
        assert_eq!(c.paster().delivered(), vec!["好"]);
        run(&c, HotkeyEvent::DictationUp, 40_000).await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.core().count("dictation.start"), 1);
    }

    #[tokio::test]
    async fn toggle_each_dictation_starts_afresh() {
        let c = toggle_controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        for start in [0, 10_000] {
            run(&c, HotkeyEvent::DictationDown, start).await;
            run(&c, HotkeyEvent::DictationUp, start + 100).await;
            run(&c, HotkeyEvent::DictationDown, start + 3000).await;
            run(&c, HotkeyEvent::DictationUp, start + 3100).await;
        }
        assert_eq!(c.core().count("dictation.start"), 2);
        assert_eq!(c.core().count("dictation.stop"), 2);
        assert_eq!(c.paster().delivered(), vec!["好", "好"]);
    }

    #[tokio::test]
    async fn toggle_escape_after_the_release_cancels() {
        let c = toggle_controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 100).await;
        run(&c, HotkeyEvent::Cancel, 2000).await;
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(c.core().count("dictation.stop"), 0);
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        run(&c, HotkeyEvent::DictationDown, 4000).await;
        assert_eq!(c.core().count("dictation.start"), 2);
        assert_eq!(c.phase(), Phase::Recording);
    }

    #[tokio::test]
    async fn toggle_escape_with_the_key_still_down_cancels_and_its_release_is_ignored() {
        let c = toggle_controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::Cancel, 500).await;
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(c.phase(), Phase::Idle);
        run(&c, HotkeyEvent::DictationUp, 700).await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.core().count("dictation.stop"), 0);
        run(&c, HotkeyEvent::DictationDown, 3000).await;
        assert_eq!(c.core().count("dictation.start"), 2);
        assert_eq!(c.phase(), Phase::Recording);
    }

    #[tokio::test]
    async fn toggle_escape_while_processing_drops_the_late_result() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("太晚了", None)).gated("dictation.stop");
        let c = toggle_controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 100).await;
        let stop = c
            .on_hotkey(HotkeyEvent::DictationDown, 3000)
            .expect("the stop runs in a task");
        tokio::task::yield_now().await;
        assert_eq!(c.phase(), Phase::Processing);
        run(&c, HotkeyEvent::Cancel, 3200).await;
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(c.phase(), Phase::Idle);
        gate.notify_one();
        stop.await.unwrap();
        assert!(c.paster().delivered().is_empty());
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn toggle_a_press_while_processing_is_ignored() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.stop");
        let c = toggle_controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 100).await;
        let stop = c
            .on_hotkey(HotkeyEvent::DictationDown, 3000)
            .expect("the stop runs in a task");
        tokio::task::yield_now().await;
        run(&c, HotkeyEvent::DictationUp, 3100).await;
        run(&c, HotkeyEvent::DictationDown, 3500).await;
        run(&c, HotkeyEvent::DictationUp, 3600).await;
        run(&c, HotkeyEvent::DictationDown, 3800).await;
        run(&c, HotkeyEvent::DictationUp, 3900).await;
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.core().count("dictation.cancel"), 0);
        assert_eq!(c.phase(), Phase::Processing);
        gate.notify_one();
        stop.await.unwrap();
        assert_eq!(c.paster().delivered(), vec!["好"]);
        assert_eq!(c.phase(), Phase::Idle);
        run(&c, HotkeyEvent::DictationDown, 9000).await;
        assert_eq!(c.core().count("dictation.start"), 2);
    }

    #[tokio::test]
    async fn toggle_a_stray_release_does_nothing() {
        let c = toggle_controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationUp, 0).await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.core().count("dictation.start"), 0);
        assert!(c.overlay().events().is_empty());
        run(&c, HotkeyEvent::DictationDown, 500).await;
        assert_eq!(c.phase(), Phase::Recording, "the key still works");
    }

    #[tokio::test]
    async fn toggle_a_second_down_without_a_release_is_auto_repeat() {
        let c = toggle_controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationDown, 100).await;
        run(&c, HotkeyEvent::DictationDown, 200).await;
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.core().count("dictation.stop"), 0);
        assert_eq!(c.phase(), Phase::Recording);
    }

    #[tokio::test]
    async fn toggle_the_stop_is_sent_even_before_the_start_was_answered() {
        let (c, gate) = with_gated_start_in(
            DictationMode::Toggle,
            FakeCore::with("dictation.stop", stop_result("好", None)),
        );
        let down = c
            .on_hotkey(HotkeyEvent::DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        run(&c, HotkeyEvent::DictationUp, 80).await;
        let stop = c
            .on_hotkey(HotkeyEvent::DictationDown, 300)
            .expect("the stop runs in a task");
        settle().await;
        assert_eq!(c.phase(), Phase::Processing);
        assert_eq!(c.core().count("dictation.stop"), 0);
        gate.notify_one();
        down.await.unwrap();
        stop.await.unwrap();
        assert_eq!(
            c.core().order(),
            vec!["dictation.start", "dictation.start:reply", "dictation.stop"]
        );
        assert_eq!(c.paster().delivered(), vec!["好"]);
    }

    #[tokio::test]
    async fn toggle_a_failed_start_leaves_the_next_press_a_start() {
        let c = toggle_controller(
            FakeCore::failing("dictation.start", RpcError::new(1004, "no microphone")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        assert_eq!(c.phase(), Phase::Idle);
        run(&c, HotkeyEvent::DictationUp, 100).await;
        run(&c, HotkeyEvent::DictationDown, 5000).await;
        assert_eq!(c.core().count("dictation.start"), 2, "not a stop");
        assert_eq!(c.core().count("dictation.stop"), 0);
    }

    #[tokio::test]
    async fn hold_a_quick_press_stops_too_however_short() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 60).await;
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(c.paster().delivered(), vec!["好"]);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn hold_a_long_press_stops_on_release() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationDown, 500).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(
            c.core().count("dictation.stop"),
            0,
            "nothing stops it while the key is down"
        );
        run(&c, HotkeyEvent::DictationUp, 60_000).await;
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(c.paster().delivered(), vec!["好"]);
    }

    #[tokio::test]
    async fn hold_a_stray_release_does_nothing() {
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationUp, 0).await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.core().count("dictation.stop"), 0);
        assert!(c.overlay().events().is_empty());
    }

    #[tokio::test]
    async fn hold_the_release_after_a_stop_does_not_stop_again() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        run(&c, HotkeyEvent::DictationUp, 1000).await;
        assert_eq!(c.core().count("dictation.stop"), 1);
    }

    #[tokio::test]
    async fn changing_the_mode_during_a_toggle_dictation_takes_effect_from_the_next_one() {
        let c = toggle_controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        c.mode().set(DictationMode::Hold);
        run(&c, HotkeyEvent::DictationUp, 200).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.core().count("dictation.stop"), 0);
        run(&c, HotkeyEvent::DictationDown, 3000).await;
        assert_eq!(c.core().count("dictation.stop"), 1);
        run(&c, HotkeyEvent::DictationUp, 3100).await;
        assert_eq!(c.phase(), Phase::Idle);

        run(&c, HotkeyEvent::DictationDown, 6000).await;
        run(&c, HotkeyEvent::DictationUp, 6100).await;
        assert_eq!(c.core().count("dictation.start"), 2);
        assert_eq!(c.core().count("dictation.stop"), 2);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn changing_the_mode_during_a_hold_dictation_takes_effect_from_the_next_one() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        c.mode().set(DictationMode::Toggle);
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(c.phase(), Phase::Idle);

        run(&c, HotkeyEvent::DictationDown, 5000).await;
        run(&c, HotkeyEvent::DictationUp, 5100).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.core().count("dictation.stop"), 1);
        run(&c, HotkeyEvent::DictationDown, 8000).await;
        assert_eq!(c.core().count("dictation.stop"), 2);
    }

    #[test]
    fn the_mode_cell_is_shared_between_clones() {
        let cell = ModeCell::default();
        let other = cell.clone();
        other.set(DictationMode::Hold);
        assert_eq!(cell.get(), DictationMode::Hold);
        cell.set(DictationMode::Toggle);
        assert_eq!(other.get(), DictationMode::Toggle);
    }

    #[tokio::test]
    async fn each_recording_gets_a_new_session_id() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let first = c.core().call_params("dictation.start")["session_id"].clone();
        run(&c, HotkeyEvent::DictationUp, 900).await;
        run(&c, HotkeyEvent::DictationDown, 5000).await;
        let second = c.core().call_params("dictation.start")["session_id"].clone();
        assert_ne!(first, second);
    }

    #[tokio::test]
    async fn empty_result_hides_without_pasting() {
        let c = controller(
            FakeCore::with(
                "dictation.stop",
                json!({"id": null, "text": "", "fallback_reason": "empty"}),
            ),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert!(c.paster().delivered().is_empty());
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        assert_eq!(c.phase(), Phase::Idle);
    }

    fn empty_result(silent: bool) -> Value {
        json!({"id": null, "text": "", "fallback_reason": "empty", "silent": silent})
    }

    #[tokio::test]
    async fn empty_and_silent_result_shows_the_no_sound_notice() {
        let c = controller(
            FakeCore::with("dictation.stop", empty_result(true)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert!(c.paster().delivered().is_empty());
        assert_eq!(
            c.overlay().events(),
            vec![
                "show:listening".to_owned(),
                "mode:thinking".to_owned(),
                notice(NO_SOUND.zh)
            ],
            "no hide after the notice: it would cancel it"
        );
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[tokio::test]
    async fn empty_and_not_silent_result_just_hides() {
        let c = controller(
            FakeCore::with("dictation.stop", empty_result(false)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert!(c.paster().delivered().is_empty());
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "mode:thinking", "hide"]
        );
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[tokio::test]
    async fn a_silent_flag_that_is_not_a_boolean_is_not_silent() {
        for silent in [json!(null), json!("true"), json!(1)] {
            let c = controller(
                FakeCore::with(
                    "dictation.stop",
                    json!({"id": null, "text": "", "fallback_reason": "empty", "silent": silent}),
                ),
                FakePaster::pasting("notepad.exe"),
            );
            run(&c, HotkeyEvent::DictationDown, 0).await;
            run(&c, HotkeyEvent::DictationUp, 900).await;
            assert_eq!(c.overlay().events().last().unwrap(), "hide", "{silent}");
        }
    }

    #[tokio::test]
    async fn the_no_sound_notice_is_shown_every_time() {
        let c = controller(
            FakeCore::with("dictation.stop", empty_result(true)),
            FakePaster::pasting("notepad.exe"),
        );
        for start in [0, 10_000] {
            run(&c, HotkeyEvent::DictationDown, start).await;
            run(&c, HotkeyEvent::DictationUp, start + 900).await;
        }
        let shown = c
            .overlay()
            .events()
            .into_iter()
            .filter(|event| *event == notice(NO_SOUND.zh))
            .count();
        assert_eq!(shown, 2);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn the_no_sound_notice_works_in_toggle_mode_too() {
        let c = toggle_controller(
            FakeCore::with("dictation.stop", empty_result(true)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 100).await;
        run(&c, HotkeyEvent::DictationDown, 3000).await;
        ends_with_notice(&c, NO_SOUND.zh);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn escape_while_processing_drops_a_late_silent_result() {
        let (core, gate) =
            FakeCore::with("dictation.stop", empty_result(true)).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let up = c
            .on_hotkey(HotkeyEvent::DictationUp, 900)
            .expect("the stop runs in a task");
        tokio::task::yield_now().await;
        run(&c, HotkeyEvent::Cancel, 1200).await;
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        let events_after_cancel = c.overlay().events();

        gate.notify_one();
        up.await.unwrap();
        assert_eq!(c.overlay().events(), events_after_cancel, "no late notice");
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn a_late_silent_result_leaves_a_new_dictation_its_overlay() {
        let (core, gate) =
            FakeCore::with("dictation.stop", empty_result(true)).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let up = c
            .on_hotkey(HotkeyEvent::DictationUp, 900)
            .expect("the stop runs in a task");
        tokio::task::yield_now().await;
        run(&c, HotkeyEvent::Cancel, 1000).await;
        run(&c, HotkeyEvent::DictationDown, 1500).await;
        assert_eq!(c.phase(), Phase::Recording);

        gate.notify_one();
        up.await.unwrap();
        assert!(
            !c.overlay().events().contains(&notice(NO_SOUND.zh)),
            "the old dictation's notice must not wipe the new one's emblem"
        );
        assert_eq!(c.phase(), Phase::Recording);
    }

    #[tokio::test]
    async fn dictation_switch_cancels_active_dictation_and_leaves_voice_recording_alone() {
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        assert_eq!(c.phase(), Phase::Recording);
        run(&c, HotkeyEvent::DictationDisabled, 100).await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(c.core().count("dictation.stop"), 0);

        run(&c, HotkeyEvent::AgentDown, 1000).await;
        assert_eq!(c.phase(), Phase::Recording);
        run(&c, HotkeyEvent::DictationDisabled, 1100).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.core().count("dictation.cancel"), 1);
    }

    #[tokio::test]
    async fn a_microphone_the_app_may_not_use_is_said_at_once_and_nothing_is_recorded() {
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"))
            .with_microphone_gate(Arc::new(|| Some(MIC_DENIED)));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(c.core().count("dictation.start"), 0);
        assert_eq!(c.core().count("dictation.stop"), 0);
        assert!(
            !c.overlay()
                .events()
                .iter()
                .any(|event| event == "show:listening")
        );
        ends_with_notice(&c, MIC_DENIED.zh);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn a_microphone_macos_has_not_decided_yet_is_asked_and_the_press_shows_no_listening() {
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = seen.clone();
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"))
            .with_microphone_gate(Arc::new(|| Some(MIC_ASKED)))
            .with_phase_report(Arc::new(move |phase, agent, _member| {
                sink.lock().unwrap().push((phase, agent));
            }));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(c.core().count("dictation.start"), 0);
        assert_eq!(c.core().count("dictation.stop"), 0);
        assert!(
            !c.overlay()
                .events()
                .iter()
                .any(|event| event == "show:listening")
        );
        ends_with_notice(&c, MIC_ASKED.zh);
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(*seen.lock().unwrap(), [(DictationPhase::Failed, false)]);
    }

    #[tokio::test]
    async fn an_allowed_microphone_records_as_before() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("文字", None)),
            FakePaster::pasting("notepad.exe"),
        )
        .with_microphone_gate(Arc::new(|| None));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.paster().delivered(), vec!["文字"]);
    }

    #[tokio::test]
    async fn elevated_target_shows_notice() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("文字", None)),
            FakePaster::copying("powershell.exe", CopyReason::Elevated),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(c.paster().delivered(), vec!["文字"]);
        assert_eq!(c.overlay().events().last().unwrap(), &notice(ELEVATED.zh));
        assert!(
            !c.overlay().events().contains(&"hide".to_owned()),
            "a hide would cancel the notice"
        );
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn focus_changed_shows_notice() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("文字", None)),
            FakePaster::copying("notepad.exe", CopyReason::FocusChanged),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(
            c.overlay().events().last().unwrap(),
            &notice(FOCUS_CHANGED.zh)
        );
    }

    #[tokio::test]
    async fn no_microphone_returns_to_idle() {
        let c = controller(
            FakeCore::failing("dictation.start", RpcError::new(1004, "no microphone")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        assert_eq!(c.overlay().events().last().unwrap(), &notice(NO_MIC.zh));
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(c.core().count("dictation.stop"), 0);
        assert_eq!(c.overlay().events().last().unwrap(), &notice(NO_MIC.zh));
    }

    #[tokio::test]
    async fn escape_during_processing_drops_late_result() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("太晚了", None)).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let up = c
            .on_hotkey(HotkeyEvent::DictationUp, 900)
            .expect("the stop runs in a task");
        tokio::task::yield_now().await;
        assert_eq!(c.phase(), Phase::Processing);
        run(&c, HotkeyEvent::Cancel, 1200).await;
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(
            c.core().call_params("dictation.cancel")["session_id"],
            c.core().call_params("dictation.start")["session_id"]
        );
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        let events_after_cancel = c.overlay().events();

        gate.notify_one();
        up.await.unwrap();
        assert!(c.paster().delivered().is_empty());
        assert_eq!(c.overlay().events(), events_after_cancel);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn escape_while_recording_cancels() {
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::Cancel, 2000).await;
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(c.phase(), Phase::Idle);
        run(&c, HotkeyEvent::DictationUp, 2500).await;
        assert_eq!(c.core().count("dictation.stop"), 0);
        run(&c, HotkeyEvent::DictationDown, 4000).await;
        assert_eq!(c.core().count("dictation.start"), 2);
        assert_eq!(c.phase(), Phase::Recording);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_finishing_hide_cannot_overtake_the_next_recordings_show() {
        let c = toggle_controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 100).await;
        let id = c.core().call_params("dictation.start")["session_id"]
            .as_str()
            .unwrap()
            .to_owned();
        let (entered, waiting) = std::sync::mpsc::sync_channel(0);
        let (resume, paused) = std::sync::mpsc::sync_channel(0);
        *c.overlay().paused_hide.lock().unwrap() = Some((entered, paused));
        let ending = c.clone();
        let finish = std::thread::spawn(move || {
            ending.finish(&id, |this| this.overlay.hide());
        });
        waiting.recv().unwrap();

        let next = c.clone();
        let runtime = tokio::runtime::Handle::current();
        let (attempted, attempt) = std::sync::mpsc::sync_channel(0);
        let (started, start_done) = std::sync::mpsc::sync_channel(1);
        let start = std::thread::spawn(move || {
            let _runtime = runtime.enter();
            attempted.send(()).unwrap();
            let task = next.on_hotkey(HotkeyEvent::DictationDown, 3000);
            started.send(()).unwrap();
            task
        });
        attempt.recv().unwrap();
        let _ = start_done.recv_timeout(std::time::Duration::from_millis(100));
        resume.send(()).unwrap();
        finish.join().unwrap();
        if let Some(task) = start.join().unwrap() {
            task.await.unwrap();
        }
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "hide", "show:listening"]
        );
    }

    #[tokio::test]
    async fn toggle_cancel_between_recordings_resets_holdtap_and_shows_each_session() {
        let c = toggle_controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 100).await;
        run(&c, HotkeyEvent::Cancel, 2000).await;
        run(&c, HotkeyEvent::DictationDown, 3000).await;
        run(&c, HotkeyEvent::DictationUp, 3100).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.core().count("dictation.start"), 2);
        assert_eq!(c.core().count("dictation.stop"), 0);
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "hide", "show:listening"]
        );
    }

    #[tokio::test]
    async fn escape_while_idle_does_nothing() {
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::Cancel, 0).await;
        assert_eq!(c.core().count("dictation.cancel"), 0);
        assert!(c.overlay().events().is_empty());
    }

    #[tokio::test]
    async fn press_during_processing_is_ignored() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let up = c
            .on_hotkey(HotkeyEvent::DictationUp, 900)
            .expect("the stop runs in a task");
        tokio::task::yield_now().await;
        run(&c, HotkeyEvent::DictationDown, 1000).await;
        run(&c, HotkeyEvent::DictationUp, 1500).await;
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.phase(), Phase::Processing);
        gate.notify_one();
        up.await.unwrap();
        assert_eq!(c.paster().delivered(), vec!["好"]);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn core_failure_still_returns_to_idle() {
        let c = controller(
            FakeCore::failing("dictation.stop", RpcError::new(-32603, "internal error")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "mode:thinking", "hide"]
        );
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        assert!(c.paster().delivered().is_empty());
    }

    #[tokio::test]
    async fn a_failed_start_returns_to_idle() {
        let c = controller(
            FakeCore::failing("dictation.start", RpcError::new(-32603, "internal error")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        assert_eq!(c.overlay().events(), vec!["show:listening", "hide"]);
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
    }

    fn ends_with_notice(c: &Ctl, expected: &str) {
        let events = c.overlay().events();
        assert_eq!(events.last().unwrap(), &notice(expected), "{events:?}");
    }

    #[tokio::test]
    async fn a_notice_is_shown_in_the_interface_language_and_in_that_one_only() {
        for (language, expected) in [
            ("zh-TW", NO_MIC.zh),
            ("en", NO_MIC.en),
            ("ja", NO_MIC.ja),
            ("fr", NO_MIC.text("fr")),
            ("ar", NO_MIC.en),
        ] {
            let c = controller(
                FakeCore::failing("dictation.start", RpcError::new(1004, "no microphone")),
                FakePaster::pasting("notepad.exe"),
            );
            c.language().set(language);
            run(&c, HotkeyEvent::DictationDown, 0).await;
            assert_eq!(
                c.overlay().events(),
                vec!["show:listening".to_owned(), notice(expected)],
                "{language}"
            );
        }
    }

    #[tokio::test]
    async fn a_language_change_reaches_the_next_notice() {
        let c = controller(
            FakeCore::failing("dictation.start", RpcError::new(1004, "no microphone")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        ends_with_notice(&c, NO_MIC.zh);
        run(&c, HotkeyEvent::DictationUp, 300).await;
        c.language().set("en");
        run(&c, HotkeyEvent::DictationDown, 5000).await;
        ends_with_notice(&c, NO_MIC.en);
    }

    #[tokio::test]
    async fn the_fallback_notices_follow_the_language_too() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("原文", Some("budget"))),
            FakePaster::pasting("notepad.exe"),
        );
        c.language().set("ja");
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        ends_with_notice(&c, BUDGET.ja);
    }

    #[tokio::test]
    async fn no_microphone_at_stop_shows_the_notice() {
        let c = controller(
            FakeCore::failing("dictation.stop", RpcError::new(1004, "no microphone")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        ends_with_notice(&c, NO_MIC.zh);
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[tokio::test]
    async fn known_speech_prerequisites_keep_their_exact_repair_place() {
        for (requirement, words) in [
            ("local_model", notices::LOCAL_MODEL_MISSING.zh),
            ("cloud_credentials", notices::CLOUD_STT_MISSING.zh),
        ] {
            let mut error = RpcError::new(1001, "synthetic");
            error.data = Some(
                json!({"missing": {"resource": "stt", "requirement": requirement, "state": "missing", "repair": "dictation"}}),
            );
            let c = controller(
                FakeCore::failing("dictation.start", error),
                FakePaster::pasting("notepad.exe"),
            );
            run(&c, HotkeyEvent::DictationDown, 0).await;
            ends_with_notice(&c, words);
        }
    }

    #[tokio::test]
    async fn not_configured_at_start_says_the_model_is_not_ready() {
        let c = controller(
            FakeCore::failing("dictation.start", RpcError::new(1001, "not configured")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening".to_owned(), notice(NOT_READY.zh)]
        );
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[tokio::test]
    async fn no_local_model_at_stop_says_the_cloud_failed_with_nothing_to_fall_back_on() {
        let c = controller(
            FakeCore::failing("dictation.stop", RpcError::new(1006, "no local model")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        ends_with_notice(&c, NO_LOCAL_NOTICE.zh);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn an_incomplete_result_is_pasted_and_then_says_so() {
        let c = controller(
            FakeCore::with(
                "dictation.stop",
                json!({"text": "前半段", "fallback_reason": null, "incomplete": true}),
            ),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(c.paster().delivered(), vec!["前半段"]);
        ends_with_notice(&c, INCOMPLETE.zh);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn a_gap_and_its_post_paste_notice_use_the_dictation_language() {
        for (language, text, expected) in [
            (
                "zh-TW",
                "前文（這段沒有聽清楚）後文",
                "《否。部分語音無法辨識，文字已標示缺漏。》",
            ),
            (
                "ja",
                "前文（この部分は聞き取れませんでした）後文",
                "《否。一部の音声を認識できませんでした。欠落箇所を表示しました。》",
            ),
            (
                "en",
                "Before (this part was not heard) after",
                "《Negative. Some speech could not be transcribed. Gaps are marked in the text.》",
            ),
        ] {
            let (core, gate) = FakeCore::with(
                "dictation.stop",
                json!({
                    "text": text, "incomplete": true, "ui_language": language,
                }),
            )
            .gated("dictation.stop");
            let (paster, paste_entered, paste_release) = FakePaster::pasting("notepad.exe").gated();
            let c = controller(core, paster);
            c.language().set(language);
            run(&c, HotkeyEvent::DictationDown, 0).await;
            assert_eq!(
                c.core().call_params("dictation.start")["ui_language"],
                language
            );
            let task = c.on_hotkey(HotkeyEvent::DictationUp, 900).unwrap();
            settle().await;
            assert_eq!(c.core().count("dictation.stop"), 1);
            assert!(c.paster().delivered().is_empty());
            assert!(!c.overlay().events().contains(&notice(expected)));
            c.language().set(if language == "en" { "ja" } else { "en" });
            gate.notify_one();
            paste_entered.notified().await;
            assert!(!c.overlay().events().contains(&notice(expected)));
            paste_release.send(()).unwrap();
            task.await.unwrap();
            assert_eq!(c.paster().delivered(), vec![text]);
            ends_with_notice(&c, expected);
        }
    }

    #[tokio::test]
    async fn not_configured_at_stop_says_the_model_is_not_ready() {
        let c = controller(
            FakeCore::failing("dictation.stop", RpcError::new(1001, "not configured")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        ends_with_notice(&c, NOT_READY.zh);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn a_core_that_is_gone_is_reported_once_until_it_restarts() {
        let c = controller(
            FakeCore::failing(
                "dictation.start",
                RpcError::new(CORE_EXITED, "the core is not running"),
            ),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening".to_owned(), notice(CORE_DOWN.zh)]
        );
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));

        run(&c, HotkeyEvent::DictationUp, 300).await;
        run(&c, HotkeyEvent::DictationDown, 5000).await;
        let events = c.overlay().events();
        assert_eq!(&events[2..], ["show:listening", "hide"]);
        c.on_core_down();
        run(&c, HotkeyEvent::DictationUp, 5300).await;
        run(&c, HotkeyEvent::DictationDown, 9000).await;
        assert_eq!(c.overlay().events().last().unwrap(), "hide");

        c.on_core_restarted();
        run(&c, HotkeyEvent::DictationUp, 9300).await;
        run(&c, HotkeyEvent::DictationDown, 12000).await;
        ends_with_notice(&c, CORE_DOWN.zh);
        let count = c
            .overlay()
            .events()
            .iter()
            .filter(|e| **e == notice(CORE_DOWN.zh))
            .count();
        assert_eq!(count, 2);
    }

    #[tokio::test]
    async fn a_core_that_exits_during_the_stop_is_reported() {
        let c = controller(
            FakeCore::failing(
                "dictation.stop",
                RpcError::new(CORE_EXITED, "the core exited"),
            ),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        ends_with_notice(&c, CORE_DOWN.zh);
        assert_eq!(c.phase(), Phase::Idle);
        assert!(c.paster().delivered().is_empty());
    }

    #[tokio::test]
    async fn a_core_down_notification_keeps_the_notice_once() {
        let c = controller(
            FakeCore::failing(
                "dictation.start",
                RpcError::new(CORE_EXITED, "the core is not running"),
            ),
            FakePaster::pasting("notepad.exe"),
        );
        c.on_core_down();
        run(&c, HotkeyEvent::DictationDown, 0).await;
        ends_with_notice(&c, CORE_DOWN.zh);
        run(&c, HotkeyEvent::DictationUp, 300).await;
        run(&c, HotkeyEvent::DictationDown, 5000).await;
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
    }

    #[test]
    fn a_supervisor_recovery_notification_explains_the_interruption_once() {
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        c.on_notification(
            &Notification {
                method: CORE_RESTARTED.into(),
                params: json!({}),
            },
            0,
        );
        let expected = notice(notices::CORE_RECOVERED.zh);
        assert_eq!(
            c.overlay()
                .events()
                .iter()
                .filter(|event| **event == expected)
                .count(),
            1
        );
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn a_start_timeout_gets_one_recovery_cancel_without_a_session_id() {
        let c = controller(
            FakeCore::failing("dictation.start", RpcError::new(TIMEOUT, "timed out")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(c.core().call_params("dictation.cancel"), json!({}));
        assert_eq!(c.overlay().events(), vec!["show:listening", "hide"]);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn a_start_timeout_after_escape_sends_no_recovery_cancel() {
        let (c, gate) = with_gated_start(FakeCore::failing(
            "dictation.start",
            RpcError::new(TIMEOUT, "timed out"),
        ));
        let down = c
            .on_hotkey(HotkeyEvent::DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        let esc = c
            .on_hotkey(HotkeyEvent::Cancel, 100)
            .expect("the cancel runs in a task");
        settle().await;
        gate.notify_one();
        down.await.unwrap();
        esc.await.unwrap();
        assert_eq!(c.core().count("dictation.cancel"), 0);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn offline_notice_shows_once_per_session() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("原文", Some("error:network"))),
            FakePaster::pasting("notepad.exe"),
        );
        for start in [0, 5000] {
            run(&c, HotkeyEvent::DictationDown, start).await;
            run(&c, HotkeyEvent::DictationUp, start + 900).await;
        }
        assert_eq!(c.paster().delivered(), vec!["原文", "原文"]);
        let offline = c
            .overlay()
            .events()
            .iter()
            .filter(|e| **e == notice(OFFLINE.zh))
            .count();
        assert_eq!(offline, 1);
        assert_eq!(
            c.overlay().events(),
            vec![
                "show:listening",
                "mode:thinking",
                "hide",
                &notice(OFFLINE.zh),
                "show:listening",
                "mode:thinking",
                "hide"
            ]
        );
    }

    #[tokio::test]
    async fn a_cleanup_that_timed_out_says_the_text_went_in_as_said() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("原文", Some("timeout"))),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(
            c.overlay().events().last().unwrap(),
            &notice(notices::NOT_CLEANED.zh)
        );
        assert_eq!(c.paster().delivered(), ["原文"]);
    }

    #[tokio::test]
    async fn a_dictation_with_no_tidying_model_says_to_choose_one_once_a_run() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("原文", Some("no_model"))),
            FakePaster::pasting("notepad.exe"),
        );
        for start in [0, 5000] {
            run(&c, HotkeyEvent::DictationDown, start).await;
            run(&c, HotkeyEvent::DictationUp, start + 900).await;
        }
        let told = c
            .overlay()
            .events()
            .iter()
            .filter(|e| **e == notice(notices::TIDY_MODEL.zh))
            .count();
        assert_eq!(told, 1);
        assert_eq!(c.paster().delivered(), vec!["原文", "原文"]);
    }

    #[tokio::test]
    async fn paste_last_hotkey_cancels_a_fresh_recording() {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                FakeCore::with(
                    "history.latest",
                    json!({"item": {"id": 3, "text": "上一次"}}),
                ),
                FakePaster::pasting("notepad.exe"),
            );
            run(&c, HotkeyEvent::DictationDown, 0).await;
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
            run(&c, HotkeyEvent::PasteLast, 200).await;
            assert_eq!(c.core().count("dictation.cancel"), 1, "{mode:?}");
            assert_eq!(c.paster().delivered(), vec!["上一次"], "{mode:?}");
            assert_eq!(c.phase(), Phase::Idle, "{mode:?}");
            assert_eq!(c.cancel().last(), Some(false), "{mode:?}");
            assert_eq!(
                c.overlay().events(),
                vec!["show:listening", "hide"],
                "{mode:?}: dropped quietly"
            );
            run(&c, HotkeyEvent::DictationUp, 300).await;
            assert_eq!(c.core().count("dictation.stop"), 0, "{mode:?}");
            assert_eq!(c.phase(), Phase::Idle, "{mode:?}");
        }
    }

    #[tokio::test]
    async fn paste_last_leaves_the_next_press_a_start_in_both_modes() {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                FakeCore::with(
                    "history.latest",
                    json!({"item": {"id": 3, "text": "上一次"}}),
                ),
                FakePaster::pasting("notepad.exe"),
            );
            run(&c, HotkeyEvent::DictationDown, 0).await;
            run(&c, HotkeyEvent::PasteLast, 200).await;
            run(&c, HotkeyEvent::DictationUp, 300).await;
            run(&c, HotkeyEvent::DictationDown, 5000).await;
            assert_eq!(c.core().count("dictation.start"), 2, "{mode:?}");
            assert_eq!(c.core().count("dictation.stop"), 0, "{mode:?}");
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
        }
    }

    #[tokio::test]
    async fn paste_last_after_the_dictation_key_was_let_go_in_toggle_mode_still_cancels() {
        let c = toggle_controller(
            FakeCore::with(
                "history.latest",
                json!({"item": {"id": 3, "text": "上一次"}}),
            ),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 90).await;
        run(&c, HotkeyEvent::PasteLast, 400).await;
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(c.phase(), Phase::Idle);
        run(&c, HotkeyEvent::DictationDown, 3000).await;
        assert_eq!(c.core().count("dictation.start"), 2, "a start, not a stop");
    }

    #[tokio::test]
    async fn paste_last_hotkey_pastes_into_the_focused_window() {
        let c = controller(
            FakeCore::with(
                "history.latest",
                json!({"item": {"id": 3, "text": "上一次"}}),
            ),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::PasteLast, 5000).await;
        assert_eq!(c.paster().delivered(), vec!["上一次"]);
        assert!(c.overlay().events().is_empty());
    }

    #[tokio::test]
    async fn paste_last_that_is_only_copied_shows_the_notice() {
        let c = controller(
            FakeCore::with(
                "history.latest",
                json!({"item": {"id": 3, "text": "上一次"}}),
            ),
            FakePaster::copying("powershell.exe", CopyReason::Elevated),
        );
        run(&c, HotkeyEvent::PasteLast, 5000).await;
        assert_eq!(c.overlay().events(), vec![notice(ELEVATED.zh)]);
    }

    #[tokio::test]
    async fn paste_last_during_a_longer_recording_keeps_it() {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                FakeCore::with(
                    "history.latest",
                    json!({"item": {"id": 3, "text": "上一次"}}),
                ),
                FakePaster::pasting("notepad.exe"),
            );
            run(&c, HotkeyEvent::DictationDown, 0).await;
            run(&c, HotkeyEvent::PasteLast, 1500).await;
            assert_eq!(c.core().count("dictation.cancel"), 0, "{mode:?}");
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
        }
    }

    fn tidied(text: &str) -> Value {
        json!({"text": text, "cleaned": true, "fallback_reason": null})
    }

    fn tidy_controller(mode: DictationMode, selection: &str, reply: Value) -> Ctl {
        controller_in(
            mode,
            FakeCore::with("dictation.tidy", reply),
            FakePaster::pasting("notepad.exe").selecting(Selection::Text(selection.to_owned())),
        )
    }

    #[tokio::test]
    async fn the_tidy_key_replaces_the_selection_with_the_tidied_text() {
        for mode in BOTH_MODES {
            let c = tidy_controller(
                mode,
                "我今天去公園玩 ，很開心",
                tidied("我今天去公園玩，很開心。"),
            );
            run(&c, HotkeyEvent::Tidy, 5000).await;
            assert_eq!(c.paster().copies(), 2, "{mode:?}");
            assert_eq!(
                c.core().call_params("dictation.tidy"),
                json!({"text": "我今天去公園玩 ，很開心", "target_app": "notepad.exe"}),
                "{mode:?}: the selection and the window's program"
            );
            assert_eq!(
                c.paster().delivered(),
                vec!["我今天去公園玩，很開心。"],
                "{mode:?}"
            );
            assert_eq!(c.paster().clipboard(), USER_CLIPBOARD, "{mode:?}");
            assert_eq!(
                c.overlay().events(),
                vec!["show:thinking", "hide"],
                "{mode:?}"
            );
            assert_eq!(*c.overlay().completions.lock().unwrap(), 1, "{mode:?}");
            assert_eq!(
                c.overlay().progress(),
                vec![
                    "progress:cleaning:0/0:2.4".to_owned(),
                    "progress:done:0/0:0".to_owned()
                ],
                "{mode:?}: the percentage follows the length of the text"
            );
            assert_eq!(c.phase(), Phase::Idle, "{mode:?}");
            assert_eq!(c.cancel().last(), Some(false), "{mode:?}");
            assert_eq!(c.core().count("dictation.start"), 0, "{mode:?}");
            assert_eq!(c.core().count("dictation.cancel"), 0, "{mode:?}");
            assert_eq!(c.core().count("dictation.tidy"), 1, "{mode:?}");
        }
    }

    #[tokio::test]
    async fn tidy_copies_the_result_when_the_selection_changed_in_the_same_window() {
        let mut paster = FakePaster::pasting("editor").selecting(Selection::Text("A".into()));
        paster.next_selection = Some(Selection::Text("B".into()));
        let c = controller(FakeCore::with("dictation.tidy", tidied("A!")), paster);
        run(&c, HotkeyEvent::Tidy, 5000).await;
        assert!(c.paster().delivered().is_empty());
        assert_eq!(c.paster().clipboard(), "A!");
        assert_eq!(
            c.overlay().events().last(),
            Some(&notice(notices::TIDY_COPIED.zh))
        );
    }

    #[tokio::test]
    async fn the_tidy_wait_grows_with_the_selection() {
        let long = "字".repeat(2500);
        let c = tidy_controller(DictationMode::Hold, &long, tidied("字"));
        run(&c, HotkeyEvent::Tidy, 0).await;
        assert_eq!(c.core().timeout("dictation.tidy"), Some(tidy_timeout(2500)));
        assert!(tidy_timeout(2500) > tidy_timeout(10));
    }

    #[tokio::test]
    async fn right_alt_and_t_drop_the_dictation_that_the_right_alt_started() {
        for mode in BOTH_MODES {
            let c = tidy_controller(mode, "原文", tidied("整理後。"));
            run(&c, HotkeyEvent::DictationDown, 0).await;
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
            run(&c, HotkeyEvent::Tidy, 200).await;
            assert_eq!(c.core().count("dictation.cancel"), 1, "{mode:?}");
            assert_eq!(c.paster().delivered(), vec!["整理後。"], "{mode:?}");
            assert_eq!(c.phase(), Phase::Idle, "{mode:?}");
            assert_eq!(c.cancel().last(), Some(false), "{mode:?}");
            assert_eq!(
                c.overlay().events(),
                vec!["show:listening", "show:thinking", "hide"],
                "{mode:?}: the recording's emblem goes on thinking"
            );
            run(&c, HotkeyEvent::DictationUp, 300).await;
            assert_eq!(c.core().count("dictation.stop"), 0, "{mode:?}");
            assert_eq!(c.phase(), Phase::Idle, "{mode:?}");
            run(&c, HotkeyEvent::DictationDown, 5000).await;
            assert_eq!(c.core().count("dictation.start"), 2, "{mode:?}");
            assert_eq!(c.core().count("dictation.stop"), 0, "{mode:?}");
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
        }
    }

    #[tokio::test]
    async fn right_alt_let_go_before_the_t_in_toggle_mode_still_drops_the_recording() {
        let c = tidy_controller(DictationMode::Toggle, "原文", tidied("整理後。"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 90).await;
        run(&c, HotkeyEvent::Tidy, 400).await;
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(c.phase(), Phase::Idle);
        run(&c, HotkeyEvent::DictationDown, 3000).await;
        assert_eq!(c.core().count("dictation.start"), 2, "a start, not a stop");
    }

    #[tokio::test]
    async fn nothing_selected_pastes_nothing_and_says_so() {
        let c = controller(
            FakeCore::default(),
            FakePaster::pasting("notepad.exe").selecting(Selection::Nothing),
        );
        run(&c, HotkeyEvent::Tidy, 5000).await;
        assert_eq!(c.paster().copies(), 1);
        assert_eq!(c.core().count("dictation.tidy"), 0, "nothing to tidy");
        assert!(c.paster().delivered().is_empty());
        assert_eq!(c.paster().clipboard(), USER_CLIPBOARD);
        assert_eq!(
            c.overlay().events(),
            vec!["show:thinking".to_owned(), notice(NOTHING_SELECTED.zh)]
        );
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        let c = controller(
            FakeCore::default(),
            FakePaster::pasting("notepad.exe").selecting(Selection::Nothing),
        );
        c.language().set("en");
        run(&c, HotkeyEvent::Tidy, 5000).await;
        assert_eq!(
            c.overlay().events().last().unwrap(),
            &notice(NOTHING_SELECTED.en)
        );
    }

    #[tokio::test]
    async fn a_tidy_that_fails_pastes_nothing_and_never_pastes_the_raw_text() {
        let replies: [(&str, Result<Value, RpcError>); 9] = [
            ("the call failed", Err(RpcError::new(-32603, "boom"))),
            (
                "the usage is used up",
                Ok(json!({"cleaned": false, "fallback_reason": "error:usage_limit"})),
            ),
            (
                "no model",
                Ok(json!({"cleaned": false, "fallback_reason": "no_model"})),
            ),
            (
                "auth expired",
                Ok(json!({"cleaned": false, "fallback_reason": "error:auth_expired"})),
            ),
            ("it timed out", Err(RpcError::new(TIMEOUT, "slow"))),
            (
                "no key",
                Ok(json!({"cleaned": false, "fallback_reason": "no_key"})),
            ),
            (
                "a suspicious reply, even one that carries text",
                Ok(json!({"cleaned": false, "text": "原文", "fallback_reason": "suspicious"})),
            ),
            (
                "an empty reply",
                Ok(json!({"cleaned": true, "text": "  ", "fallback_reason": null})),
            ),
            ("no answer at all", Ok(json!({}))),
        ];
        for (what, reply) in replies {
            let core = FakeCore::default();
            core.script("dictation.tidy", reply);
            let c = controller(
                core,
                FakePaster::pasting("notepad.exe").selecting(Selection::Text("原文".to_owned())),
            );
            run(&c, HotkeyEvent::Tidy, 5000).await;
            assert_eq!(c.core().count("dictation.tidy"), 1, "{what}");
            assert!(c.paster().delivered().is_empty(), "{what}");
            assert_eq!(c.paster().clipboard(), USER_CLIPBOARD, "{what}");
            assert_eq!(
                c.overlay().events(),
                vec![
                    "show:thinking".to_owned(),
                    notice(match what {
                        "no key" => notices::TIDY_CONNECTION.zh,
                        "no model" => notices::TIDY_MODEL.zh,
                        "auth expired" => notices::TIDY_CONNECTION.zh,
                        "it timed out" => notices::TIDY_TIMEOUT.zh,
                        "the usage is used up" => notices::TIDY_LIMIT.zh,
                        _ => TIDY_FAILED.zh,
                    })
                ],
                "{what}"
            );
            assert_eq!(*c.overlay().completions.lock().unwrap(), 0, "{what}");
            assert_eq!(c.phase(), Phase::Idle, "{what}");
        }
    }

    #[tokio::test]
    async fn a_paste_without_accessibility_says_so_and_leaves_the_text_copied() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("文字", None)),
            FakePaster::copying("com.apple.textedit", CopyReason::NoPermission),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(c.paster().delivered(), vec!["文字"]);
        assert_eq!(
            c.overlay().events().last().unwrap(),
            &notice(NO_PASTE_PERMISSION.zh)
        );
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn tidy_connection_notice_names_the_selected_source() {
        let c = tidy_controller(
            DictationMode::Hold,
            "A",
            json!({
                "cleaned": false, "fallback_reason": "no_key", "connection": "Office"
            }),
        );
        run(&c, HotkeyEvent::Tidy, 5000).await;
        assert!(c.overlay().events().last().unwrap().contains("Office"));
        assert!(c.paster().delivered().is_empty());
    }

    #[tokio::test]
    async fn a_tidy_without_accessibility_says_so_and_tidies_nothing() {
        let c = controller(
            FakeCore::with("dictation.tidy", tidied("不該被貼上")),
            FakePaster::pasting("com.apple.textedit")
                .selecting(Selection::Refused(CopyReason::NoPermission)),
        );
        run(&c, HotkeyEvent::Tidy, 5000).await;
        assert_eq!(c.core().count("dictation.tidy"), 0);
        assert!(c.paster().delivered().is_empty());
        assert_eq!(
            c.overlay().events().last().unwrap(),
            &notice(NO_TIDY_PERMISSION.zh)
        );
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn a_window_that_cannot_be_copied_from_or_a_copy_that_failed_is_a_failure() {
        for selection in [
            Selection::Failed,
            Selection::Refused(CopyReason::Elevated),
            Selection::Refused(CopyReason::FocusChanged),
        ] {
            let c = controller(
                FakeCore::with("dictation.tidy", tidied("不該被貼上")),
                FakePaster::pasting("notepad.exe").selecting(selection.clone()),
            );
            run(&c, HotkeyEvent::Tidy, 5000).await;
            assert_eq!(c.core().count("dictation.tidy"), 0, "{selection:?}");
            assert!(c.paster().delivered().is_empty(), "{selection:?}");
            assert_eq!(
                c.overlay().events().last().unwrap(),
                &notice(TIDY_FAILED.zh),
                "{selection:?}"
            );
            assert_eq!(c.phase(), Phase::Idle, "{selection:?}");
        }
    }

    #[tokio::test]
    async fn a_selection_that_is_too_long_is_not_sent_to_a_model() {
        let c = controller(
            FakeCore::with("dictation.tidy", tidied("不該被貼上")),
            FakePaster::pasting("notepad.exe")
                .selecting(Selection::Text("字".repeat(TIDY_MAX_CHARS + 1))),
        );
        run(&c, HotkeyEvent::Tidy, 5000).await;
        assert_eq!(c.core().count("dictation.tidy"), 0);
        assert!(c.paster().delivered().is_empty());
        assert_eq!(
            c.overlay().events().last().unwrap(),
            &notice(TIDY_FAILED.zh)
        );
        let c = tidy_controller(
            DictationMode::Hold,
            &"字".repeat(TIDY_MAX_CHARS),
            tidied("字"),
        );
        run(&c, HotkeyEvent::Tidy, 5000).await;
        assert_eq!(c.core().count("dictation.tidy"), 1);
    }

    #[tokio::test]
    async fn when_the_focus_moved_meanwhile_the_text_is_not_pasted_and_the_notice_says_so() {
        let c = controller(
            FakeCore::with("dictation.tidy", tidied("整理後。")),
            FakePaster::copying("notepad.exe", CopyReason::FocusChanged)
                .selecting(Selection::Text("原文".to_owned())),
        );
        run(&c, HotkeyEvent::Tidy, 5000).await;
        assert_eq!(*c.overlay().completions.lock().unwrap(), 0, "not pasted");
        assert_eq!(
            c.overlay().events(),
            vec!["show:thinking".to_owned(), notice(FOCUS_CHANGED.zh)],
            "as for a dictation, the text waits on the clipboard"
        );
        assert_eq!(c.paster().clipboard(), "整理後。");
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn the_tidy_key_is_ignored_while_a_longer_recording_or_a_session_is_busy() {
        for mode in BOTH_MODES {
            let c = tidy_controller(mode, "原文", tidied("整理後。"));
            run(&c, HotkeyEvent::DictationDown, 0).await;
            run(&c, HotkeyEvent::Tidy, 1500).await;
            assert_eq!(c.paster().copies(), 0, "{mode:?}");
            assert_eq!(c.core().count("dictation.cancel"), 0, "{mode:?}");
            assert_eq!(
                c.phase(),
                Phase::Recording,
                "{mode:?}: a real dictation goes on"
            );
            assert_eq!(c.overlay().events(), vec!["show:listening"], "{mode:?}");
        }
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.stop");
        let c = controller(
            core,
            FakePaster::pasting("notepad.exe").selecting(Selection::Text("原文".to_owned())),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let stop = c
            .on_hotkey(HotkeyEvent::DictationUp, 3000)
            .expect("the stop runs in a task");
        tokio::task::yield_now().await;
        assert_eq!(c.phase(), Phase::Processing);
        run(&c, HotkeyEvent::Tidy, 3500).await;
        assert_eq!(c.paster().copies(), 0);
        gate.notify_one();
        stop.await.unwrap();
        assert_eq!(c.paster().delivered(), vec!["好"]);
    }

    #[tokio::test]
    async fn the_tidy_key_does_nothing_while_raphael_asks_a_question() {
        let c = tidy_controller(DictationMode::Hold, "原文", tidied("整理後。"));
        lock(&c.state).agent = Some(AgentStage::Asking);
        assert!(c.on_hotkey(HotkeyEvent::Tidy, 5000).is_none());
        assert_eq!(c.paster().copies(), 0);
        assert!(c.overlay().events().is_empty());
    }

    #[tokio::test]
    async fn the_dictation_key_waits_for_a_tidy_and_stop_ends_it() {
        let (core, gate) =
            FakeCore::with("dictation.tidy", tidied("整理後。")).gated("dictation.tidy");
        let c = controller(
            core,
            FakePaster::pasting("notepad.exe").selecting(Selection::Text("原文".to_owned())),
        );
        let tidy = c
            .on_hotkey(HotkeyEvent::Tidy, 5000)
            .expect("the tidy runs in a task");
        while c.core().count("dictation.tidy") == 0 {
            tokio::task::yield_now().await;
        }
        assert_eq!(c.phase(), Phase::Processing);
        assert_eq!(
            c.cancel().last(),
            Some(false),
            "Esc stays the app's while it works"
        );
        run(&c, HotkeyEvent::DictationDown, 5200).await;
        assert_eq!(c.core().count("dictation.start"), 0);
        run(&c, HotkeyEvent::Cancel, 5400).await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        gate.notify_one();
        tidy.await.unwrap();
        assert!(
            c.paster().delivered().is_empty(),
            "a cancelled tidy pastes nothing"
        );
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        run(&c, HotkeyEvent::DictationDown, 9000).await;
        assert_eq!(c.core().count("dictation.start"), 1);
    }

    #[tokio::test]
    async fn a_tidy_never_feeds_the_learning_of_corrections() {
        #[derive(Default)]
        struct Hook(Mutex<Vec<String>>);
        impl crate::learn::AfterPaste for Hook {
            fn pasted(&self, _: &str, _: &Target) {
                self.0.lock().unwrap().push("pasted".to_owned());
            }
            fn pasted_with_receipt(&self, _: &str, _: &Target, _: crate::paste::PasteReceipt) {
                self.0.lock().unwrap().push("pasted".to_owned());
            }
            fn dictation_started(&self) {
                self.0.lock().unwrap().push("started".to_owned());
            }
            fn stop_watching(&self) {
                self.0.lock().unwrap().push("stopped".to_owned());
            }
        }
        let hook = Arc::new(Hook::default());
        let c = tidy_controller(DictationMode::Hold, "原文", tidied("整理後。"))
            .with_after_paste(hook.clone());
        run(&c, HotkeyEvent::Tidy, 5000).await;
        assert_eq!(c.paster().delivered(), vec!["整理後。"]);
        assert_eq!(
            *hook.0.lock().unwrap(),
            ["stopped"],
            "the watch of an earlier dictation ends; the tidied text is not watched"
        );
    }

    #[tokio::test]
    async fn core_restart_resets_to_idle() {
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        assert_eq!(c.phase(), Phase::Recording);
        c.on_core_restarted();
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        run(&c, HotkeyEvent::DictationDown, 5000).await;
        assert_eq!(c.core().count("dictation.start"), 2);
        assert_eq!(c.phase(), Phase::Recording);
    }

    #[tokio::test]
    async fn core_restart_while_idle_leaves_a_notice_alone() {
        let c = controller(
            FakeCore::failing("dictation.start", RpcError::new(1004, "no microphone")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        c.on_core_restarted();
        assert_eq!(c.overlay().events().last().unwrap(), &notice(NO_MIC.zh));
    }

    #[tokio::test]
    async fn level_reaches_the_overlay_only_while_recording() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        c.on_level(0.5);
        run(&c, HotkeyEvent::DictationDown, 0).await;
        c.on_level(0.25);
        let up = c
            .on_hotkey(HotkeyEvent::DictationUp, 900)
            .expect("the stop runs in a task");
        c.on_level(0.75);
        gate.notify_one();
        up.await.unwrap();
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "level:0.25", "mode:thinking", "hide"]
        );
    }

    fn with_gated_start(core: FakeCore) -> (Ctl, Arc<Notify>) {
        with_gated_start_in(DictationMode::Hold, core)
    }

    fn with_gated_start_in(mode: DictationMode, core: FakeCore) -> (Ctl, Arc<Notify>) {
        let (core, gate) = core.gated("dictation.start");
        (
            controller_in(mode, core, FakePaster::pasting("notepad.exe")),
            gate,
        )
    }

    #[tokio::test]
    async fn release_before_the_start_reply_sends_the_stop_after_it() {
        let (c, gate) = with_gated_start(FakeCore::with("dictation.stop", stop_result("好", None)));
        let down = c
            .on_hotkey(HotkeyEvent::DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        let up = c
            .on_hotkey(HotkeyEvent::DictationUp, 400)
            .expect("the stop runs in a task");
        settle().await;
        assert_eq!(c.phase(), Phase::Processing);
        assert_eq!(
            c.core().count("dictation.stop"),
            0,
            "the core must not see the stop before the start's reply"
        );

        gate.notify_one();
        down.await.unwrap();
        up.await.unwrap();
        assert_eq!(
            c.core().order(),
            vec!["dictation.start", "dictation.start:reply", "dictation.stop"]
        );
        assert_eq!(c.paster().delivered(), vec!["好"]);
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "mode:thinking", "hide"]
        );
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[tokio::test]
    async fn escape_before_the_start_reply_sends_the_cancel_after_it() {
        let (c, gate) = with_gated_start(FakeCore::default());
        let down = c
            .on_hotkey(HotkeyEvent::DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        let esc = c
            .on_hotkey(HotkeyEvent::Cancel, 150)
            .expect("the cancel runs in a task");
        settle().await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.overlay().events(), vec!["show:listening", "hide"]);
        assert_eq!(
            c.core().count("dictation.cancel"),
            0,
            "the core must not see the cancel before the start's reply"
        );

        gate.notify_one();
        down.await.unwrap();
        esc.await.unwrap();
        assert_eq!(
            c.core().order(),
            vec![
                "dictation.start",
                "dictation.start:reply",
                "dictation.cancel"
            ]
        );
        assert_eq!(
            c.core().call_params("dictation.cancel")["session_id"],
            c.core().call_params("dictation.start")["session_id"]
        );
        assert_eq!(c.overlay().events(), vec!["show:listening", "hide"]);
    }

    #[tokio::test]
    async fn escape_after_release_before_the_start_reply_sends_only_the_cancel() {
        let (c, gate) = with_gated_start(FakeCore::with(
            "dictation.stop",
            stop_result("太晚了", None),
        ));
        let down = c
            .on_hotkey(HotkeyEvent::DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        let up = c
            .on_hotkey(HotkeyEvent::DictationUp, 400)
            .expect("the stop runs in a task");
        let esc = c
            .on_hotkey(HotkeyEvent::Cancel, 450)
            .expect("the cancel runs in a task");
        settle().await;
        assert_eq!(c.core().count("dictation.stop"), 0);
        assert_eq!(c.core().count("dictation.cancel"), 0);

        gate.notify_one();
        down.await.unwrap();
        up.await.unwrap();
        esc.await.unwrap();
        assert_eq!(
            c.core().order(),
            vec![
                "dictation.start",
                "dictation.start:reply",
                "dictation.cancel"
            ]
        );
        assert!(c.paster().delivered().is_empty());
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "mode:thinking", "hide"]
        );
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn a_failed_start_means_no_stop_is_sent() {
        let (c, gate) = with_gated_start(FakeCore::failing(
            "dictation.start",
            RpcError::new(-32603, "internal error"),
        ));
        let down = c
            .on_hotkey(HotkeyEvent::DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        let up = c
            .on_hotkey(HotkeyEvent::DictationUp, 400)
            .expect("the stop runs in a task");
        settle().await;
        gate.notify_one();
        down.await.unwrap();
        up.await.unwrap();
        assert_eq!(c.core().count("dictation.stop"), 0);
        assert_eq!(c.core().count("dictation.cancel"), 0);
        assert!(c.paster().delivered().is_empty());
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "mode:thinking", "hide"]
        );
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[tokio::test]
    async fn a_failed_start_means_no_cancel_is_sent() {
        let (c, gate) = with_gated_start(FakeCore::failing(
            "dictation.start",
            RpcError::new(1004, "no microphone"),
        ));
        let down = c
            .on_hotkey(HotkeyEvent::DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        let esc = c
            .on_hotkey(HotkeyEvent::Cancel, 100)
            .expect("the cancel runs in a task");
        settle().await;
        gate.notify_one();
        down.await.unwrap();
        esc.await.unwrap();
        assert_eq!(c.core().count("dictation.cancel"), 0);
        assert_eq!(c.overlay().events(), vec!["show:listening", "hide"]);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn paste_last_cancel_waits_for_the_start_reply() {
        let (c, gate) = with_gated_start(FakeCore::with(
            "history.latest",
            json!({"item": {"id": 3, "text": "上一次"}}),
        ));
        let down = c
            .on_hotkey(HotkeyEvent::DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        let paste = c
            .on_hotkey(HotkeyEvent::PasteLast, 200)
            .expect("the paste runs in a task");
        settle().await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.overlay().events(), vec!["show:listening", "hide"]);
        assert_eq!(
            c.core().count("dictation.cancel"),
            0,
            "the core must not see the cancel before the start's reply"
        );

        gate.notify_one();
        down.await.unwrap();
        paste.await.unwrap();
        let order = c.core().order();
        assert!(
            position(&order, "dictation.start:reply") < position(&order, "dictation.cancel"),
            "{order:?}"
        );
        assert_eq!(c.paster().delivered(), vec!["上一次"]);
    }

    #[tokio::test]
    async fn a_busy_core_gets_one_recovery_cancel_without_a_session_id() {
        let c = controller(
            FakeCore::failing("dictation.start", RpcError::new(1003, "busy")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        assert_eq!(c.overlay().events(), vec!["show:listening", "hide"]);
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(c.core().call_params("dictation.cancel"), json!({}));
        assert_eq!(c.core().count("dictation.start"), 1);
        run(&c, HotkeyEvent::DictationUp, 900).await;
        run(&c, HotkeyEvent::DictationDown, 5000).await;
        assert_eq!(c.core().count("dictation.start"), 2);
        assert_eq!(c.core().count("dictation.cancel"), 2);
    }

    #[tokio::test]
    async fn a_busy_reply_after_escape_sends_no_recovery_cancel() {
        let (c, gate) = with_gated_start(FakeCore::failing(
            "dictation.start",
            RpcError::new(1003, "busy"),
        ));
        let down = c
            .on_hotkey(HotkeyEvent::DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        let esc = c
            .on_hotkey(HotkeyEvent::Cancel, 100)
            .expect("the cancel runs in a task");
        settle().await;
        gate.notify_one();
        down.await.unwrap();
        esc.await.unwrap();
        assert_eq!(c.core().count("dictation.cancel"), 0);
        assert_eq!(c.overlay().events(), vec!["show:listening", "hide"]);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn global_escape_ends_at_recording_release_for_dictation_and_questions() {
        for key in [HotkeyEvent::DictationDown, HotkeyEvent::AgentDown] {
            let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
            run(&c, key, 0).await;
            assert_eq!(c.cancel().last(), Some(true), "recording: {key:?}");
            let release = if key == HotkeyEvent::DictationDown {
                HotkeyEvent::DictationUp
            } else {
                HotkeyEvent::AgentUp
            };
            let task = c.on_hotkey(release, 1000);
            assert_eq!(
                c.cancel().last(),
                Some(false),
                "processing must never capture global Escape: {key:?}"
            );
            if let Some(task) = task {
                task.await.unwrap();
            }
        }
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        let task = c.ask_typed("Hello").unwrap();
        assert_ne!(
            c.cancel().last(),
            Some(true),
            "typed replies must never capture global Escape"
        );
        task.await.unwrap();
    }

    #[tokio::test]
    async fn the_cancel_switch_is_set_under_the_state_lock() {
        let c = controller(
            FakeCore::with(
                "history.latest",
                json!({"item": {"id": 3, "text": "上一次"}}),
            ),
            FakePaster::pasting("notepad.exe"),
        );
        *c.cancel().probe.lock().unwrap() = Some(c.state.clone());
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        run(&c, HotkeyEvent::DictationDown, 5000).await;
        run(&c, HotkeyEvent::Cancel, 5100).await;
        run(&c, HotkeyEvent::DictationDown, 9000).await;
        c.on_core_restarted();
        run(&c, HotkeyEvent::DictationDown, 12000).await;
        run(&c, HotkeyEvent::PasteLast, 12200).await;

        let sets = c.cancel().sets();
        assert_eq!(
            sets.iter().map(|(on, _)| *on).collect::<Vec<_>>(),
            vec![true, false, false, true, false, true, false, true, false]
        );
        assert!(
            sets.iter().all(|(_, held)| *held),
            "(value, lock held) per call: {sets:?}"
        );
    }

    #[test]
    fn escape_while_the_paste_is_queued_stops_the_paste() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .max_blocking_threads(1)
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let c = controller(
                FakeCore::with("dictation.stop", stop_result("太晚了", None)),
                FakePaster::pasting("notepad.exe"),
            );
            run(&c, HotkeyEvent::DictationDown, 0).await;
            let (release, held) = std::sync::mpsc::channel::<()>();
            let busy = tokio::task::spawn_blocking(move || {
                let _ = held.recv();
            });
            let up = c
                .on_hotkey(HotkeyEvent::DictationUp, 900)
                .expect("the stop runs in a task");
            settle().await;
            assert_eq!(c.phase(), Phase::Processing);
            assert!(
                c.paster().delivered().is_empty(),
                "the paste is still queued"
            );

            run(&c, HotkeyEvent::Cancel, 1000).await;
            release.send(()).unwrap();
            busy.await.unwrap();
            up.await.unwrap();
            assert!(
                c.paster().delivered().is_empty(),
                "Esc came before the paste began"
            );
            assert_eq!(
                c.overlay().events(),
                vec!["show:listening", "mode:thinking", "hide"]
            );
            assert_eq!(c.phase(), Phase::Idle);
        });
    }

    #[tokio::test]
    async fn core_restart_while_processing_drops_the_late_result() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("太晚了", None)).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let up = c
            .on_hotkey(HotkeyEvent::DictationUp, 900)
            .expect("the stop runs in a task");
        settle().await;
        assert_eq!(c.phase(), Phase::Processing);

        c.on_core_restarted();
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        let events_after_restart = c.overlay().events();
        assert_eq!(
            events_after_restart,
            vec!["show:listening", "mode:thinking", "hide"]
        );

        gate.notify_one();
        up.await.unwrap();
        assert!(c.paster().delivered().is_empty());
        assert_eq!(c.overlay().events(), events_after_restart);
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.core().count("dictation.cancel"), 0);
    }

    #[tokio::test]
    async fn paste_last_just_under_a_second_after_the_start_cancels_the_recording() {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                FakeCore::with(
                    "history.latest",
                    json!({"item": {"id": 3, "text": "上一次"}}),
                ),
                FakePaster::pasting("notepad.exe"),
            );
            run(&c, HotkeyEvent::DictationDown, 0).await;
            run(&c, HotkeyEvent::PasteLast, 999).await;
            assert_eq!(c.core().count("dictation.cancel"), 1, "{mode:?}");
            assert_eq!(c.phase(), Phase::Idle, "{mode:?}");
            assert_eq!(c.paster().delivered(), vec!["上一次"], "{mode:?}");
        }
    }

    #[tokio::test]
    async fn paste_last_a_full_second_after_the_start_keeps_the_recording() {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                FakeCore::with(
                    "history.latest",
                    json!({"item": {"id": 3, "text": "上一次"}}),
                ),
                FakePaster::pasting("notepad.exe"),
            );
            run(&c, HotkeyEvent::DictationDown, 0).await;
            run(&c, HotkeyEvent::PasteLast, 1000).await;
            assert_eq!(c.core().count("dictation.cancel"), 0, "{mode:?}");
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
            assert_eq!(c.paster().delivered(), vec!["上一次"], "{mode:?}");
        }
    }

    #[test]
    fn only_confirmed_successful_delivery_reaches_one_hundred_percent() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("hello", None)),
            FakePaster::pasting("notepad.exe"),
        );
        let confirmed = PasteDelivery {
            outcome: PasteOutcome::Pasted,
            receipt: Some(crate::paste::PasteReceipt::new()),
        };
        let failed = PasteDelivery {
            outcome: PasteOutcome::Pasted,
            receipt: None,
        };
        let copied = PasteDelivery {
            outcome: PasteOutcome::CopiedOnly(CopyReason::Elevated),
            receipt: None,
        };
        c.report(Some(&confirmed), None, true);
        assert_eq!(*c.overlay().completions.lock().unwrap(), 1);
        c.report(Some(&failed), None, true);
        c.report(Some(&copied), None, true);
        c.report(None, None, true);
        assert_eq!(*c.overlay().completions.lock().unwrap(), 1);
        c.report(Some(&confirmed), Some(NO_SOUND), true);
        assert_eq!(*c.overlay().completions.lock().unwrap(), 2);
    }

    fn session_of(c: &Ctl) -> String {
        c.core().call_params("dictation.start")["session_id"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    fn progress_params(session: &str, stage: &str, done: u64, total: u64) -> Value {
        json!({
            "session_id": session, "stage": stage, "done": done, "total": total,
            "audio_seconds": 4.5,
        })
    }

    #[tokio::test]
    async fn progress_for_the_current_session_reaches_the_overlay_while_processing() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let id = session_of(&c);
        let stop = c
            .on_hotkey(HotkeyEvent::DictationUp, 900)
            .expect("the stop runs in a task");
        settle().await;
        c.on_progress(&progress_params(&id, "transcribing", 1, 3));
        c.on_progress(&progress_params(&id, "cleaning", 3, 3));
        assert_eq!(
            c.overlay().progress(),
            vec!["progress:transcribing:1/3:4.5", "progress:cleaning:3/3:4.5",]
        );
        gate.notify_one();
        stop.await.unwrap();
        assert_eq!(
            c.overlay().timeline(),
            vec![
                "show:listening",
                "mode:thinking",
                "progress:transcribing:1/3:4.5",
                "progress:cleaning:3/3:4.5",
                "progress:done:0/0:0",
                "hide",
            ]
        );
    }

    #[tokio::test]
    async fn progress_for_another_session_is_ignored() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let stop = c.on_hotkey(HotkeyEvent::DictationUp, 900).unwrap();
        settle().await;
        c.on_progress(&progress_params("an-old-session", "transcribing", 1, 3));
        c.on_progress(&json!({"stage": "cleaning", "done": 1, "total": 1}));
        assert!(c.overlay().progress().is_empty());
        gate.notify_one();
        stop.await.unwrap();
    }

    #[tokio::test]
    async fn progress_while_recording_or_idle_is_ignored() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        c.on_progress(&progress_params("nobody", "transcribing", 0, 1));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let id = session_of(&c);
        c.on_progress(&progress_params(&id, "transcribing", 0, 1));
        assert!(c.overlay().progress().is_empty());
        run(&c, HotkeyEvent::DictationUp, 900).await;
        c.on_progress(&progress_params(&id, "cleaning", 1, 1));
        assert_eq!(c.overlay().progress(), vec!["progress:done:0/0:0"]);
    }

    #[tokio::test]
    async fn malformed_progress_is_ignored() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let id = session_of(&c);
        let stop = c.on_hotkey(HotkeyEvent::DictationUp, 900).unwrap();
        settle().await;
        for params in [
            json!({"session_id": id, "stage": "dreaming", "done": 1, "total": 2}),
            json!({"session_id": id, "stage": "transcribing", "done": -1, "total": 2}),
            json!({"session_id": id, "stage": "transcribing", "done": "1", "total": 2}),
            json!({"session_id": id, "stage": "transcribing"}),
            json!("nonsense"),
        ] {
            c.on_progress(&params);
        }
        assert!(c.overlay().progress().is_empty());
        c.on_progress(&json!({
            "session_id": id, "stage": "transcribing", "done": 1, "total": u64::MAX,
            "audio_seconds": "long",
        }));
        assert_eq!(
            c.overlay().progress(),
            vec![format!("progress:transcribing:1/{}:0", u32::MAX)]
        );
        gate.notify_one();
        stop.await.unwrap();
    }

    #[tokio::test]
    async fn a_silent_reply_reports_no_sound_without_claiming_completion() {
        let c = controller(
            FakeCore::with("dictation.stop", empty_result(true)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        let timeline = c.overlay().timeline();
        assert_eq!(timeline.last(), Some(&notice(NO_SOUND.zh)));
        assert!(c.overlay().progress().is_empty());
        assert_eq!(*c.overlay().completions.lock().unwrap(), 0);
    }

    #[tokio::test]
    async fn the_reply_fills_the_ring_before_the_paste_notice() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::copying("notepad.exe", CopyReason::Elevated),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        let timeline = c.overlay().timeline();
        assert_eq!(
            timeline[timeline.len() - 2..],
            ["progress:done:0/0:0".to_owned(), notice(ELEVATED.zh)]
        );
    }

    #[tokio::test]
    async fn a_failed_stop_does_not_fill_the_ring() {
        let c = controller(
            FakeCore::failing("dictation.stop", RpcError::new(NO_MICROPHONE, "gone")),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert!(c.overlay().progress().is_empty());
    }

    #[tokio::test]
    async fn a_cancelled_dictation_does_not_fill_the_ring() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let stop = c.on_hotkey(HotkeyEvent::DictationUp, 900).unwrap();
        settle().await;
        run(&c, HotkeyEvent::Cancel, 1000).await;
        gate.notify_one();
        stop.await.unwrap();
        assert!(c.overlay().progress().is_empty());
    }

    #[derive(Default)]
    struct FakeHook(Mutex<Vec<String>>);

    impl crate::learn::AfterPaste for FakeHook {
        fn pasted(&self, text: &str, target: &Target) {
            self.0
                .lock()
                .unwrap()
                .push(format!("pasted:{text}:{}", target.process_name));
        }
        fn dictation_started(&self) {
            self.0.lock().unwrap().push("started".to_owned());
        }
        fn stop_watching(&self) {
            self.0.lock().unwrap().push("stopped".to_owned());
        }
    }

    #[tokio::test]
    async fn the_hook_hears_of_each_start_and_each_paste() {
        let hook = Arc::new(FakeHook::default());
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        )
        .with_after_paste(hook.clone());
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(
            *hook.0.lock().unwrap(),
            ["started", "pasted:好:notepad.exe"]
        );
    }

    #[tokio::test]
    async fn text_left_on_the_clipboard_is_not_watched() {
        let hook = Arc::new(FakeHook::default());
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::copying("notepad.exe", CopyReason::FocusChanged),
        )
        .with_after_paste(hook.clone());
        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        assert_eq!(*hook.0.lock().unwrap(), ["started"]);
    }

    #[tokio::test]
    async fn paste_last_watches_only_a_successful_paste_without_starting_a_dictation() {
        for copied in [false, true] {
            let hook = Arc::new(FakeHook::default());
            let paster = if copied {
                FakePaster::copying("notepad.exe", CopyReason::FocusChanged)
            } else {
                FakePaster::pasting("notepad.exe")
            };
            let c = controller(
                FakeCore::with("history.latest", json!({"item": {"text": "hello"}})),
                paster,
            )
            .with_after_paste(hook.clone());
            run(&c, HotkeyEvent::PasteLast, 0).await;
            let expected = if copied {
                vec!["stopped"]
            } else {
                vec!["stopped", "pasted:hello:notepad.exe"]
            };
            assert_eq!(*hook.0.lock().unwrap(), expected);
        }
    }

    #[tokio::test]
    async fn a_cancelled_paste_completion_cannot_restart_learning_during_a_new_recording() {
        let hook = Arc::new(FakeHook::default());
        let (paster, entered, release) = FakePaster::pasting("notepad.exe").gated();
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("old dictation", None)),
            paster,
        )
        .with_after_paste(hook.clone());
        run(&c, HotkeyEvent::DictationDown, 0).await;
        let finishing = c.on_hotkey(HotkeyEvent::DictationUp, 900).unwrap();
        entered.notified().await;
        run(&c, HotkeyEvent::Cancel, 1000).await;
        run(&c, HotkeyEvent::DictationDown, 2000).await;
        assert_eq!(c.phase(), Phase::Recording);
        release.send(()).unwrap();
        finishing.await.unwrap();
        assert_eq!(c.paster().delivered(), ["old dictation"]);
        assert_eq!(*hook.0.lock().unwrap(), ["started", "started"]);
        assert_eq!(c.phase(), Phase::Recording);
    }

    #[tokio::test]
    async fn a_paste_last_completion_cannot_restart_learning_during_a_new_recording() {
        let hook = Arc::new(FakeHook::default());
        let (paster, entered, release) = FakePaster::pasting("notepad.exe").gated();
        let c = controller(
            FakeCore::with(
                "history.latest",
                json!({"item": {"text": "last dictation"}}),
            ),
            paster,
        )
        .with_after_paste(hook.clone());
        let finishing = c.on_hotkey(HotkeyEvent::PasteLast, 0).unwrap();
        entered.notified().await;
        run(&c, HotkeyEvent::DictationDown, 2000).await;
        assert_eq!(c.phase(), Phase::Recording);
        release.send(()).unwrap();
        finishing.await.unwrap();
        assert_eq!(c.paster().delivered(), ["last dictation"]);
        assert_eq!(*hook.0.lock().unwrap(), ["stopped", "started"]);
        assert_eq!(c.phase(), Phase::Recording);
    }

    #[tokio::test]
    async fn overlapping_identical_pastes_keep_their_own_receipts() {
        #[derive(Default)]
        struct ReceiptHook(Mutex<Vec<(u64, std::time::Instant)>>);
        impl AfterPaste for ReceiptHook {
            fn pasted(&self, _: &str, _: &Target) {
                panic!("the controller must retain the delivery receipt");
            }
            fn pasted_with_receipt(
                &self,
                _: &str,
                _: &Target,
                receipt: crate::paste::PasteReceipt,
            ) {
                self.0
                    .lock()
                    .unwrap()
                    .push((receipt.sequence, receipt.started));
            }
            fn dictation_started(&self) {}
        }
        let hook = Arc::new(ReceiptHook::default());
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"))
            .with_after_paste(hook.clone());
        let target = c.paster.foreground();
        let first = c
            .deliver("same dictated text".to_owned(), target.clone(), None)
            .await
            .unwrap();
        let first_receipt = first.receipt.as_ref().unwrap();
        let first_stamp = (first_receipt.sequence, first_receipt.started);
        let second = c
            .deliver("same dictated text".to_owned(), target.clone(), None)
            .await
            .unwrap();
        let second_receipt = second.receipt.as_ref().unwrap();
        let second_stamp = (second_receipt.sequence, second_receipt.started);
        assert!(first_stamp.0 < second_stamp.0);
        c.learn_after_paste("same dictated text", target.as_ref(), Some(second));
        c.learn_after_paste("same dictated text", target.as_ref(), Some(first));
        assert_eq!(*hook.0.lock().unwrap(), [second_stamp, first_stamp]);
    }

    #[test]
    fn a_failed_send_without_a_receipt_never_starts_learning() {
        let hook = Arc::new(FakeHook::default());
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"))
            .with_after_paste(hook.clone());
        c.learn_after_paste(
            "same dictated text",
            c.paster.foreground().as_ref(),
            Some(PasteDelivery {
                outcome: PasteOutcome::Pasted,
                receipt: None,
            }),
        );
        assert!(hook.0.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_correction_after_the_paste_is_learned_once_and_reported() {
        use crate::learn::Learner;
        use crate::learn::fake::{FakeProbe, text};

        let pasted = "我昨天買了一支新的首機，拍照很漂亮，電池也很耐用，整體來說我很滿意";
        let core = FakeCore::with("dictation.stop", stop_result(pasted, None));
        core.script("dictionary.learn", Ok(json!({"learned": ["手提電話"]})));
        let core = Arc::new(core);
        let overlay = Arc::new(FakeOverlay::default());
        let fixed = pasted.replacen("首機", "手提電話", 1);
        let probe = Arc::new(FakeProbe::reading(vec![
            text(pasted),
            text(&fixed),
            text(&fixed),
            text(""),
            text("never read"),
        ]));
        let learner = Learner::quick(core.clone(), overlay.clone(), probe.clone());
        let cell = ModeCell::default();
        cell.set(DictationMode::Hold);
        let c = DictationController::new(
            core,
            overlay,
            Arc::new(FakePaster::pasting("LINE.exe")),
            Arc::new(FakeCancel::default()),
            cell,
        )
        .with_after_paste(Arc::new(learner));

        run(&c, HotkeyEvent::DictationDown, 0).await;
        run(&c, HotkeyEvent::DictationUp, 900).await;
        let learned = notice("《了。「手提電話」已加入詞典。》");
        for _ in 0..400 {
            if c.overlay().events().contains(&learned) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert_eq!(
            c.overlay().events(),
            vec![
                "show:listening".to_owned(),
                "mode:thinking".to_owned(),
                "hide".to_owned(),
                learned
            ]
        );
        assert_eq!(c.core().count("dictionary.learn"), 1);
        assert_eq!(
            c.core().call_params("dictionary.learn"),
            json!({"undoable": true, "hold_undo": true, "revision": {"pasted": pasted, "sent": fixed}})
        );
        assert_eq!(
            probe.reads(),
            4,
            "the field is not read after it was cleared"
        );
        assert_eq!(probe.asked.lock().unwrap()[0].process_name, "LINE.exe");
    }

    use HotkeyEvent::{AgentDown, AgentUp, Cancel, DictationDown, DictationUp};

    impl FakeCore {
        fn all_params(&self, method: &str) -> Vec<Value> {
            self.calls
                .lock()
                .unwrap()
                .iter()
                .filter(|(m, _)| m == method)
                .map(|(_, params)| params.clone())
                .collect()
        }
    }

    fn transcript(text: &str) -> Value {
        json!({"purpose": "agent", "text": text, "stt": text, "audio_seconds": 2.5})
    }

    fn answer(prefix: &str, text: &str) -> Value {
        json!({"status": "done", "turn_id": 1, "prefix": prefix, "text": text})
    }

    fn question(id: &str, timeout_ms: u64) -> Value {
        question_of_tier(id, "T2", timeout_ms)
    }

    fn question_of_tier(id: &str, tier: &str, timeout_ms: u64) -> Value {
        json!({
            "status": "confirm",
            "turn_id": 2,
            "confirm": {
                "id": id, "tier": tier, "prefix": "問", "text": "要複製到剪貼簿嗎？",
                "yes": "是", "no": "否", "timeout_ms": timeout_ms,
            },
        })
    }

    fn asked(id: &str, timeout_ms: u64) -> String {
        format!("ask:{id}|T2|問|要複製到剪貼簿嗎？|是|否|{timeout_ms}")
    }

    fn agent_core(reply: Value) -> FakeCore {
        let core = FakeCore::with("dictation.stop", transcript("幫我複製這句話"));
        core.script("agent.ask", Ok(reply));
        core
    }

    fn agent(reply: Value) -> Ctl {
        controller(agent_core(reply), FakePaster::pasting("chrome.exe"))
    }

    fn opt_in(c: &Ctl) {
        c.core()
            .script("members.notification_enabled", Ok(json!({"notify": true})));
    }

    async fn ask_aloud(c: &Ctl) {
        run(c, AgentDown, 0).await;
        run(c, AgentUp, 900).await;
    }

    async fn start_turn(c: &Ctl) -> JoinHandle<()> {
        run(c, AgentDown, 0).await;
        c.on_hotkey(AgentUp, 900).expect("the turn runs in a task")
    }

    async fn until_stage(c: &Ctl, stage: AgentStage) {
        for _ in 0..200 {
            if c.agent_stage() == Some(stage) {
                return;
            }
            tokio::task::yield_now().await;
        }
        panic!(
            "the question never reached {stage:?}: {:?}",
            c.agent_stage()
        );
    }

    fn voice_stage(c: &Ctl) -> Option<AgentStage> {
        lock(&c.state).agent
    }

    async fn question_on_screen(timeout_ms: u64) -> (Ctl, JoinHandle<()>) {
        let core = agent_core(question("c-1", timeout_ms));
        core.script("agent.confirm", Ok(answer("了", "已複製到剪貼簿。")));
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        (c, turn)
    }

    async fn gated_question_on_screen(timeout_ms: u64) -> (Ctl, JoinHandle<()>, Arc<Notify>) {
        let core = agent_core(question("c-1", timeout_ms));
        core.script("agent.confirm", Ok(answer("了", "已複製到剪貼簿。")));
        let (core, gate) = core.gated("agent.confirm");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        (c, turn, gate)
    }

    #[tokio::test]
    async fn a_report_of_the_background_is_said_when_nothing_is_going_on() {
        let c = controller(FakeCore::default(), FakePaster::pasting("chrome.exe"));
        let stays = c.try_say("告", "三項待辦。");
        assert_eq!(
            stays,
            Some(Duration::from_millis(agent::say_hold_ms("三項待辦。")))
        );
        assert_eq!(c.overlay().events(), vec!["say:告|三項待辦。"]);
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.agent_stage(), None);
        assert_eq!(c.cancel().last(), None);
    }

    #[tokio::test]
    async fn a_report_of_the_background_is_not_said_over_a_dictation() {
        let c = controller(FakeCore::default(), FakePaster::pasting("chrome.exe"));
        run(&c, DictationDown, 0).await;
        assert_eq!(c.phase(), Phase::Recording);
        let before = c.overlay().events();
        assert_eq!(c.try_say("告", "完成。"), None);
        assert_eq!(c.overlay().events(), before, "the overlay was not touched");
    }

    #[tokio::test]
    async fn a_report_of_the_background_is_not_said_while_the_person_is_asking() {
        let c = agent(answer("答", "好"));
        run(&c, AgentDown, 0).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
        assert_eq!(c.try_say("告", "完成。"), None);
        assert!(
            !c.overlay()
                .events()
                .iter()
                .any(|event| event.starts_with("say:告"))
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_report_of_the_background_is_not_said_over_a_question_waiting_for_its_answer() {
        let (c, turn) = question_on_screen(30_000).await;
        assert_eq!(c.try_say("告", "完成。"), None);
        assert!(
            !c.overlay()
                .events()
                .iter()
                .any(|event| event.starts_with("say:告"))
        );
        c.on_confirm("c-1", true);
        turn.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_report_of_the_background_waits_for_an_answer_on_screen_to_be_over() {
        let c = agent(answer("答", "台北現在二十四度。"));
        ask_aloud(&c).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
        assert_eq!(c.try_say("告", "完成。"), None, "an answer is on screen");
        let hold = Duration::from_millis(agent::say_hold_ms("台北現在二十四度。"));
        tokio::time::advance(hold).await;
        settle().await;
        assert_eq!(c.phase(), Phase::Idle);
        assert!(c.try_say("告", "完成。").is_some());
        assert_eq!(c.overlay().events().last().unwrap(), "say:告|完成。");
    }

    #[tokio::test(start_paused = true)]
    async fn a_dictation_that_starts_while_a_report_is_on_screen_takes_the_stage() {
        let c = controller(FakeCore::default(), FakePaster::pasting("chrome.exe"));
        assert!(c.try_say("告", "完成。").is_some());
        run(&c, DictationDown, 100).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(
            c.overlay().events(),
            vec!["say:告|完成。".to_owned(), "show:listening".to_owned()],
            "the recording replaced the report"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn esc_hides_an_answer_on_screen() {
        let c = agent(answer("Answer", "Hello."));
        ask_aloud(&c).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
        let calls = c.core().order();
        run(&c, Cancel, 1000).await;
        assert_eq!(c.core().order(), calls, "the core has nothing to cancel");
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_question_starts_recording_and_the_old_answers_hold_cannot_hide_it() {
        let c = agent(answer("Answer", "Hello."));
        ask_aloud(&c).await;
        run(&c, AgentDown, 1000).await;
        assert_eq!(c.core().count("dictation.start"), 2);
        assert_eq!(c.phase(), Phase::Recording);
        let events = c.overlay().events();
        tokio::time::advance(Duration::from_secs(100)).await;
        settle().await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.overlay().events(), events);
    }

    #[tokio::test(start_paused = true)]
    async fn a_confirmed_answer_is_shown_for_its_reading_time_and_then_over() {
        let core = agent_core(question("c-1", 30_000));
        core.script("agent.confirm", Ok(answer("Answer", "Hello.")));
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let task = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        c.on_confirm("c-1", true);
        task.await.unwrap();
        assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
        tokio::time::advance(Duration::from_millis(agent::say_hold_ms("Hello."))).await;
        settle().await;
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test(start_paused = true)]
    async fn a_core_restart_leaves_an_answer_on_screen() {
        let c = agent(answer("Answer", "Hello."));
        ask_aloud(&c).await;
        c.on_core_restarted();
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.overlay().events().last().unwrap(), "say:Answer|Hello.");
    }

    #[tokio::test(start_paused = true)]
    async fn a_question_in_hold_mode_is_asked_and_the_answer_is_shown_and_then_over() {
        let c = agent(answer("答", "台北現在二十四度。"));
        run(&c, AgentDown, 0).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
        assert_eq!(c.cancel().last(), Some(true));
        let id = session_of(&c);
        assert_eq!(
            c.core().call_params("dictation.start"),
            json!({"session_id": id, "purpose": "agent", "ui_language": "zh-TW"})
        );

        run(&c, AgentUp, 900).await;
        assert_eq!(
            c.core().call_params("dictation.stop"),
            json!({"session_id": id, "target_app": "chrome.exe", "member_id": 0})
        );
        let mut ask = c.core().call_params("agent.ask");
        assert!(ask["transcript_ms"].as_f64().is_some_and(|ms| ms >= 0.0));
        ask.as_object_mut().unwrap().remove("transcript_ms");
        assert_eq!(
            ask,
            json!({
                "session_id": id, "text": "幫我複製這句話", "ui_language": "zh-TW",
                "target_app": "chrome.exe", "destination": "quick",
            })
        );
        assert_eq!(
            c.overlay().events(),
            vec!["greet", "mode:thinking", "say:答|台北現在二十四度。"]
        );
        assert!(c.paster().delivered().is_empty());
        assert_eq!(c.core().count("history.latest"), 0);

        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
        assert_eq!(c.cancel().last(), Some(false));
        let hold = Duration::from_millis(agent::say_hold_ms("台北現在二十四度。"));
        tokio::time::advance(hold - Duration::from_millis(1)).await;
        settle().await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
        tokio::time::advance(Duration::from_millis(1)).await;
        settle().await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.agent_stage(), None);
        assert_eq!(c.cancel().last(), Some(false));
        assert_eq!(
            c.overlay().events().len(),
            3,
            "the answer vanishes by itself"
        );
    }

    #[tokio::test]
    async fn a_question_in_toggle_mode_starts_with_a_press_and_stops_with_the_next_one() {
        let c = controller_in(
            DictationMode::Toggle,
            agent_core(answer("答", "好")),
            FakePaster::pasting("chrome.exe"),
        );
        run(&c, AgentDown, 0).await;
        assert_eq!(c.phase(), Phase::Recording);
        run(&c, AgentUp, 120).await;
        assert_eq!(c.phase(), Phase::Recording, "the release does not stop it");
        assert_eq!(c.core().count("dictation.stop"), 0);
        run(&c, AgentDown, 3000).await;
        assert_eq!(c.core().count("dictation.stop"), 1);
        run(&c, AgentUp, 3100).await;
        assert_eq!(
            c.overlay().events(),
            vec!["greet", "mode:thinking", "say:答|好"],
            "the release of the stopping press does nothing"
        );
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.core().count("agent.ask"), 1);
    }

    #[tokio::test]
    async fn the_agent_key_in_hold_mode_ignores_auto_repeat_and_a_stray_release() {
        let c = agent(answer("答", "好"));
        run(&c, AgentUp, 0).await;
        assert_eq!(c.phase(), Phase::Idle);
        run(&c, AgentDown, 100).await;
        run(&c, AgentDown, 150).await;
        run(&c, AgentDown, 200).await;
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.core().count("dictation.stop"), 0);
        run(&c, AgentUp, 5000).await;
        assert_eq!(c.core().count("dictation.stop"), 1);
        run(&c, AgentUp, 5100).await;
        assert_eq!(c.core().count("dictation.stop"), 1, "one stop per press");
    }

    #[tokio::test]
    async fn the_mode_of_a_question_is_the_one_it_began_with() {
        let c = agent(answer("答", "好"));
        run(&c, AgentDown, 0).await;
        c.mode().set(DictationMode::Toggle);
        run(&c, AgentUp, 900).await;
        assert_eq!(c.core().count("dictation.stop"), 1);
        run(&c, AgentDown, 9000).await;
        run(&c, AgentUp, 9100).await;
        assert_eq!(c.core().count("dictation.start"), 2);
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(c.phase(), Phase::Recording);
    }

    #[tokio::test]
    async fn a_question_is_thought_about_without_a_percentage_and_a_dictation_with_one() {
        let c = agent(answer("答", "好"));
        ask_aloud(&c).await;
        assert_eq!(*c.overlay().quiet_thoughts.lock().unwrap(), 1);
        assert!(c.overlay().events().contains(&"mode:thinking".to_owned()));

        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, DictationDown, 0).await;
        run(&c, DictationUp, 900).await;
        settle().await;
        assert_eq!(*c.overlay().quiet_thoughts.lock().unwrap(), 0);
        assert!(c.overlay().events().contains(&"mode:thinking".to_owned()));
    }

    #[tokio::test]
    async fn a_question_waits_for_real_public_progress_in_every_language() {
        for language in ["zh-TW", "en", "ja"] {
            let c = agent(answer("答", "好"));
            c.language().set(language);
            ask_aloud(&c).await;
            let lines = c.overlay().quiet_lines.lock().unwrap().clone();
            assert_eq!(
                lines,
                vec![Vec::<String>::new()],
                "{language}: no fabricated waiting captions"
            );
        }

        let c = agent(answer("答", "好"));
        c.language().set("fr");
        ask_aloud(&c).await;
        assert_eq!(
            *c.overlay().quiet_lines.lock().unwrap(),
            vec![Vec::<String>::new()]
        );
    }

    #[tokio::test]
    async fn public_progress_is_scoped_to_the_current_question_and_foreground() {
        let (core, gate) = agent_core(answer("Answer", "Ready")).gated("agent.ask");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Thinking).await;
        let id = c.core().call_params("agent.ask")["session_id"].clone();
        c.on_agent_progress(&json!({"session_id": "stale", "text": "Stale", "language": "en"}));
        assert_eq!(c.overlay().quiet_lines.lock().unwrap().len(), 1);
        c.on_agent_progress(
            &json!({"session_id": id, "text": "Checking the schedule.", "language": "en"}),
        );
        assert_eq!(
            c.overlay().quiet_lines.lock().unwrap().last().unwrap(),
            &vec!["Checking the schedule.".to_owned()]
        );
        gate.notify_one();
        turn.await.unwrap();
        let count = c.overlay().quiet_lines.lock().unwrap().len();
        c.on_agent_progress(&json!({"session_id": id, "text": "Late", "language": "en"}));
        assert_eq!(c.overlay().quiet_lines.lock().unwrap().len(), count);
    }

    #[tokio::test]
    async fn a_dictation_has_no_waiting_lines() {
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, DictationDown, 0).await;
        run(&c, DictationUp, 900).await;
        settle().await;
        assert!(c.overlay().quiet_lines.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn the_question_goes_to_the_agent_in_the_interface_language() {
        for language in ["zh-TW", "en", "ja"] {
            let c = agent(answer("答", "好"));
            c.language().set(language);
            ask_aloud(&c).await;
            assert_eq!(
                c.core().call_params("agent.ask")["ui_language"],
                language,
                "{language}"
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_click_that_took_the_focus_gives_it_back_to_the_app_in_front() {
        let (c, turn) = question_on_screen(30_000).await;
        *c.paster().stolen.lock().unwrap() = true;
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(
            *c.paster().refocused.lock().unwrap(),
            [FakePaster::target("chrome.exe")]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_click_that_left_the_focus_alone_leaves_it_alone() {
        let (c, turn) = question_on_screen(30_000).await;
        c.on_confirm("c-1", false);
        turn.await.unwrap();
        assert!(c.paster().refocused.lock().unwrap().is_empty());
    }

    fn questioning(reply: Value) -> (Ctl, Arc<Mutex<Vec<QuestionNews>>>) {
        let core = agent_core(reply);
        core.script("agent.confirm", Ok(answer("了", "已複製到剪貼簿。")));
        let heard = Arc::new(Mutex::new(Vec::new()));
        let sink = heard.clone();
        let c = controller(core, FakePaster::pasting("chrome.exe"))
            .with_question_report(Arc::new(move |news| sink.lock().unwrap().push(news)));
        (c, heard)
    }

    fn prompt(id: &str, timeout_ms: u64) -> AskPrompt {
        AskPrompt {
            member_id: None,
            conversation_id: None,
            always: None,
            drafts: None,
            groups: None,
            id: id.to_owned(),
            tier: Tier::T2,
            prefix: "問".to_owned(),
            text: "要複製到剪貼簿嗎？".to_owned(),
            yes: "是".to_owned(),
            no: "否".to_owned(),
            timeout_ms,
        }
    }

    #[tokio::test]
    async fn a_typed_question_goes_to_the_agent_from_the_app_with_no_recording() {
        let c = agent(answer("答", "會，下午七成。"));
        opt_in(&c);
        c.language().set("ja");
        c.ask_typed("明天會下雨嗎？").unwrap().await.unwrap();
        assert_eq!(c.core().count("dictation.start"), 0);
        assert_eq!(c.core().count("dictation.stop"), 0);
        let asked = c.core().call_params("agent.ask");
        assert_eq!(asked["text"], "明天會下雨嗎？");
        assert_eq!(asked["source"], TYPED_SOURCE);
        assert_eq!(asked["ui_language"], "ja");
        assert_eq!(asked["target_app"], Value::Null);
        assert!(
            asked["session_id"]
                .as_str()
                .is_some_and(|id| !id.is_empty())
        );
        assert_eq!(c.overlay().events(), vec!["say:答|會，下午七成。"]);
        assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
    }

    #[tokio::test]
    async fn a_typed_question_takes_its_attachments_to_the_agent_and_none_when_it_has_none() {
        let c = agent(answer("答", "是一張收據"));
        let file = json!({"name": "receipt.png", "mime": "image/png", "data": "iVBORw0KGgo="});
        c.ask_typed_with("", vec![file.clone()], 0)
            .unwrap()
            .await
            .unwrap();
        let asked = c.core().call_params("agent.ask");
        assert_eq!(asked["text"], "");
        assert_eq!(asked["attachments"], json!([file]));
        let c = agent(answer("答", "好"));
        c.ask_typed("你好").unwrap().await.unwrap();
        assert_eq!(c.core().call_params("agent.ask").get("attachments"), None);
    }

    #[tokio::test]
    async fn a_typed_question_the_core_did_not_take_is_handed_back_and_one_it_may_have_is_not() {
        let refused = RpcError {
            data: Some(json!({"admitted": false})),
            ..RpcError::new(-32602, "Invalid params: attachment is unavailable")
        };
        for (err, handed_back) in [
            (refused.clone(), Some(refused)),
            (
                RpcError::unsent("the core is not running"),
                Some(RpcError::unsent("the core is not running")),
            ),
            (RpcError::new(CORE_EXITED, "the core exited"), None),
            (RpcError::new(TIMEOUT, "no answer"), None),
            (RpcError::new(-32603, "the turn failed"), None),
        ] {
            let core = FakeCore::failing("agent.ask", err);
            let c = controller(core, FakePaster::pasting("chrome.exe"));
            assert_eq!(c.ask_typed("Hello").unwrap().await.unwrap(), handed_back);
            assert_eq!(c.agent_stage(), None);
        }
    }

    #[tokio::test]
    async fn composed_requests_keep_their_id_and_replacement_and_retraction_drops_late_replies() {
        let (core, gate) = agent_core(answer("答", "late")).gated("agent.ask");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = c
            .ask_composed(
                "corrected",
                Vec::new(),
                3,
                Some("request-1".into()),
                Some(17),
                None,
            )
            .unwrap();
        settle().await;
        assert_eq!(c.core().call_params("agent.ask")["session_id"], "request-1");
        assert_eq!(c.core().call_params("agent.ask")["replace_turn_id"], 17);
        c.retract("request-1".into(), 3, Some(18))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(
            c.core().call_params("agent.history.retract"),
            json!({"session_id":"request-1", "member_id":3, "turn_id":18})
        );
        gate.notify_one();
        turn.await.unwrap();
        assert!(
            !c.overlay()
                .events()
                .iter()
                .any(|event| event.starts_with("say:"))
        );
    }

    #[tokio::test]
    async fn retracting_an_old_message_leaves_a_new_request_alone() {
        let (core, gate) = agent_core(answer("答", "new answer")).gated("agent.ask");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = c
            .ask_composed("new", Vec::new(), 3, Some("new".into()), None, None)
            .unwrap();
        settle().await;
        c.retract("old".into(), 3, Some(1)).await.unwrap().unwrap();
        assert_eq!(c.agent_stage(), Some(AgentStage::Thinking));
        gate.notify_one();
        turn.await.unwrap();
    }

    #[tokio::test]
    async fn try_again_names_the_unfinished_turn_without_another_owner_message() {
        let c = agent(answer("Answer", "Finished."));
        c.ask_composed_in(TypedQuestion {
            intent: None,
            text: "",
            attachments: Vec::new(),
            member: 3,
            request_id: None,
            replace_turn_id: None,
            resume_turn_id: Some(17),
            quote: None,
            conversation_id: Some(42),
            quick: false,
        })
        .unwrap()
        .await
        .unwrap();
        let params = c.core().call_params("agent.ask");
        assert_eq!(params["text"], "");
        assert_eq!(params["resume_turn_id"], 17);
        assert_eq!(params["conversation_id"], 42);
        assert!(params.get("replace_turn_id").is_none());
    }

    #[tokio::test]
    async fn a_composed_request_names_its_conversation_and_voice_keeps_the_default() {
        let c = agent(answer("Answer", "Hello"));
        c.ask_composed_in(TypedQuestion {
            intent: None,
            text: "Explain",
            attachments: Vec::new(),
            member: 3,
            request_id: Some("conversation-1".into()),
            replace_turn_id: None,
            resume_turn_id: None,
            quote: None,
            conversation_id: Some(42),
            quick: false,
        })
        .unwrap()
        .await
        .unwrap();
        assert_eq!(c.core().call_params("agent.ask")["conversation_id"], 42);
        assert!(
            c.core()
                .call_params("agent.ask")
                .get("destination")
                .is_none()
        );
        let c = agent(answer("Answer", "Hello"));
        c.ask_typed("Hi").unwrap().await.unwrap();
        assert!(
            c.core()
                .call_params("agent.ask")
                .get("conversation_id")
                .is_none()
        );
    }

    #[tokio::test]
    async fn composed_panel_intents_pass_through_without_changing_owner_text() {
        for intent in [
            "setup-telegram",
            "setup-slack",
            "setup-discord",
            "share-template",
            "settings",
        ] {
            let c = agent(answer("Answer", "Ready"));
            c.ask_composed_in(TypedQuestion {
                intent: Some(intent.to_owned()),
                text: "Set up",
                attachments: Vec::new(),
                member: 3,
                request_id: None,
                replace_turn_id: None,
                resume_turn_id: None,
                quote: None,
                conversation_id: Some(42),
                quick: false,
            })
            .unwrap()
            .await
            .unwrap();
            let params = c.core().call_params("agent.ask");
            assert_eq!(params["intent"], intent);
            assert_eq!(params["text"], "Set up");
            assert_eq!(params["member_id"], 3);
        }
        let c = agent(answer("Answer", "Ready"));
        c.ask_typed("Hello").unwrap().await.unwrap();
        assert!(c.core().call_params("agent.ask").get("intent").is_none());
    }

    #[tokio::test]
    async fn a_question_typed_in_the_quick_conversation_names_the_quick_destination() {
        let c = agent(answer("Answer", "Hello"));
        c.ask_composed_in(TypedQuestion {
            intent: None,
            text: "And tomorrow?",
            attachments: Vec::new(),
            member: 0,
            request_id: Some("quick-1".into()),
            replace_turn_id: None,
            resume_turn_id: None,
            quote: None,
            conversation_id: Some(4),
            quick: true,
        })
        .unwrap()
        .await
        .unwrap();
        let params = c.core().call_params("agent.ask");
        assert_eq!(params["destination"], QUICK_DESTINATION);
        assert_eq!(params["conversation_id"], 4);
        assert_eq!(params["source"], TYPED_SOURCE);
    }

    #[tokio::test]
    async fn a_quote_is_sent_separately_and_voice_requests_have_no_quote() {
        let c = agent(answer("答", "Explanation"));
        let quote = json!({"text":"しかねません", "author":"Teacher"});
        c.ask_composed(
            "Explain",
            Vec::new(),
            3,
            Some("quote-1".into()),
            None,
            Some(quote.clone()),
        )
        .unwrap()
        .await
        .unwrap();
        let params = c.core().call_params("agent.ask");
        assert_eq!(params["text"], "Explain");
        assert_eq!(params["quote"], quote);
        let c = agent(answer("答", "Hello"));
        c.ask_typed("Hi").unwrap().await.unwrap();
        assert!(c.core().call_params("agent.ask").get("quote").is_none());
    }

    #[tokio::test]
    async fn a_question_typed_in_a_members_thread_names_the_member_and_raphaels_names_none() {
        let c = agent(answer("答", "好"));
        c.ask_typed_with("今天的進度？", Vec::new(), 3)
            .unwrap()
            .await
            .unwrap();
        assert_eq!(c.core().call_params("agent.ask")["member_id"], json!(3));
        let c = agent(answer("答", "好"));
        c.ask_typed_with("你好", Vec::new(), 0)
            .unwrap()
            .await
            .unwrap();
        assert_eq!(c.core().call_params("agent.ask").get("member_id"), None);
    }

    #[tokio::test]
    async fn a_members_answer_stays_in_its_thread_and_is_never_a_failure_on_the_overlay() {
        let c = agent(answer("", "おはようございます。"));
        c.ask_typed_with("早安", Vec::new(), 1)
            .unwrap()
            .await
            .unwrap();
        assert!(
            c.overlay()
                .events()
                .iter()
                .all(|e| !e.starts_with("notice")),
            "{:?}",
            c.overlay().events()
        );
        assert_eq!(c.agent_stage(), None);
        assert!(c.ask_typed("你好").is_ok(), "the next question is taken");
    }

    #[tokio::test]
    async fn a_message_added_to_work_already_running_is_never_a_failure_on_the_overlay() {
        for member in [0, 1] {
            for reply in [
                json!({ "status": "done", "turn_id": 9, "prefix": "", "text": "", "steered": true }),
                json!({ "status": "queued", "turn_id": 9 }),
            ] {
                let c = agent(reply);
                c.ask_typed_with("也請附上價格", Vec::new(), member)
                    .unwrap()
                    .await
                    .unwrap();
                assert!(
                    c.overlay()
                        .events()
                        .iter()
                        .all(|e| !e.starts_with("notice")),
                    "{:?}",
                    c.overlay().events()
                );
                assert_eq!(c.agent_stage(), None);
                assert!(c.ask_typed("你好").is_ok(), "the next message is taken");
            }
        }
    }

    #[tokio::test]
    async fn a_spoken_question_to_raphael_names_the_quick_destination_and_no_source() {
        let c = agent(answer("答", "好"));
        ask_aloud(&c).await;
        let params = c.core().call_params("agent.ask");
        assert_eq!(params.get("source"), None);
        assert_eq!(params["destination"], QUICK_DESTINATION);
        assert_eq!(params.get("conversation_id"), None);
    }

    #[tokio::test]
    async fn composer_voice_keeps_its_named_conversation_for_raphael_and_members() {
        for member in [0, 3] {
            let c = agent(answer("", "A conversation's answer"));
            run(
                &c,
                HotkeyEvent::ConversationDown {
                    member,
                    conversation: 42,
                    quick: false,
                },
                0,
            )
            .await;
            run(&c, AgentUp, 900).await;
            let params = c.core().call_params("agent.ask");
            assert_eq!(params["conversation_id"], 42);
            assert_eq!(params.get("destination"), None);
            assert_eq!(
                params.get("member_id").and_then(Value::as_u64).unwrap_or(0),
                member
            );
        }
        let c = agent(answer("", "Quick answer"));
        run(
            &c,
            HotkeyEvent::ConversationDown {
                member: 0,
                conversation: 4,
                quick: true,
            },
            0,
        )
        .await;
        run(&c, AgentUp, 900).await;
        let params = c.core().call_params("agent.ask");
        assert_eq!(params["conversation_id"], 4);
        assert_eq!(params["destination"], QUICK_DESTINATION);
    }

    fn composed(text: &str) -> VoiceExtra {
        VoiceExtra {
            text: text.to_owned(),
            attachments: vec![json!({"name": "photo.png", "mime": "image/png", "data": "AQID"})],
            quote: Some(json!({"text": "Selected passage", "author": "You"})),
        }
    }

    #[tokio::test]
    async fn a_composers_voice_message_carries_its_words_files_and_quote_to_the_agent() {
        for (member, conversation, quick) in [(3, 42, false), (0, 4, true)] {
            let c = agent(answer("", "Done"));
            run(
                &c,
                HotkeyEvent::ConversationDown {
                    member,
                    conversation,
                    quick,
                },
                0,
            )
            .await;
            assert!(c.voice_composed(member, conversation, composed("Typed first")));
            run(&c, AgentUp, 900).await;
            let params = c.core().call_params("agent.ask");
            assert_eq!(params["text"], "Typed first 幫我複製這句話");
            assert_eq!(
                params["attachments"],
                json!([{"name": "photo.png", "mime": "image/png", "data": "AQID"}])
            );
            assert_eq!(
                params["quote"],
                json!({"text": "Selected passage", "author": "You"})
            );
            assert_eq!(params["conversation_id"], json!(conversation));
            assert_eq!(params.get("source"), None, "it is still a voice message");
        }
    }

    #[tokio::test]
    async fn a_composers_files_alone_go_with_the_words_said() {
        let c = agent(answer("", "Done"));
        run(
            &c,
            HotkeyEvent::ConversationDown {
                member: 3,
                conversation: 42,
                quick: false,
            },
            0,
        )
        .await;
        let extra = VoiceExtra {
            text: String::new(),
            ..composed("")
        };
        assert!(c.voice_composed(3, 42, extra));
        run(&c, AgentUp, 900).await;
        let params = c.core().call_params("agent.ask");
        assert_eq!(params["text"], "幫我複製這句話");
        assert_eq!(params["attachments"].as_array().map(Vec::len), Some(1));
    }

    #[tokio::test]
    async fn a_composer_is_taken_only_by_the_recording_of_its_own_thread_and_only_once() {
        let c = agent(answer("", "Done"));
        assert!(
            !c.voice_composed(3, 42, composed("none")),
            "nothing is recording"
        );
        run(
            &c,
            HotkeyEvent::ConversationDown {
                member: 3,
                conversation: 42,
                quick: false,
            },
            0,
        )
        .await;
        assert!(!c.voice_composed(4, 42, composed("another member")));
        assert!(!c.voice_composed(3, 43, composed("another conversation")));
        run(&c, AgentUp, 900).await;
        let params = c.core().call_params("agent.ask");
        assert_eq!(params["text"], "幫我複製這句話");
        assert_eq!(params.get("attachments"), None);
        assert_eq!(params.get("quote"), None);
        assert!(!c.voice_composed(3, 42, composed("late")));
        run(&c, AgentDown, 2000).await;
        run(&c, AgentUp, 2900).await;
        assert_eq!(c.core().all_params("agent.ask").len(), 2);
        assert_eq!(c.core().call_params("agent.ask").get("attachments"), None);
    }

    #[tokio::test]
    async fn a_cancelled_recording_forgets_the_composer_it_was_given() {
        let c = agent(answer("", "Done"));
        run(
            &c,
            HotkeyEvent::ConversationDown {
                member: 3,
                conversation: 42,
                quick: false,
            },
            0,
        )
        .await;
        assert!(c.voice_composed(3, 42, composed("Typed first")));
        run(&c, Cancel, 100).await;
        run(
            &c,
            HotkeyEvent::ConversationDown {
                member: 3,
                conversation: 42,
                quick: false,
            },
            1000,
        )
        .await;
        run(&c, AgentUp, 1900).await;
        let params = c.core().call_params("agent.ask");
        assert_eq!(params["text"], "幫我複製這句話");
        assert_eq!(params.get("attachments"), None);
    }

    #[tokio::test]
    async fn a_members_voice_press_keeps_its_thread_until_the_turn_ends() {
        let phases = Arc::new(Mutex::new(Vec::new()));
        let sink = phases.clone();
        let c = agent(answer("", "A member's answer")).with_phase_report(Arc::new(
            move |phase, agent, member| {
                sink.lock().unwrap().push((phase, agent, member));
            },
        ));
        opt_in(&c);
        run(
            &c,
            HotkeyEvent::ConversationDown {
                member: 3,
                conversation: 42,
                quick: false,
            },
            0,
        )
        .await;
        run(&c, AgentUp, 900).await;
        let params = c.core().call_params("agent.ask");
        assert_eq!(params["member_id"], json!(3));
        assert_eq!(params["conversation_id"], json!(42));
        assert_eq!(params.get("source"), None);
        assert_eq!(
            params.get("destination"),
            None,
            "a member's voice goes to its own thread"
        );
        assert_eq!(c.agent_stage(), None);
        assert_eq!(
            *phases.lock().unwrap(),
            [
                (DictationPhase::Listening, true, Some(3)),
                (DictationPhase::Processing, true, Some(3)),
            ]
        );
        assert_eq!(
            c.overlay().events().last().map(String::as_str),
            Some("hide")
        );
        assert!(
            c.overlay()
                .events()
                .iter()
                .all(|event| !event.starts_with("notice"))
        );
        run(&c, AgentDown, 2000).await;
        run(&c, AgentUp, 2900).await;
        assert_eq!(c.core().call_params("agent.ask").get("member_id"), None);
        assert_eq!(
            c.core().call_params("agent.ask")["destination"],
            QUICK_DESTINATION
        );
    }

    #[tokio::test]
    async fn dictation_works_while_a_question_said_in_a_conversation_is_answered() {
        for member in [0, 3] {
            for mode in BOTH_MODES {
                let (core, gate) = agent_core(answer("Answer", "Done")).gated("agent.ask");
                core.script("dictation.stop", Ok(stop_result("Dictated text", None)));
                let c = controller_in(mode, core, FakePaster::pasting("notepad.exe"));
                run(
                    &c,
                    HotkeyEvent::ConversationDown {
                        member,
                        conversation: 42,
                        quick: false,
                    },
                    0,
                )
                .await;
                assert_eq!(c.phase(), Phase::Recording);
                let turn = c.on_hotkey(AgentUp, 900).or_else(|| {
                    c.on_hotkey(
                        HotkeyEvent::ConversationDown {
                            member,
                            conversation: 42,
                            quick: false,
                        },
                        950,
                    )
                });
                let turn = turn.expect("the question ends");
                for _ in 0..200 {
                    if lock(&c.typed).len() == 1 {
                        break;
                    }
                    tokio::task::yield_now().await;
                }
                assert_eq!(
                    c.phase(),
                    Phase::Idle,
                    "the voice slot is free while the answer is worked on"
                );
                assert_eq!(
                    c.cancel().last(),
                    Some(false),
                    "Esc belongs to the app in front again"
                );
                run(&c, DictationDown, 2000).await;
                assert_eq!(c.phase(), Phase::Recording);
                if let Some(stop) = end_dictation(&c, mode, 3200) {
                    stop.await.unwrap();
                }
                assert_eq!(c.paster().delivered(), ["Dictated text"]);
                assert_eq!(lock(&c.typed).len(), 1, "the question goes on");
                gate.notify_one();
                turn.await.unwrap();
                for _ in 0..200 {
                    if lock(&c.typed).is_empty() {
                        break;
                    }
                    tokio::task::yield_now().await;
                }
            }
        }
    }

    async fn quick_question(c: &Ctl, mode: DictationMode, at: u64) -> JoinHandle<()> {
        run(c, AgentDown, at).await;
        let turn = end_question(c, mode, at + 900).expect("the turn runs in a task");
        for _ in 0..200 {
            if c.phase() == Phase::Idle && !lock(&c.typed).is_empty() {
                return turn;
            }
            tokio::task::yield_now().await;
        }
        panic!("the question never left the voice slot");
    }

    async fn finish_dictation(c: &Ctl, mode: DictationMode, at: u64) {
        if let Some(stop) = end_dictation(c, mode, at) {
            while !stop.is_finished() {
                tokio::task::yield_now().await;
            }
            stop.await.unwrap();
        }
    }

    fn says(c: &Ctl) -> Vec<String> {
        c.overlay()
            .events()
            .into_iter()
            .filter(|event| event.starts_with("say:"))
            .collect()
    }

    fn quick_controller(mode: DictationMode, reply: Value) -> (Ctl, Arc<Notify>) {
        let (core, gate) = agent_core(reply).gated("agent.ask");
        core.script("dictation.stop", Ok(stop_result("Dictated text", None)));
        (
            controller_in(mode, core, FakePaster::pasting("notepad.exe")),
            gate,
        )
    }

    #[tokio::test(start_paused = true)]
    async fn dictation_works_while_a_question_said_to_the_overlay_is_answered() {
        for mode in BOTH_MODES {
            let (c, gate) = quick_controller(mode, answer("Answer", "Done"));
            let turn = quick_question(&c, mode, 0).await;
            assert_eq!(
                c.phase(),
                Phase::Idle,
                "{mode:?}: the voice slot is free while the answer is worked on"
            );
            assert_eq!(c.agent_stage(), Some(AgentStage::Thinking), "{mode:?}");
            run(&c, DictationDown, 2000).await;
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
            assert_eq!(c.overlay().events().last().unwrap(), "show:listening");
            finish_dictation(&c, mode, 3200).await;
            assert_eq!(c.paster().delivered(), ["Dictated text"], "{mode:?}");
            assert_eq!(lock(&c.typed).len(), 1, "{mode:?}: the question goes on");
            assert_eq!(
                c.core().count("agent.cancel"),
                0,
                "{mode:?}: the model call is not cancelled"
            );
            gate.notify_one();
            turn.await.unwrap();
            assert_eq!(says(&c), ["say:Answer|Done"], "{mode:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn dictation_works_while_a_question_said_to_the_overlay_waits_for_a_yes_or_no() {
        let (c, _) = questioning(question("c-1", 30_000));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        assert_eq!(c.phase(), Phase::Idle);
        run(&c, DictationDown, 2000).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.overlay().events().last().unwrap(), "show:listening");
        assert!(c.open_question().is_some());
        finish_dictation(&c, DictationMode::Hold, 3200).await;
        tokio::time::advance(FRONT_POLL).await;
        settle().await;
        let shown = c
            .overlay()
            .events()
            .iter()
            .filter(|event| event.starts_with("ask:c-1"))
            .count();
        assert_eq!(shown, 2, "the question is on the overlay again");
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(says(&c), ["say:了|已複製到剪貼簿。"]);
    }

    #[tokio::test(start_paused = true)]
    async fn an_answer_that_arrives_during_a_recording_is_held_and_shown_once_its_words_are_typed()
    {
        for mode in BOTH_MODES {
            let (c, gate) = quick_controller(mode, answer("Answer", "Done"));
            let turn = quick_question(&c, mode, 0).await;
            run(&c, DictationDown, 2000).await;
            gate.notify_one();
            turn.await.unwrap();
            assert!(says(&c).is_empty(), "{mode:?}");
            assert_eq!(c.agent_stage(), Some(AgentStage::Speaking), "{mode:?}");
            tokio::time::advance(Duration::from_secs(60)).await;
            settle().await;
            assert!(says(&c).is_empty(), "{mode:?}");
            assert_eq!(lock(&c.typed).len(), 1, "{mode:?}: the answer is kept");
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
            finish_dictation(&c, mode, 63_000).await;
            assert_eq!(c.paster().delivered(), ["Dictated text"], "{mode:?}");
            assert!(
                says(&c).is_empty(),
                "{mode:?}: not over the dictation's own ending"
            );
            tokio::time::advance(FRONT_POLL).await;
            settle().await;
            assert_eq!(says(&c), ["say:Answer|Done"], "{mode:?}");
            assert_eq!(c.overlay().events().last().unwrap(), "say:Answer|Done");
            let hold = Duration::from_millis(agent::say_hold_ms("Done"));
            tokio::time::advance(hold - Duration::from_millis(1)).await;
            settle().await;
            assert_eq!(lock(&c.typed).len(), 1, "{mode:?}");
            tokio::time::advance(Duration::from_millis(2)).await;
            settle().await;
            assert!(lock(&c.typed).is_empty(), "{mode:?}");
            assert_eq!(says(&c).len(), 1, "{mode:?}: shown once");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn an_answer_on_the_overlay_when_a_dictation_begins_is_shown_again_after_it() {
        for mode in BOTH_MODES {
            let core = agent_core(answer("Answer", "Done"));
            core.script("dictation.stop", Ok(stop_result("Dictated text", None)));
            let c = controller_in(mode, core, FakePaster::pasting("notepad.exe"));
            quick_question(&c, mode, 0).await.await.unwrap();
            assert_eq!(says(&c), ["say:Answer|Done"], "{mode:?}");
            let before = c.overlay().events().len();
            run(&c, DictationDown, 5000).await;
            assert_eq!(
                c.overlay().events()[before..],
                ["show:listening"],
                "{mode:?}: the dictation's emblem replaces the answer, nothing is hidden between"
            );
            tokio::time::advance(Duration::from_secs(120)).await;
            settle().await;
            assert_eq!(lock(&c.typed).len(), 1, "{mode:?}");
            assert_eq!(says(&c).len(), 1, "{mode:?}");
            finish_dictation(&c, mode, 126_000).await;
            tokio::time::advance(FRONT_POLL).await;
            settle().await;
            assert_eq!(
                says(&c).len(),
                2,
                "{mode:?}: shown again after the dictation"
            );
            let hold = Duration::from_millis(agent::say_hold_ms("Done"));
            tokio::time::advance(hold + Duration::from_millis(1)).await;
            settle().await;
            assert!(lock(&c.typed).is_empty(), "{mode:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_newer_quick_question_replaces_the_answer_that_is_held() {
        let (c, gate) = quick_controller(DictationMode::Hold, answer("One", "first"));
        c.core().script_each(
            "agent.ask",
            vec![answer("One", "first"), answer("Two", "second")],
        );
        let first = quick_question(&c, DictationMode::Hold, 0).await;
        run(&c, DictationDown, 2000).await;
        gate.notify_one();
        first.await.unwrap();
        finish_dictation(&c, DictationMode::Hold, 3200).await;
        assert!(says(&c).is_empty(), "the first answer still waits");
        run(&c, AgentDown, 4000).await;
        let second = c.on_hotkey(AgentUp, 4900).unwrap();
        for _ in 0..200 {
            if c.phase() == Phase::Idle && lock(&c.typed).len() == 1 {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert_eq!(lock(&c.typed).len(), 1, "the held answer is dropped");
        assert!(says(&c).is_empty());
        gate.notify_one();
        second.await.unwrap();
        tokio::time::advance(FRONT_POLL * 4).await;
        settle().await;
        assert_eq!(says(&c), ["say:Two|second"], "only the newest answer shows");
    }

    #[tokio::test(start_paused = true)]
    async fn the_answer_of_an_older_quick_question_never_follows_a_newer_question() {
        let (c, gate) = quick_controller(DictationMode::Hold, answer("One", "first"));
        c.core().script_each(
            "agent.ask",
            vec![answer("One", "first"), answer("Two", "second")],
        );
        let first = quick_question(&c, DictationMode::Hold, 0).await;
        run(&c, AgentDown, 4000).await;
        let second = c.on_hotkey(AgentUp, 4900).unwrap();
        for _ in 0..200 {
            if c.phase() == Phase::Idle && lock(&c.typed).len() == 2 {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert_eq!(lock(&c.typed).len(), 2);
        gate.notify_one();
        first.await.unwrap();
        assert!(
            says(&c).is_empty(),
            "the older answer stays in its conversation"
        );
        assert_eq!(lock(&c.typed).len(), 1);
        gate.notify_one();
        second.await.unwrap();
        assert_eq!(says(&c), ["say:Two|second"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_stopped_quick_question_shows_nothing_whatever_it_answers_later() {
        for mode in BOTH_MODES {
            let (c, gate) = quick_controller(mode, answer("Answer", "Done"));
            let turn = quick_question(&c, mode, 0).await;
            run(&c, Cancel, 1500).await;
            settle().await;
            assert_eq!(c.core().count("agent.cancel"), 1, "{mode:?}");
            assert!(lock(&c.typed).is_empty(), "{mode:?}");
            gate.notify_one();
            turn.await.unwrap();
            tokio::time::advance(FRONT_POLL * 4).await;
            settle().await;
            assert!(says(&c).is_empty(), "{mode:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn esc_stops_a_held_answer_after_the_recording_that_took_the_overlay() {
        let (c, gate) = quick_controller(DictationMode::Hold, answer("Answer", "Done"));
        let turn = quick_question(&c, DictationMode::Hold, 0).await;
        run(&c, DictationDown, 2000).await;
        gate.notify_one();
        turn.await.unwrap();
        run(&c, Cancel, 2500).await;
        assert_eq!(lock(&c.typed).len(), 1);
        run(&c, Cancel, 3000).await;
        assert!(lock(&c.typed).is_empty());
        tokio::time::advance(FRONT_POLL * 4).await;
        settle().await;
        assert!(says(&c).is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn the_core_restarting_drops_an_answer_that_is_held() {
        let (c, gate) = quick_controller(DictationMode::Hold, answer("Answer", "Done"));
        let turn = quick_question(&c, DictationMode::Hold, 0).await;
        run(&c, DictationDown, 2000).await;
        gate.notify_one();
        turn.await.unwrap();
        c.on_core_restarted();
        assert!(lock(&c.typed).is_empty());
        tokio::time::advance(FRONT_POLL * 4).await;
        settle().await;
        assert!(says(&c).is_empty());
    }

    #[test]
    fn a_held_answer_is_dropped_when_the_app_quits() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .start_paused(true)
            .build()
            .unwrap();
        let overlay = Arc::new(FakeOverlay::default());
        runtime.block_on(async {
            let (core, gate) = agent_core(answer("Answer", "Done")).gated("agent.ask");
            core.script("dictation.stop", Ok(stop_result("Dictated text", None)));
            let cell = ModeCell::default();
            cell.set(DictationMode::Hold);
            let c = DictationController::new(
                Arc::new(core),
                overlay.clone(),
                Arc::new(FakePaster::pasting("notepad.exe")),
                Arc::new(FakeCancel::default()),
                cell,
            );
            let turn = quick_question(&c, DictationMode::Hold, 0).await;
            run(&c, DictationDown, 2000).await;
            gate.notify_one();
            turn.await.unwrap();
            assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
            assert!(Arc::strong_count(&overlay) > 2);
        });
        drop(runtime);
        assert_eq!(
            Arc::strong_count(&overlay),
            1,
            "no task is left that could show the answer later"
        );
        assert!(
            overlay
                .events()
                .iter()
                .all(|event| !event.starts_with("say:"))
        );
    }

    #[tokio::test(start_paused = true)]
    async fn the_reports_of_the_wait_reach_a_question_said_to_the_overlay_until_a_recording_takes_it()
     {
        let (c, gate) = quick_controller(DictationMode::Hold, answer("Answer", "Done"));
        let turn = quick_question(&c, DictationMode::Hold, 0).await;
        let id = c.core().call_params("agent.ask")["session_id"].clone();
        c.on_agent_progress(&json!({"session_id": id, "text": "Checking.", "language": "en"}));
        assert_eq!(
            c.overlay().quiet_lines.lock().unwrap().last().unwrap(),
            &vec!["Checking.".to_owned()]
        );
        run(&c, DictationDown, 2000).await;
        let count = c.overlay().quiet_lines.lock().unwrap().len();
        c.on_agent_progress(&json!({"session_id": id, "text": "Later.", "language": "en"}));
        assert_eq!(c.overlay().quiet_lines.lock().unwrap().len(), count);
        gate.notify_one();
        turn.await.unwrap();
    }

    #[tokio::test]
    async fn esc_stops_a_question_said_in_a_conversation_while_its_answer_is_worked_on() {
        let (core, gate) = agent_core(answer("Answer", "Done")).gated("agent.ask");
        let c = controller_in(
            DictationMode::Hold,
            core,
            FakePaster::pasting("notepad.exe"),
        );
        run(
            &c,
            HotkeyEvent::ConversationDown {
                member: 3,
                conversation: 42,
                quick: false,
            },
            0,
        )
        .await;
        let turn = c.on_hotkey(AgentUp, 900).unwrap();
        for _ in 0..200 {
            if lock(&c.typed).len() == 1 {
                break;
            }
            tokio::task::yield_now().await;
        }
        for _ in 0..200 {
            tokio::task::yield_now().await;
        }
        if let Some(cancel) = c.on_hotkey(Cancel, 1000) {
            cancel.await.unwrap();
        }
        assert!(
            c.core()
                .calls
                .lock()
                .unwrap()
                .iter()
                .any(|(method, _)| method == "agent.cancel")
        );
        gate.notify_one();
        turn.await.unwrap();
    }

    #[tokio::test]
    async fn a_members_voice_confirmation_carries_its_recipient_when_reopened() {
        let (c, heard) = questioning(question("c-1", 30_000));
        run(
            &c,
            HotkeyEvent::ConversationDown {
                member: 3,
                conversation: 42,
                quick: false,
            },
            0,
        )
        .await;
        let turn = c.on_hotkey(AgentUp, 900).unwrap();
        until_stage(&c, AgentStage::Asking).await;
        let prompt = c.open_question().unwrap();
        assert_eq!(prompt.member_id, Some(3));
        assert!(
            matches!(&heard.lock().unwrap()[0], QuestionNews::Open(prompt) if prompt.member_id == Some(3))
        );
        c.on_confirm("c-1", false);
        turn.await.unwrap();
        assert_eq!(c.core().call_params("agent.ask")["member_id"], json!(3));
        assert_eq!(c.agent_stage(), None);
    }

    #[tokio::test]
    async fn typed_turns_are_accepted_while_voice_is_listening() {
        for event in [AgentDown, DictationDown] {
            let c = agent(answer("Answer", "Hello"));
            run(&c, event, 0).await;
            let before = c.overlay().events();
            c.ask_typed("Hello").unwrap().await.unwrap();
            assert_eq!(c.phase(), Phase::Recording);
            assert_eq!(c.overlay().events(), before);
            assert_eq!(c.cancel().last(), Some(true));
            run(&c, Cancel, 100).await;
        }
    }

    #[tokio::test]
    async fn dictation_starts_stops_and_pastes_while_any_member_is_thinking() {
        for member in [0, 3] {
            for mode in BOTH_MODES {
                let (core, gate) = agent_core(answer("Answer", "Done")).gated("agent.ask");
                core.script("dictation.stop", Ok(stop_result("Dictated text", None)));
                let c = controller_in(mode, core, FakePaster::pasting("notepad.exe"));
                let typed = c.ask_typed_with("Think", Vec::new(), member).unwrap();
                until_stage(&c, AgentStage::Thinking).await;
                run(&c, DictationDown, 0).await;
                assert_eq!(c.phase(), Phase::Recording);
                if let Some(stop) = end_dictation(&c, mode, 1200) {
                    stop.await.unwrap();
                }
                assert_eq!(c.paster().delivered(), ["Dictated text"]);
                assert_eq!(c.phase(), Phase::Idle);
                assert_eq!(lock(&c.typed).len(), 1);
                gate.notify_one();
                typed.await.unwrap();
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn local_chat_consent_has_no_deadline_or_overlay_and_keeps_zero_on_reopen() {
        let (c, heard) = questioning(question("local-command", 0));
        let typed = c.ask_typed("Check CPU").unwrap();
        until_stage(&c, AgentStage::Asking).await;
        tokio::time::advance(Duration::from_secs(3600)).await;
        settle().await;
        assert!(!typed.is_finished());
        assert!(matches!(&heard.lock().unwrap()[0], QuestionNews::Open(p) if p.timeout_ms == 0));
        assert_eq!(c.open_question().unwrap().timeout_ms, 0);
        assert!(
            !c.overlay()
                .events()
                .iter()
                .any(|event| event.starts_with("ask:"))
        );
        c.on_confirm_in_app("local-command", true);
        typed.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm")["approved"],
            json!(true)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_typed_confirmation_waits_for_dictation_then_shows_with_remaining_time() {
        let (c, heard) = questioning(question("typed-confirm", 30_000));
        opt_in(&c);
        run(&c, DictationDown, 0).await;
        let typed = c
            .ask_composed_in(TypedQuestion {
                intent: None,
                text: "Confirm",
                attachments: Vec::new(),
                member: 3,
                request_id: None,
                replace_turn_id: None,
                resume_turn_id: None,
                quote: None,
                conversation_id: Some(42),
                quick: false,
            })
            .unwrap();
        until_stage(&c, AgentStage::Asking).await;
        let shown = c.overlay().events();
        assert_eq!(shown, ["show:listening"]);
        assert!(
            matches!(&heard.lock().unwrap()[0], QuestionNews::Open(prompt)
            if prompt.id == "typed-confirm" && prompt.member_id == Some(3)
                && prompt.conversation_id == Some(42))
        );
        tokio::time::advance(Duration::from_secs(2)).await;
        let stop = c.on_hotkey(DictationUp, 2000).unwrap();
        while !stop.is_finished() {
            tokio::task::yield_now().await;
        }
        stop.await.unwrap();
        tokio::time::advance(FRONT_POLL).await;
        settle().await;
        assert!(
            c.overlay()
                .events()
                .contains(&asked("typed-confirm", 27_750))
        );
        c.on_confirm_in_app("typed-confirm", true);
        c.on_confirm("typed-confirm", false);
        typed.await.unwrap();
        assert_eq!(
            c.core().all_params("agent.confirm"),
            [json!({"id":"typed-confirm", "approved":true})]
        );
    }

    #[tokio::test]
    async fn esc_during_dictation_leaves_the_typed_turn_running() {
        let (core, gate) = agent_core(answer("Answer", "Still running")).gated("agent.ask");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        opt_in(&c);
        let typed = c.ask_typed("Think").unwrap();
        settle().await;
        run(&c, DictationDown, 0).await;
        run(&c, Cancel, 100).await;
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(c.core().count("agent.cancel"), 0);
        assert_eq!(lock(&c.typed).len(), 1);
        assert_eq!(c.cancel().last(), Some(false));
        gate.notify_one();
        typed.await.unwrap();
        assert!(
            c.overlay()
                .events()
                .contains(&"say:Answer|Still running".to_owned())
        );
    }

    #[tokio::test]
    async fn right_alt_space_starts_its_own_voice_session_during_a_typed_turn() {
        for mode in BOTH_MODES {
            let (core, gate) = agent_core(answer("Answer", "Done")).gated("agent.ask");
            let c = controller_in(mode, core, FakePaster::pasting("notepad.exe"));
            let typed = c
                .ask_composed_in(TypedQuestion {
                    intent: None,
                    text: "Typed",
                    attachments: Vec::new(),
                    member: 0,
                    request_id: Some("typed".into()),
                    replace_turn_id: None,
                    resume_turn_id: None,
                    quote: None,
                    conversation_id: Some(42),
                    quick: false,
                })
                .unwrap();
            settle().await;
            if mode == DictationMode::Hold {
                run(&c, DictationDown, 0).await;
            }
            run(&c, AgentDown, 100).await;
            let voice_id = lock(&c.state).session.as_ref().unwrap().id.clone();
            assert_ne!(voice_id, "typed");
            assert_eq!(c.core().call_params("dictation.start")["purpose"], "agent");
            let spoken = end_question(&c, mode, 1200).unwrap();
            settle().await;
            let asks = c.core().all_params("agent.ask");
            assert_eq!(asks.len(), 2);
            assert_eq!(asks[0]["conversation_id"], 42);
            assert_eq!(asks[1]["session_id"], voice_id);
            assert!(asks[1].get("conversation_id").is_none());
            assert!(asks[1].get("source").is_none());
            gate.notify_waiters();
            typed.await.unwrap();
            spoken.await.unwrap();
        }
    }

    #[tokio::test]
    async fn two_typed_conversations_of_the_same_member_run_independently() {
        let (core, gate) = agent_core(answer("", "Done")).gated("agent.ask");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        let first = c
            .ask_composed_in(TypedQuestion {
                intent: None,
                text: "First",
                attachments: Vec::new(),
                member: 3,
                request_id: Some("first".into()),
                replace_turn_id: None,
                resume_turn_id: None,
                quote: None,
                conversation_id: Some(41),
                quick: false,
            })
            .unwrap();
        let second = c
            .ask_composed_in(TypedQuestion {
                intent: None,
                text: "Second",
                attachments: Vec::new(),
                member: 3,
                request_id: Some("second".into()),
                replace_turn_id: None,
                resume_turn_id: None,
                quote: None,
                conversation_id: Some(42),
                quick: false,
            })
            .unwrap();
        assert_eq!(
            c.ask_composed("Duplicate", Vec::new(), 3, Some("first".into()), None, None)
                .err(),
            Some(Busy)
        );
        settle().await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.core().count("agent.ask"), 2);
        c.retract("first".into(), 3, None).await.unwrap().unwrap();
        assert_eq!(lock(&c.typed).len(), 1);
        assert!(lock(&c.typed).contains_key("second"));
        gate.notify_waiters();
        first.await.unwrap();
        second.await.unwrap();
        assert!(lock(&c.typed).is_empty());
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[tokio::test]
    async fn typed_completion_and_progress_cannot_replace_a_recording_overlay() {
        for member in [0, 3] {
            let (core, gate) = agent_core(answer("Answer", "Done")).gated("agent.ask");
            let c = controller(core, FakePaster::pasting("notepad.exe"));
            let typed = c
                .ask_composed(
                    "Think",
                    Vec::new(),
                    member,
                    Some("typed".into()),
                    None,
                    None,
                )
                .unwrap();
            settle().await;
            c.on_agent_progress(&json!({"session_id":"typed", "text":"Working", "language":"en"}));
            assert!(c.overlay().events().is_empty());
            run(&c, DictationDown, 0).await;
            gate.notify_one();
            typed.await.unwrap();
            assert_eq!(c.overlay().events(), ["show:listening"]);
            assert_eq!(c.phase(), Phase::Recording);
            assert_eq!(c.cancel().last(), Some(true));
            run(&c, Cancel, 100).await;
        }
    }

    #[tokio::test]
    async fn a_typed_confirmation_may_be_answered_in_app_while_dictation_owns_the_overlay() {
        let (c, _) = questioning(question("queued", 30_000));
        run(&c, DictationDown, 0).await;
        let typed = c.ask_typed("Confirm").unwrap();
        until_stage(&c, AgentStage::Asking).await;
        c.on_confirm_in_app("queued", false);
        c.on_confirm("queued", true);
        typed.await.unwrap();
        assert_eq!(
            c.core().all_params("agent.confirm"),
            [json!({"id":"queued", "approved":false})]
        );
        assert_eq!(c.overlay().events(), ["show:listening"]);
        run(&c, Cancel, 100).await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_chord_does_nothing_while_a_typed_question_waits() {
        for chord in [HotkeyEvent::Tidy, HotkeyEvent::PasteLast] {
            let (c, _) = questioning(question("waiting", 30_000));
            let typed = c.ask_typed("Confirm").unwrap();
            until_stage(&c, AgentStage::Asking).await;
            run(&c, DictationDown, 0).await;
            assert!(
                c.on_hotkey(chord, 100).is_none(),
                "{chord:?} ran over a typed question"
            );
            settle().await;
            assert!(c.paster().delivered().is_empty());
            assert_eq!(c.core().count("dictation.tidy"), 0);
            assert_eq!(c.core().count("history.latest"), 0);
            run(&c, Cancel, 200).await;
            tokio::time::advance(FRONT_POLL).await;
            settle().await;
            assert_eq!(c.open_question().unwrap().id, "waiting");
            c.on_confirm("waiting", false);
            typed.await.unwrap();
        }
    }

    #[tokio::test(start_paused = true)]
    async fn voice_preempts_a_typed_question_and_esc_restores_it_without_denial() {
        let (c, _) = questioning(question("waiting", 30_000));
        opt_in(&c);
        let typed = c.ask_typed("Confirm").unwrap();
        until_stage(&c, AgentStage::Asking).await;
        run(&c, DictationDown, 0).await;
        let before = c.overlay().events();
        assert_eq!(before.last().map(String::as_str), Some("show:listening"));
        run(&c, Cancel, 100).await;
        tokio::time::advance(FRONT_POLL).await;
        settle().await;
        assert_eq!(c.core().count("agent.confirm"), 0);
        assert_eq!(c.open_question().unwrap().id, "waiting");
        assert!(
            c.overlay()
                .events()
                .last()
                .unwrap()
                .starts_with("ask:waiting|")
        );
        c.on_confirm("waiting", false);
        typed.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn independent_typed_confirmations_keep_their_cards_and_answers() {
        let core = agent_core(question("first-question", 30_000));
        core.script_each(
            "agent.ask",
            vec![
                question("first-question", 30_000),
                question("second-question", 30_000),
            ],
        );
        core.script("agent.confirm", Ok(answer("", "Done")));
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        opt_in(&c);
        let first = c
            .ask_composed_in(TypedQuestion {
                intent: None,
                text: "First",
                attachments: Vec::new(),
                member: 3,
                request_id: Some("first".into()),
                replace_turn_id: None,
                resume_turn_id: None,
                quote: None,
                conversation_id: Some(41),
                quick: false,
            })
            .unwrap();
        until_stage(&c, AgentStage::Asking).await;
        let second = c
            .ask_composed_in(TypedQuestion {
                intent: None,
                text: "Second",
                attachments: Vec::new(),
                member: 3,
                request_id: Some("second".into()),
                replace_turn_id: None,
                resume_turn_id: None,
                quote: None,
                conversation_id: Some(42),
                quick: false,
            })
            .unwrap();
        settle().await;
        assert_eq!(c.overlay().events(), [asked("first-question", 30_000)]);
        assert_eq!(
            c.typed_contexts()
                .iter()
                .filter(|turn| turn.open_question().is_some())
                .count(),
            2
        );
        c.on_confirm_in_app("second-question", true);
        second.await.unwrap();
        assert_eq!(c.open_question().unwrap().id, "first-question");
        assert_eq!(c.overlay().events(), [asked("first-question", 30_000)]);
        c.on_confirm("first-question", false);
        first.await.unwrap();
        assert_eq!(
            c.core().all_params("agent.confirm"),
            [
                json!({"id":"second-question", "approved":true}),
                json!({"id":"first-question", "approved":false}),
            ]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_queued_typed_question_expires_without_touching_the_recording() {
        let (c, heard) = questioning(question("expires", 1000));
        run(&c, DictationDown, 0).await;
        let typed = c.ask_typed("Confirm").unwrap();
        until_stage(&c, AgentStage::Asking).await;
        tokio::time::advance(Duration::from_secs(1)).await;
        typed.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id":"expires", "approved":false})
        );
        assert!(
            matches!(heard.lock().unwrap().last(), Some(QuestionNews::Closed(id)) if id == "expires")
        );
        assert_eq!(c.overlay().events(), ["show:listening"]);
        assert_eq!(c.phase(), Phase::Recording);
        run(&c, Cancel, 1000).await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_typed_failure_waits_until_the_recording_releases_the_overlay() {
        let core = FakeCore::failing("agent.ask", RpcError::new(-32603, "failure"));
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        opt_in(&c);
        run(&c, DictationDown, 0).await;
        c.ask_typed("Think").unwrap().await.unwrap();
        assert_eq!(c.overlay().events(), ["show:listening"]);
        assert_eq!(c.cancel().last(), Some(true));
        run(&c, Cancel, 100).await;
        tokio::time::advance(FRONT_POLL).await;
        settle().await;
        assert_eq!(c.overlay().events().last(), Some(&notice(ASK_FAILED.zh)));
    }

    #[tokio::test]
    async fn paste_last_during_a_typed_turn_cancels_only_the_chord_recording() {
        let (core, gate) = agent_core(answer("", "Done")).gated("agent.ask");
        core.script(
            "history.latest",
            Ok(json!({"item":{"text":"Last dictation"}})),
        );
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        let typed = c.ask_typed_with("Think", Vec::new(), 3).unwrap();
        settle().await;
        run(&c, DictationDown, 0).await;
        run(&c, HotkeyEvent::PasteLast, 100).await;
        assert_eq!(c.paster().delivered(), ["Last dictation"]);
        assert_eq!(c.core().count("dictation.cancel"), 1);
        assert_eq!(c.core().count("agent.cancel"), 0);
        assert_eq!(lock(&c.typed).len(), 1);
        gate.notify_one();
        typed.await.unwrap();
    }

    #[tokio::test]
    async fn esc_cancels_a_typed_question_that_is_being_thought_about() {
        let (core, gate) = agent_core(answer("答", "太晚了")).gated("agent.ask");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = c.ask_typed("你好").unwrap();
        settle().await;
        assert_ne!(
            c.cancel().last(),
            Some(true),
            "background replies never capture Escape"
        );
        run(&c, Cancel, 10).await;
        gate.notify_one();
        turn.await.unwrap();
        assert_eq!(c.phase(), Phase::Idle);
        let id = c.core().call_params("agent.ask")["session_id"].clone();
        assert_eq!(c.core().call_params("agent.cancel")["session_id"], id);
        assert!(
            !c.overlay()
                .events()
                .iter()
                .any(|event| event.starts_with("say:"))
        );
    }

    #[tokio::test(start_paused = true)]
    async fn the_main_window_hears_a_question_open_and_close_and_may_answer_it() {
        let (c, heard) = questioning(question("c-1", 30_000));
        opt_in(&c);
        let turn = c.ask_typed("幫我複製這句話").unwrap();
        until_stage(&c, AgentStage::Asking).await;
        assert_eq!(
            *heard.lock().unwrap(),
            [QuestionNews::Open(Box::new(AskPrompt {
                member_id: Some(0),
                ..prompt("c-1", 30_000)
            }))]
        );
        assert_eq!(
            c.open_question(),
            Some(AskPrompt {
                member_id: Some(0),
                ..prompt("c-1", 30_000)
            })
        );
        c.on_confirm_in_app("c-1", true);
        turn.await.unwrap();
        assert_eq!(
            *heard.lock().unwrap(),
            [
                QuestionNews::Open(Box::new(AskPrompt {
                    member_id: Some(0),
                    ..prompt("c-1", 30_000)
                })),
                QuestionNews::Closed("c-1".to_owned())
            ]
        );
        assert_eq!(c.open_question(), None);
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": true})
        );
        assert_eq!(
            c.overlay().events().last().unwrap(),
            "say:了|已複製到剪貼簿。"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn the_open_question_says_how_long_it_has_left() {
        let (c, _heard) = questioning(question("c-1", 30_000));
        let _turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        tokio::time::advance(Duration::from_millis(12_000)).await;
        assert_eq!(c.open_question().map(|open| open.timeout_ms), Some(18_000));
    }

    #[tokio::test(start_paused = true)]
    async fn whichever_answers_first_wins_and_the_other_finds_nothing() {
        let (c, turn) = question_on_screen(30_000).await;
        c.on_confirm("c-1", false);
        c.on_confirm_in_app("c-1", true);
        turn.await.unwrap();
        assert_eq!(
            c.core().all_params("agent.confirm"),
            [json!({"id": "c-1", "approved": false})]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn an_answer_from_the_main_window_leaves_the_focus_with_it() {
        let (c, turn) = question_on_screen(30_000).await;
        *c.paster().stolen.lock().unwrap() = true;
        c.on_confirm_in_app("c-1", true);
        turn.await.unwrap();
        assert!(c.paster().refocused.lock().unwrap().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_yes_from_the_main_window_to_what_cannot_be_undone_waits_for_the_long_press_too() {
        let core = agent_core(question_of_tier("c-3", "T3", 30_000));
        core.script("agent.confirm", Ok(answer("了", "好。")));
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        c.on_confirm_in_app("c-3", true);
        settle().await;
        assert_eq!(
            c.agent_stage(),
            Some(AgentStage::Asking),
            "too early: still open"
        );
        tokio::time::advance(Duration::from_millis(agent::T3_ARMS_AFTER_MS)).await;
        c.on_confirm_in_app("c-3", true);
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-3", "approved": true})
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_question_that_runs_out_or_is_denied_by_esc_is_closed_for_the_window_too() {
        let (c, heard) = questioning(question("c-1", 5_000));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        tokio::time::advance(Duration::from_millis(5_001)).await;
        turn.await.unwrap();
        assert_eq!(
            heard.lock().unwrap().last(),
            Some(&QuestionNews::Closed("c-1".to_owned()))
        );

        let (c, heard) = questioning(question("c-2", 30_000));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        run(&c, Cancel, 2_000).await;
        turn.await.unwrap();
        assert_eq!(
            *heard.lock().unwrap(),
            [
                QuestionNews::Open(Box::new(AskPrompt {
                    member_id: Some(0),
                    ..prompt("c-2", 30_000)
                })),
                QuestionNews::Closed("c-2".to_owned())
            ]
        );
    }

    #[tokio::test]
    async fn the_main_window_hears_the_loudness_of_a_question_only() {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let sink = heard.clone();
        let c = agent(answer("答", "好"))
            .with_voice_level(Arc::new(move |level| sink.lock().unwrap().push(level)));
        c.on_level(0.5);
        run(&c, AgentDown, 0).await;
        c.on_level(0.25);
        run(&c, AgentUp, 900).await;
        c.on_level(0.75);
        assert_eq!(*heard.lock().unwrap(), [0.25]);

        let heard = Arc::new(Mutex::new(Vec::new()));
        let sink = heard.clone();
        let c = controller(FakeCore::default(), FakePaster::pasting("chrome.exe"))
            .with_voice_level(Arc::new(move |level| sink.lock().unwrap().push(level)));
        run(&c, DictationDown, 0).await;
        c.on_level(0.5);
        assert!(
            heard.lock().unwrap().is_empty(),
            "a dictation's loudness is the overlay's alone"
        );
    }

    #[tokio::test]
    async fn a_question_dropped_with_its_session_is_closed_for_the_window_too() {
        let (c, heard) = questioning(question("c-1", 30_000));
        let _turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        c.on_core_restarted();
        assert_eq!(
            heard.lock().unwrap().last(),
            Some(&QuestionNews::Closed("c-1".to_owned()))
        );
        assert_eq!(c.open_question(), None);
    }

    #[tokio::test]
    async fn the_question_is_about_the_app_in_front_when_the_key_is_released() {
        let c = controller(
            agent_core(answer("答", "好")),
            FakePaster {
                foreground: None,
                ..FakePaster::pasting("chrome.exe")
            },
        );
        ask_aloud(&c).await;
        assert_eq!(c.core().call_params("agent.ask")["target_app"], Value::Null);
        assert_eq!(
            c.core().call_params("dictation.stop")["target_app"],
            Value::Null
        );
    }

    #[tokio::test]
    async fn the_hook_hears_that_the_microphone_opens_but_never_of_a_paste() {
        let hook = Arc::new(FakeHook::default());
        let c = controller(
            agent_core(answer("答", "好")),
            FakePaster::pasting("chrome.exe"),
        )
        .with_after_paste(hook.clone());
        ask_aloud(&c).await;
        assert_eq!(*hook.0.lock().unwrap(), ["stopped"]);
    }

    #[tokio::test]
    async fn the_answer_may_be_a_refusal() {
        let c = agent(answer("否", "沒有設定金鑰。"));
        ask_aloud(&c).await;
        assert_eq!(
            c.overlay().events().last().unwrap(),
            "say:否|沒有設定金鑰。"
        );
    }

    #[tokio::test]
    async fn a_memory_written_beside_the_answer_is_told_after_it_in_one_language() {
        let mut reply = answer("答", "那就從高雄出發。");
        reply["notice"] = json!("remembered");
        let c = agent(reply);
        ask_aloud(&c).await;
        let events = c.overlay().events();
        assert_eq!(
            events[events.len() - 2..],
            ["say:答|那就從高雄出發。", "notice:《了。已記下。》"]
        );
        let c = agent(answer("了", "已記下。"));
        ask_aloud(&c).await;
        assert_eq!(c.overlay().events().last().unwrap(), "say:了|已記下。");
        assert!(
            !c.overlay()
                .events()
                .iter()
                .any(|e| e.starts_with("notice:"))
        );
    }

    #[tokio::test]
    async fn right_alt_and_space_asks_and_does_not_dictate_in_both_modes() {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                agent_core(answer("答", "好")),
                FakePaster::pasting("chrome.exe"),
            );
            if mode == DictationMode::Hold {
                run(&c, DictationDown, 0).await;
                assert_eq!(c.agent_stage(), None, "{mode:?}");
            }
            run(&c, AgentDown, 150).await;
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
            assert_eq!(c.agent_stage(), Some(AgentStage::Listening), "{mode:?}");
            let starts = c.core().all_params("dictation.start");
            let mut expected_overlay = vec!["greet"];
            if mode == DictationMode::Hold {
                assert_eq!(starts.len(), 2);
                assert!(starts[0].get("purpose").is_none());
                assert_eq!(
                    c.core().order(),
                    vec!["dictation.start", "dictation.cancel", "dictation.start"]
                );
                assert_eq!(
                    c.core().all_params("dictation.cancel"),
                    vec![json!({"session_id": starts[0]["session_id"]})]
                );
                expected_overlay.insert(0, "show:listening");
            } else {
                assert_eq!(starts.len(), 1);
                assert_eq!(c.core().order(), vec!["dictation.start"]);
            }
            let started_question = starts.last().unwrap();
            assert_eq!(started_question["purpose"], "agent", "{mode:?}");
            assert_eq!(c.overlay().events(), expected_overlay, "{mode:?}");
            assert_eq!(
                *c.overlay().greetings.lock().unwrap(),
                vec![GREETING.zh],
                "{mode:?}"
            );
            assert!(
                !c.overlay().question_open(),
                "{mode:?}: listening is not a confirmation card"
            );
            assert!(
                !c.overlay().mouse(),
                "{mode:?}: recording alone must not take the mouse"
            );
            assert_eq!(c.cancel().last(), Some(true), "{mode:?}");

            if mode == DictationMode::Hold {
                run(&c, AgentUp, 900).await;
                run(&c, DictationUp, 950).await;
            } else {
                run(&c, AgentUp, 200).await;
                assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
                run(&c, AgentDown, 3000).await;
                run(&c, AgentUp, 3100).await;
            }
            assert_eq!(c.core().count("dictation.stop"), 1, "{mode:?}");
            assert_eq!(
                c.core().call_params("dictation.stop")["session_id"],
                started_question["session_id"],
                "{mode:?}"
            );
            expected_overlay.extend(["mode:thinking", "say:答|好"]);
            assert_eq!(c.overlay().events(), expected_overlay, "{mode:?}");
            assert_eq!(c.core().count("dictation.start"), starts.len(), "{mode:?}");
            assert!(c.paster().delivered().is_empty(), "{mode:?}");
            assert!(!c.overlay().question_open(), "{mode:?}");
            assert!(!c.overlay().mouse(), "{mode:?}");
        }
    }

    #[tokio::test]
    async fn right_alt_alone_ends_a_question_in_toggle_mode_as_it_ends_a_dictation() {
        let c = controller_in(
            DictationMode::Toggle,
            agent_core(answer("答", "好")),
            FakePaster::pasting("chrome.exe"),
        );
        run(&c, AgentDown, 150).await;
        run(&c, AgentUp, 200).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
        run(&c, DictationDown, 3000).await;
        run(&c, DictationUp, 3000).await;
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(c.core().count("agent.ask"), 1);
        assert_eq!(c.overlay().events().last().unwrap(), "say:答|好");
        let starts = c.core().all_params("dictation.start");
        assert_eq!(starts.len(), 1);
        assert_eq!(starts[0]["purpose"], "agent");
        assert!(c.paster().delivered().is_empty());
    }

    #[tokio::test]
    async fn right_alt_leaves_a_question_alone_while_its_own_key_decides() {
        let c = controller_in(
            DictationMode::Toggle,
            agent_core(answer("答", "好")),
            FakePaster::pasting("chrome.exe"),
        );
        run(&c, AgentDown, 0).await;
        run(&c, DictationDown, 100).await;
        run(&c, DictationUp, 150).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
        assert_eq!(c.core().count("dictation.stop"), 0);
        run(&c, AgentUp, 200).await;
        run(&c, DictationDown, 3000).await;
        assert_eq!(
            c.core().count("dictation.stop"),
            1,
            "now it ends the question"
        );

        let c = agent(answer("答", "好"));
        run(&c, AgentDown, 0).await;
        run(&c, DictationDown, 100).await;
        run(&c, DictationUp, 150).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
        assert_eq!(c.core().count("dictation.stop"), 0);
        run(&c, AgentUp, 900).await;
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(c.core().count("dictation.start"), 1, "no dictation either");
    }

    fn silent_core() -> FakeCore {
        FakeCore::with(
            "dictation.stop",
            json!({"purpose": "agent", "text": "", "silent": true}),
        )
    }

    #[tokio::test]
    async fn the_second_quick_chord_stops_without_starting_dictation() {
        let c = controller_in(
            DictationMode::Toggle,
            silent_core(),
            FakePaster::pasting("chrome.exe"),
        );
        run(&c, AgentDown, 150).await;
        run(&c, AgentUp, 200).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
        run(&c, AgentDown, 3000).await;
        run(&c, AgentUp, 3050).await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(c.core().count("dictation.cancel"), 0);
        ends_with_notice(&c, NO_SOUND.zh);

        run(&c, AgentDown, 3100).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
        assert_eq!(c.overlay().greetings.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_fresh_quick_chord_can_start_right_after_a_standalone_alt_stop() {
        let c = controller_in(
            DictationMode::Toggle,
            silent_core(),
            FakePaster::pasting("chrome.exe"),
        );
        run(&c, AgentDown, 0).await;
        run(&c, AgentUp, 100).await;
        run(&c, DictationDown, 3000).await;
        run(&c, DictationUp, 3000).await;
        assert_eq!(c.phase(), Phase::Idle);
        run(&c, AgentDown, 3100).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
    }

    #[tokio::test]
    async fn a_question_is_greeted_in_the_interface_language_and_a_dictation_is_not() {
        for (language, line) in [
            ("zh-TW", GREETING.zh),
            ("en", GREETING.en),
            ("ja", GREETING.ja),
        ] {
            let c = agent(answer("答", "好"));
            c.language().set(language);
            ask_aloud(&c).await;
            assert_eq!(
                *c.overlay().greetings.lock().unwrap(),
                vec![line],
                "{language}"
            );
            assert_eq!(c.overlay().events()[0], "greet", "{language}");
        }

        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, DictationDown, 0).await;
        run(&c, DictationUp, 900).await;
        settle().await;
        assert!(c.overlay().greetings.lock().unwrap().is_empty());
        assert_eq!(c.overlay().events()[0], "show:listening");
    }

    #[tokio::test]
    async fn the_keys_of_the_chord_may_be_let_go_in_either_order() {
        for release in [[AgentUp, DictationUp], [DictationUp, AgentUp]] {
            let c = agent(answer("答", "好"));
            run(&c, DictationDown, 0).await;
            run(&c, AgentDown, 150).await;
            for event in release {
                run(&c, event, 900).await;
            }
            assert_eq!(
                c.overlay().events(),
                vec!["show:listening", "greet", "mode:thinking", "say:答|好"],
                "{release:?}"
            );
            assert_eq!(c.core().count("dictation.stop"), 1, "{release:?}");
        }
    }

    #[tokio::test]
    async fn the_next_dictation_after_the_chord_is_a_clean_start_in_both_modes() {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                agent_core(answer("答", "好")),
                FakePaster::pasting("chrome.exe"),
            );
            if mode == DictationMode::Hold {
                run(&c, DictationDown, 0).await;
            }
            run(&c, AgentDown, 150).await;
            if mode == DictationMode::Toggle {
                run(&c, AgentUp, 200).await;
                run(&c, AgentDown, 2000).await;
                run(&c, AgentUp, 2050).await;
            } else {
                run(&c, AgentUp, 900).await;
                run(&c, DictationUp, 950).await;
            }
            run(&c, DictationDown, 6000).await;
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
            assert_eq!(voice_stage(&c), None, "{mode:?}");
            let starts = c.core().all_params("dictation.start");
            let expected_starts = if mode == DictationMode::Toggle { 2 } else { 3 };
            assert_eq!(starts.len(), expected_starts, "{mode:?}");
            assert!(starts.last().unwrap().get("purpose").is_none(), "{mode:?}");
            run(&c, DictationUp, 6100).await;
            if mode == DictationMode::Toggle {
                run(&c, DictationDown, 9000).await;
                run(&c, DictationUp, 9100).await;
            }
            assert_eq!(c.phase(), Phase::Idle, "{mode:?}");
            assert_eq!(c.core().count("dictation.stop"), 2, "{mode:?}");
        }
    }

    #[tokio::test]
    async fn a_dictation_that_has_run_for_a_second_is_not_taken_over() {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                FakeCore::default(),
                FakePaster::pasting("notepad.exe"),
            );
            run(&c, DictationDown, 0).await;
            run(&c, AgentDown, 1000).await;
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
            assert_eq!(c.agent_stage(), None, "{mode:?}");
            assert_eq!(c.core().count("dictation.start"), 1, "{mode:?}");
            assert_eq!(c.core().count("dictation.cancel"), 0, "{mode:?}");
            run(&c, AgentUp, 1100).await;
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
            assert_eq!(c.overlay().events(), vec!["show:listening"], "{mode:?}");
        }
    }

    #[tokio::test]
    async fn a_press_just_under_a_second_after_a_held_dictation_started_takes_it_over() {
        let c = controller(FakeCore::default(), FakePaster::pasting("notepad.exe"));
        run(&c, DictationDown, 0).await;
        run(&c, AgentDown, 999).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
        assert_eq!(c.core().count("dictation.cancel"), 1);
    }

    #[tokio::test]
    async fn the_quick_chord_does_not_end_a_recent_standalone_dictation() {
        let c = controller_in(
            DictationMode::Toggle,
            FakeCore::default(),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, DictationDown, 0).await;
        run(&c, DictationUp, 0).await;
        run(&c, AgentDown, 100).await;
        run(&c, AgentUp, 150).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.agent_stage(), None);
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.core().count("dictation.stop"), 0);
        assert_eq!(c.core().count("dictation.cancel"), 0);
    }

    #[tokio::test]
    async fn the_agent_key_does_nothing_while_a_dictation_is_processed() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, DictationDown, 0).await;
        let stop = c
            .on_hotkey(DictationUp, 900)
            .expect("the stop runs in a task");
        settle().await;
        assert_eq!(c.phase(), Phase::Processing);
        run(&c, AgentDown, 1000).await;
        run(&c, AgentUp, 1100).await;
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.agent_stage(), None);
        gate.notify_one();
        stop.await.unwrap();
        assert_eq!(c.paster().delivered(), vec!["好"]);
        run(&c, AgentDown, 5000).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
    }

    #[tokio::test]
    async fn the_chord_before_the_dictation_was_started_waits_for_the_core() {
        let (core, gate) = agent_core(answer("答", "好")).gated("dictation.start");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let first = c
            .on_hotkey(DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        let second = c
            .on_hotkey(AgentDown, 100)
            .expect("the question starts in a task");
        settle().await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
        assert_eq!(
            c.core().count("dictation.cancel"),
            0,
            "the core must not see the cancel before the start's reply"
        );
        gate.notify_one();
        first.await.unwrap();
        settle().await;
        assert_eq!(
            c.core().order(),
            vec![
                "dictation.start",
                "dictation.start:reply",
                "dictation.cancel",
                "dictation.start"
            ]
        );
        gate.notify_one();
        second.await.unwrap();
        assert_eq!(c.overlay().events(), vec!["show:listening", "greet"]);
        run(&c, AgentUp, 400).await;
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(c.overlay().events().last().unwrap(), "say:答|好");
    }

    #[tokio::test]
    async fn the_failure_of_the_dictation_that_the_chord_dropped_is_not_told() {
        let (core, gate) =
            FakeCore::failing("dictation.start", RpcError::new(1004, "no microphone"))
                .gated("dictation.start");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let first = c
            .on_hotkey(DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        let second = c
            .on_hotkey(AgentDown, 100)
            .expect("the question starts in a task");
        settle().await;
        gate.notify_one();
        first.await.unwrap();
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "greet"],
            "the dropped dictation says nothing"
        );
        settle().await;
        gate.notify_one();
        second.await.unwrap();
        assert_eq!(
            c.overlay().events(),
            vec![
                "show:listening".to_owned(),
                "greet".to_owned(),
                notice(NO_MIC.zh)
            ]
        );
        assert_eq!(
            c.core().count("dictation.cancel"),
            0,
            "nothing was started, so there is nothing to cancel"
        );
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[tokio::test]
    async fn escape_after_the_chord_cancels_the_question() {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                FakeCore::default(),
                FakePaster::pasting("notepad.exe"),
            );
            let mut expected_overlay = vec!["greet", "hide"];
            if mode == DictationMode::Hold {
                run(&c, DictationDown, 0).await;
                expected_overlay.insert(0, "show:listening");
            }
            run(&c, AgentDown, 100).await;
            assert_eq!(c.agent_stage(), Some(AgentStage::Listening), "{mode:?}");
            run(&c, Cancel, 600).await;
            assert_eq!(c.phase(), Phase::Idle, "{mode:?}");
            assert_eq!(c.cancel().last(), Some(false), "{mode:?}");
            let starts = c.core().all_params("dictation.start");
            let cancels = c.core().all_params("dictation.cancel");
            assert_eq!(
                cancels.len(),
                if mode == DictationMode::Hold { 2 } else { 1 },
                "{mode:?}"
            );
            assert_eq!(
                cancels.last().unwrap()["session_id"],
                starts.last().unwrap()["session_id"],
                "{mode:?}: escape cancels the question"
            );
            assert_eq!(c.overlay().events(), expected_overlay, "{mode:?}");
            run(&c, AgentUp, 700).await;
            if mode == DictationMode::Hold {
                run(&c, DictationUp, 710).await;
            }
            assert_eq!(c.core().count("dictation.stop"), 0, "{mode:?}");
            run(&c, AgentDown, 5000).await;
            assert_eq!(c.agent_stage(), Some(AgentStage::Listening), "{mode:?}");
        }
    }

    #[tokio::test]
    async fn paste_last_leaves_a_question_that_is_listening_alone() {
        let core = FakeCore::with(
            "history.latest",
            json!({"item": {"id": 3, "text": "上一次"}}),
        );
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, AgentDown, 0).await;
        run(&c, HotkeyEvent::PasteLast, 200).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
        assert_eq!(c.core().count("dictation.cancel"), 0);
        assert_eq!(c.paster().delivered(), vec!["上一次"]);
    }

    #[tokio::test]
    async fn a_question_nobody_spoke_is_hidden_and_the_agent_is_not_asked() {
        for text in ["", "  \n "] {
            let c = controller(
                FakeCore::with("dictation.stop", transcript(text)),
                FakePaster::pasting("chrome.exe"),
            );
            ask_aloud(&c).await;
            assert_eq!(
                c.overlay().events(),
                vec!["greet", "mode:thinking", "hide"],
                "{text:?}"
            );
            assert_eq!(c.core().count("agent.ask"), 0, "{text:?}");
            assert_eq!(c.phase(), Phase::Idle, "{text:?}");
            assert_eq!(c.cancel().last(), Some(false), "{text:?}");
        }
    }

    #[tokio::test]
    async fn a_silent_microphone_is_told_like_it_is_for_a_dictation() {
        let c = controller(
            FakeCore::with(
                "dictation.stop",
                json!({"purpose": "agent", "text": "", "silent": true}),
            ),
            FakePaster::pasting("chrome.exe"),
        );
        ask_aloud(&c).await;
        ends_with_notice(&c, NO_SOUND.zh);
        assert_eq!(c.core().count("agent.ask"), 0);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn a_failed_start_of_a_question_is_told_like_a_dictation_start() {
        let c = controller(
            FakeCore::failing("dictation.start", RpcError::new(1004, "no microphone")),
            FakePaster::pasting("chrome.exe"),
        );
        run(&c, AgentDown, 0).await;
        assert_eq!(
            c.overlay().events(),
            vec!["greet".to_owned(), notice(NO_MIC.zh)]
        );
        assert_eq!(c.core().call_params("dictation.start")["purpose"], "agent");
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        run(&c, AgentUp, 100).await;
        assert_eq!(c.core().count("dictation.stop"), 0);
    }

    #[tokio::test]
    async fn a_busy_core_gets_the_recovery_cancel_for_a_question_too() {
        let c = controller(
            FakeCore::failing("dictation.start", RpcError::new(1003, "busy")),
            FakePaster::pasting("chrome.exe"),
        );
        run(&c, AgentDown, 0).await;
        assert_eq!(c.core().call_params("dictation.cancel"), json!({}));
        assert_eq!(c.overlay().events(), vec!["greet", "hide"]);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn a_failed_stop_of_a_question_is_told_like_a_dictation_stop() {
        let c = controller(
            FakeCore::failing("dictation.stop", RpcError::new(1004, "no microphone")),
            FakePaster::pasting("chrome.exe"),
        );
        ask_aloud(&c).await;
        ends_with_notice(&c, NO_MIC.zh);
        assert_eq!(c.core().count("agent.ask"), 0);

        let c = controller(
            FakeCore::failing("dictation.stop", RpcError::new(-32603, "internal error")),
            FakePaster::pasting("chrome.exe"),
        );
        ask_aloud(&c).await;
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
    }

    #[tokio::test]
    async fn an_agent_that_fails_is_told_as_unable_to_answer_and_never_as_an_error() {
        for err in [
            RpcError::new(-32603, "internal error: secret details"),
            RpcError::new(1001, "not configured"),
        ] {
            let core = agent_core(answer("答", "好"));
            core.script("agent.ask", Err(err.clone()));
            let c = controller(core, FakePaster::pasting("chrome.exe"));
            ask_aloud(&c).await;
            ends_with_notice(&c, ASK_FAILED.zh);
            assert!(
                !c.overlay().events().iter().any(|e| e.contains("secret")),
                "the shell never shows raw errors"
            );
            assert_eq!(c.phase(), Phase::Idle, "{err}");
            assert_eq!(c.cancel().last(), Some(false), "{err}");
        }
    }

    #[tokio::test]
    async fn an_agent_that_does_not_answer_in_time_is_told_to_stop() {
        let core = agent_core(answer("答", "好"));
        core.script("agent.ask", Err(RpcError::new(TIMEOUT, "timed out")));
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        ask_aloud(&c).await;
        settle().await;
        ends_with_notice(&c, ASK_FAILED.zh);
        assert_eq!(
            c.core().call_params("agent.cancel"),
            json!({"session_id": session_of(&c)})
        );
    }

    #[tokio::test]
    async fn a_core_that_exits_during_a_question_is_reported_once() {
        for (second, expected) in [(false, CORE_DOWN.zh), (true, ASK_FAILED.zh)] {
            let core = agent_core(answer("答", "好"));
            core.script(
                "agent.ask",
                Err(RpcError::new(CORE_EXITED, "the core exited")),
            );
            let c = controller(core, FakePaster::pasting("chrome.exe"));
            if second {
                lock(&c.state).down_noticed = true;
            }
            ask_aloud(&c).await;
            ends_with_notice(&c, expected);
        }
    }

    #[tokio::test]
    async fn a_reply_that_cannot_be_shown_is_told_as_unable_to_answer() {
        for reply in [
            json!({}),
            json!({"status": "done"}),
            json!({"status": "done", "prefix": "", "text": "x"}),
            json!({"status": "weird"}),
            json!({"status": "confirm"}),
        ] {
            let c = agent(reply.clone());
            ask_aloud(&c).await;
            ends_with_notice(&c, ASK_FAILED.zh);
            assert_eq!(c.core().count("agent.confirm"), 0, "{reply}");
            assert_eq!(c.phase(), Phase::Idle, "{reply}");
        }
    }

    #[tokio::test]
    async fn a_question_that_cannot_be_shown_is_denied_instead_of_left_to_expire() {
        let mut broken = question("c-5", 30_000);
        broken["confirm"].as_object_mut().unwrap().remove("yes");
        let c = agent(broken);
        ask_aloud(&c).await;
        settle().await;
        ends_with_notice(&c, ASK_FAILED.zh);
        assert_eq!(
            c.core().all_params("agent.confirm"),
            vec![json!({"id": "c-5", "approved": false})]
        );
    }

    fn log_call(rest: &str) -> &str {
        let (mut depth, mut in_string, mut escaped) = (0i32, false, false);
        for (at, c) in rest.char_indices() {
            if in_string {
                match (escaped, c) {
                    (true, _) => escaped = false,
                    (false, '\\') => escaped = true,
                    (false, '"') => in_string = false,
                    _ => {}
                }
                continue;
            }
            match c {
                '"' => in_string = true,
                '(' => depth += 1,
                ')' if depth > 0 => {
                    depth -= 1;
                    if depth == 0 {
                        return &rest[..=at];
                    }
                }
                _ => {}
            }
        }
        rest
    }

    #[test]
    fn the_log_never_gets_the_words_of_a_question_or_an_answer() {
        let source = include_str!("dictation.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]").next().unwrap();
        let mut calls = 0;
        for rest in production.split("log::").skip(1) {
            let call = log_call(rest);
            calls += 1;
            for words in [
                "question",
                "text",
                "prefix",
                "transcript",
                "reply",
                "answer",
                "prompt",
                "value",
            ] {
                assert!(
                    !call.contains(&format!("{{{words}")) && !call.contains(&format!(", {words}")),
                    "log::{call}"
                );
            }
        }
        assert!(calls > 20, "the scan found only {calls} log calls");
    }

    #[tokio::test]
    async fn the_question_is_on_screen_and_a_click_on_yes_confirms() {
        let (c, turn) = question_on_screen(30_000).await;
        assert_eq!(
            c.overlay().events(),
            vec![
                "greet".to_owned(),
                "mode:thinking".to_owned(),
                asked("c-1", 30_000)
            ]
        );
        assert_eq!(c.agent_stage(), Some(AgentStage::Asking));
        assert_eq!(c.phase(), Phase::Idle, "the question is a turn of its own");
        assert_eq!(
            c.cancel().last(),
            Some(false),
            "a confirmation never captures global Escape"
        );
        assert_eq!(c.core().count("agent.confirm"), 0);

        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": true})
        );
        assert_eq!(c.overlay().events()[3..], ["say:了|已複製到剪貼簿。"]);
        assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
        assert!(c.paster().delivered().is_empty());
    }

    #[tokio::test]
    async fn a_click_on_no_denies() {
        let (c, turn) = question_on_screen(30_000).await;
        c.on_confirm("c-1", false);
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": false})
        );
        assert_eq!(
            c.overlay().events().last().unwrap(),
            "say:了|已複製到剪貼簿。"
        );
    }

    #[tokio::test]
    async fn edited_member_and_group_drafts_cross_the_confirmation_boundary_once() {
        let (c, turn) = question_on_screen(30_000).await;
        let drafts = vec![json!({"id": "draft-1", "name": "Research", "group": "Studio"})];
        let groups = vec![json!({"id": "group-1", "name": "Studio", "group_id": null})];
        c.on_answer_with_drafts(Confirmation {
            id: "c-1".into(),
            approved: true,
            always: false,
            in_app: true,
            drafts: Some(drafts.clone()),
            groups: Some(groups.clone()),
        });
        c.on_answer_with_drafts(Confirmation {
            id: "c-1".into(),
            approved: true,
            always: false,
            in_app: true,
            drafts: Some(vec![]),
            groups: Some(vec![]),
        });
        turn.await.unwrap();
        assert_eq!(
            c.core().all_params("agent.confirm"),
            vec![json!({
                "id": "c-1", "approved": true, "drafts": drafts, "groups": groups
            })]
        );
    }

    #[tokio::test]
    async fn escape_denies_the_question_and_the_reply_is_shown() {
        let (c, turn) = question_on_screen(30_000).await;
        assert!(
            c.on_hotkey(Cancel, 5000).is_none(),
            "Esc is the answer here, not a cancel to wait for"
        );
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": false})
        );
        assert_eq!(
            c.overlay().events()[3..],
            ["say:了|已複製到剪貼簿。"],
            "no hide: the session goes on to the reply"
        );
        assert_eq!(c.core().count("agent.cancel"), 0);
        assert_eq!(c.core().count("dictation.cancel"), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn a_question_nobody_answers_is_denied_when_its_time_is_up() {
        let (c, turn) = question_on_screen(5_000).await;
        assert_eq!(c.overlay().events().last().unwrap(), &asked("c-1", 5_000));
        tokio::time::advance(Duration::from_millis(4_999)).await;
        settle().await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Asking));
        assert_eq!(c.core().count("agent.confirm"), 0);
        tokio::time::advance(Duration::from_millis(1)).await;
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": false})
        );
        assert_eq!(c.overlay().events()[3..], ["say:了|已複製到剪貼簿。"]);
        c.on_confirm("c-1", true);
        settle().await;
        assert_eq!(c.core().count("agent.confirm"), 1);
    }

    #[tokio::test]
    async fn only_the_first_answer_counts() {
        let (c, turn) = question_on_screen(30_000).await;
        c.on_confirm("c-1", false);
        c.on_confirm("c-1", true);
        assert!(c.on_hotkey(Cancel, 5000).is_none());
        turn.await.unwrap();
        assert_eq!(
            c.core().all_params("agent.confirm"),
            vec![json!({"id": "c-1", "approved": false})]
        );
    }

    #[tokio::test]
    async fn an_answer_to_another_question_is_dropped() {
        let (c, turn) = question_on_screen(30_000).await;
        c.on_confirm("c-9", true);
        c.on_confirm("", true);
        settle().await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Asking));
        assert_eq!(c.core().count("agent.confirm"), 0);
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": true})
        );
    }

    #[tokio::test]
    async fn an_answer_with_no_question_open_is_dropped() {
        let c = agent(answer("答", "好"));
        c.on_confirm("c-1", true);
        ask_aloud(&c).await;
        c.on_confirm("c-1", true);
        settle().await;
        assert_eq!(c.core().count("agent.confirm"), 0);
        assert_eq!(c.overlay().events().len(), 3);
    }

    #[tokio::test]
    async fn the_time_of_a_question_is_the_cores_within_reason() {
        for (named, shown) in [
            (json!(5_000), 5_000),
            (json!(null), 600_000),
            (json!(10_000_000), 600_000),
        ] {
            let mut reply = question("c-1", 1);
            reply["confirm"]["timeout_ms"] = named.clone();
            let core = agent_core(reply);
            let c = controller(core, FakePaster::pasting("chrome.exe"));
            let turn = start_turn(&c).await;
            until_stage(&c, AgentStage::Asking).await;
            assert_eq!(
                c.overlay().events().last().unwrap(),
                &asked("c-1", shown),
                "{named}"
            );
            c.on_confirm("c-1", false);
            turn.await.unwrap();
        }
    }

    #[tokio::test]
    async fn the_agent_key_and_paste_last_do_nothing_while_a_question_is_asked() {
        let core = agent_core(question("c-1", 30_000));
        core.script("agent.confirm", Ok(answer("了", "已複製到剪貼簿。")));
        core.script(
            "history.latest",
            Ok(json!({"item": {"id": 3, "text": "上一次"}})),
        );
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        run(&c, AgentDown, 6000).await;
        run(&c, AgentUp, 6100).await;
        run(&c, HotkeyEvent::PasteLast, 6400).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Asking));
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.core().count("history.latest"), 0, "paste-last waits too");
        assert!(c.paster().delivered().is_empty());
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(c.core().count("agent.confirm"), 1);
    }

    #[tokio::test]
    async fn an_answer_that_is_a_new_question_is_asked_in_turn() {
        let core = agent_core(question("c-1", 30_000));
        core.script_each(
            "agent.confirm",
            vec![question("c-2", 30_000), answer("了", "已取消。")],
        );
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        c.on_confirm("c-1", true);
        for _ in 0..200 {
            if c.open_question().is_some_and(|q| q.id == "c-2") {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert!(c.overlay().events().contains(&asked("c-2", 30_000)));
        c.on_confirm("c-2", false);
        turn.await.unwrap();
        assert_eq!(
            c.core().all_params("agent.confirm"),
            vec![
                json!({"id": "c-1", "approved": true}),
                json!({"id": "c-2", "approved": false})
            ]
        );
        assert_eq!(c.overlay().events().last().unwrap(), "say:了|已取消。");
    }

    #[tokio::test]
    async fn a_confirmation_that_fails_is_told_as_unable_to_answer() {
        let core = agent_core(question("c-1", 30_000));
        core.script(
            "agent.confirm",
            Err(RpcError::new(-32603, "internal error")),
        );
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        ends_with_notice(&c, ASK_FAILED.zh);
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[tokio::test]
    async fn the_core_restarting_during_a_question_drops_it() {
        let (c, turn) = question_on_screen(30_000).await;
        c.on_core_restarted();
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(c.core().count("agent.confirm"), 0, "the old core is gone");
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
    }

    #[tokio::test]
    async fn escape_while_a_question_is_listening_cancels_it_in_the_core() {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                FakeCore::default(),
                FakePaster::pasting("notepad.exe"),
            );
            run(&c, AgentDown, 0).await;
            run(&c, Cancel, 500).await;
            assert_eq!(
                c.core().call_params("dictation.cancel"),
                json!({"session_id": session_of(&c)}),
                "{mode:?}"
            );
            assert_eq!(c.overlay().events(), vec!["greet", "hide"], "{mode:?}");
            assert_eq!(c.phase(), Phase::Idle, "{mode:?}");
            assert_eq!(c.cancel().last(), Some(false), "{mode:?}");
            run(&c, AgentUp, 600).await;
            assert_eq!(c.core().count("dictation.stop"), 0, "{mode:?}");
            run(&c, AgentDown, 4000).await;
            assert_eq!(c.core().count("dictation.start"), 2, "{mode:?}");
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
        }
    }

    #[tokio::test]
    async fn escape_while_the_speech_is_transcribed_cancels_it_in_the_core() {
        let (core, gate) = agent_core(answer("答", "太晚了")).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        settle().await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Transcribing));
        run(&c, Cancel, 1200).await;
        assert_eq!(
            c.core().call_params("dictation.cancel"),
            json!({"session_id": session_of(&c)})
        );
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        assert_eq!(c.phase(), Phase::Idle);
        let after_cancel = c.overlay().events();
        gate.notify_one();
        turn.await.unwrap();
        assert_eq!(
            c.core().count("agent.ask"),
            0,
            "a late transcript asks nothing"
        );
        assert_eq!(c.overlay().events(), after_cancel);
    }

    #[tokio::test]
    async fn escape_while_the_agent_thinks_cancels_it_and_drops_the_late_answer() {
        let (core, gate) = agent_core(answer("答", "太晚了")).gated("agent.ask");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Thinking).await;
        run(&c, Cancel, 1200).await;
        assert_eq!(
            c.core().call_params("agent.cancel"),
            json!({"session_id": session_of(&c)})
        );
        assert_eq!(
            c.core().count("dictation.cancel"),
            0,
            "the speech is long over"
        );
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        let after_cancel = c.overlay().events();
        gate.notify_one();
        turn.await.unwrap();
        assert_eq!(c.overlay().events(), after_cancel, "no late answer");
    }

    #[tokio::test]
    async fn a_question_that_arrives_after_escape_is_denied_unseen() {
        let (core, gate) = agent_core(question("c-1", 30_000)).gated("agent.ask");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Thinking).await;
        run(&c, Cancel, 1200).await;
        gate.notify_one();
        turn.await.unwrap();
        settle().await;
        assert_eq!(
            c.core().all_params("agent.confirm"),
            vec![json!({"id": "c-1", "approved": false})]
        );
        assert!(!c.overlay().events().contains(&asked("c-1", 30_000)));
    }

    fn app_question(id: &str) -> Value {
        json!({
            "status": "confirm",
            "turn_id": 2,
            "confirm": {
                "id": id, "tier": "T2", "prefix": "問", "text": "是否允許操作「Calculator」？",
                "yes": "允許一次", "no": "不要", "always": "一律允許", "timeout_ms": 30_000,
            },
        })
    }

    #[tokio::test]
    async fn a_turn_may_ask_again_after_a_yes_and_the_third_answer_is_sent() {
        let core = agent_core(app_question("c-1"));
        core.script_each(
            "agent.confirm",
            vec![question("c-2", 30_000), answer("告", "已按下「七」。")],
        );
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        let shown = c.open_question().expect("the question is open");
        assert_eq!(shown.always.as_deref(), Some("一律允許"));
        c.on_answer("c-1", true, true, false);
        for _ in 0..200 {
            if c.open_question().is_some_and(|q| q.id == "c-2") {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert_eq!(c.open_question().map(|q| q.id), Some("c-2".to_owned()));
        c.on_answer("c-2", true, true, false);
        turn.await.unwrap();
        assert_eq!(
            c.core().all_params("agent.confirm"),
            vec![
                json!({"id": "c-1", "approved": true, "always": true}),
                json!({"id": "c-2", "approved": true}),
            ]
        );
        assert_eq!(
            c.overlay().events().last().unwrap(),
            "say:告|已按下「七」。"
        );
    }

    #[tokio::test]
    async fn a_no_is_never_sent_as_always() {
        let core = agent_core(app_question("c-1"));
        core.script("agent.confirm", Ok(answer("了", "已取消。")));
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        c.on_answer("c-1", false, true, false);
        turn.await.unwrap();
        assert_eq!(
            c.core().all_params("agent.confirm"),
            vec![json!({"id": "c-1", "approved": false})]
        );
    }

    #[tokio::test]
    async fn a_core_that_asks_on_and_on_has_its_last_question_denied() {
        let core = agent_core(question("q-0", 30_000));
        core.script_each(
            "agent.confirm",
            (1..=MAX_QUESTIONS_IN_A_TURN)
                .map(|n| question(&format!("q-{n}"), 30_000))
                .collect(),
        );
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        for n in 0..MAX_QUESTIONS_IN_A_TURN {
            let id = format!("q-{n}");
            for _ in 0..400 {
                if c.open_question().is_some_and(|q| q.id == id) {
                    break;
                }
                tokio::task::yield_now().await;
            }
            assert_eq!(c.open_question().map(|q| q.id), Some(id.clone()));
            c.on_confirm(&id, true);
        }
        turn.await.unwrap();
        let last = format!("q-{MAX_QUESTIONS_IN_A_TURN}");
        assert!(
            c.core()
                .all_params("agent.confirm")
                .contains(&json!({"id": last, "approved": false}))
        );
        assert!(c.open_question().is_none());
    }

    #[tokio::test]
    async fn escape_while_the_answer_to_a_confirmation_is_awaited_drops_it() {
        let core = agent_core(question("c-1", 30_000));
        core.script("agent.confirm", Ok(answer("了", "太晚了")));
        let (core, gate) = core.gated("agent.confirm");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        c.on_confirm("c-1", true);
        until_stage(&c, AgentStage::Confirming).await;
        run(&c, Cancel, 6000).await;
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.core().count("agent.cancel"), 1);
        assert_eq!(c.core().count("dictation.cancel"), 0);
        let after_cancel = c.overlay().events();
        gate.notify_one();
        turn.await.unwrap();
        assert_eq!(c.overlay().events(), after_cancel, "no late reply");
    }

    #[tokio::test(start_paused = true)]
    async fn escape_dismisses_an_answer_that_is_on_screen() {
        let c = agent(answer("答", "好"));
        ask_aloud(&c).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
        run(&c, Cancel, 1500).await;
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
        assert_eq!(
            c.core().count("agent.cancel"),
            0,
            "nothing is left to cancel"
        );
        assert_eq!(c.core().count("dictation.cancel"), 0);
        let events = c.overlay().events();
        tokio::time::advance(Duration::from_secs(30)).await;
        settle().await;
        assert_eq!(c.overlay().events(), events);
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[tokio::test]
    async fn escape_with_nothing_on_screen_still_does_nothing() {
        let c = agent(answer("答", "好"));
        run(&c, Cancel, 0).await;
        assert!(c.overlay().events().is_empty());
        assert_eq!(c.core().count("agent.cancel"), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_question_replaces_an_answer_that_is_on_screen() {
        let c = agent(answer("答", "好"));
        ask_aloud(&c).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
        run(&c, AgentDown, 5_000).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
        assert_eq!(c.cancel().last(), Some(true));
        assert_eq!(
            c.overlay().events()[3..],
            ["greet"],
            "the new emblem replaces the answer; nothing is hidden in between"
        );
        tokio::time::advance(Duration::from_secs(30)).await;
        settle().await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.cancel().last(), Some(true));
    }

    #[tokio::test(start_paused = true)]
    async fn a_dictation_replaces_an_answer_that_is_on_screen() {
        let c = agent(answer("答", "好"));
        ask_aloud(&c).await;
        run(&c, DictationDown, 5_000).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(voice_stage(&c), None);
        assert_eq!(c.cancel().last(), Some(true));
        let starts = c.core().all_params("dictation.start");
        assert!(
            starts[1].get("purpose").is_none(),
            "a dictation, not a question"
        );
        tokio::time::advance(Duration::from_secs(30)).await;
        settle().await;
        assert_eq!(c.phase(), Phase::Recording);
        run(&c, DictationUp, 5_050).await;
        assert_eq!(c.paster().delivered(), vec!["幫我複製這句話"]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_core_restarting_leaves_an_answer_on_screen_alone() {
        let c = agent(answer("答", "好"));
        ask_aloud(&c).await;
        let events = c.overlay().events();
        c.on_core_restarted();
        assert_eq!(
            c.overlay().events(),
            events,
            "the answer is not the core's to take back"
        );
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[tokio::test]
    async fn the_progress_of_a_dictation_is_not_shown_for_a_question() {
        let (core, gate) = agent_core(answer("答", "好")).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        settle().await;
        let id = session_of(&c);
        c.on_progress(&progress_params(&id, "transcribing", 1, 3));
        assert!(c.overlay().progress().is_empty());
        gate.notify_one();
        turn.await.unwrap();
        assert!(c.overlay().progress().is_empty());
    }

    #[tokio::test]
    async fn the_loudness_reaches_the_overlay_while_a_question_is_listening() {
        let c = agent(answer("答", "好"));
        c.on_level(0.5);
        run(&c, AgentDown, 0).await;
        c.on_level(0.25);
        run(&c, AgentUp, 900).await;
        c.on_level(0.75);
        assert_eq!(
            c.overlay().events(),
            vec!["greet", "level:0.25", "mode:thinking", "say:答|好"]
        );
    }

    #[tokio::test]
    async fn the_cancel_switch_follows_a_question_under_the_state_lock() {
        let core = agent_core(question("c-1", 30_000));
        core.script("agent.confirm", Ok(answer("了", "已複製到剪貼簿。")));
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        *c.cancel().probe.lock().unwrap() = Some(c.state.clone());
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        run(&c, Cancel, 5000).await;
        run(&c, DictationDown, 9000).await;
        run(&c, AgentDown, 9100).await;
        run(&c, Cancel, 9500).await;
        let sets = c.cancel().sets();
        assert_eq!(
            sets.iter().map(|(on, _)| *on).collect::<Vec<_>>(),
            vec![true, false, false, false, true, true, false]
        );
        assert_eq!(
            sets.iter().map(|(_, held)| *held).collect::<Vec<_>>(),
            vec![true, true, true, false, true, true, true],
            "{sets:?}"
        );
    }

    #[tokio::test]
    async fn a_question_with_a_confirmation_makes_these_overlay_calls_in_order() {
        let (c, turn) = question_on_screen(30_000).await;
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(
            c.overlay().timeline(),
            vec![
                "greet".to_owned(),
                "mode:thinking".to_owned(),
                asked("c-1", 30_000),
                "say:了|已複製到剪貼簿。".to_owned(),
            ]
        );
    }

    #[tokio::test]
    async fn a_click_leaves_the_question_open_until_the_reply_is_shown() {
        let (c, turn, gate) = gated_question_on_screen(30_000).await;
        assert!(c.overlay().question_open());
        assert!(
            !c.overlay().mouse(),
            "opening a question alone must not take the mouse"
        );
        c.on_confirm("c-1", true);
        until_stage(&c, AgentStage::Confirming).await;
        assert!(
            c.overlay().question_open(),
            "the question must stay drawn while its reply is pending"
        );
        assert!(!c.overlay().mouse());
        gate.notify_one();
        turn.await.unwrap();
        assert_eq!(
            c.overlay().events().last().unwrap(),
            "say:了|已複製到剪貼簿。"
        );
        assert!(
            !c.overlay().question_open(),
            "the reply replaces the question"
        );
        assert!(!c.overlay().mouse());
    }

    #[tokio::test]
    async fn escape_leaves_the_question_open_until_the_reply_is_shown() {
        let (c, turn, gate) = gated_question_on_screen(30_000).await;
        assert!(c.overlay().question_open());
        assert!(!c.overlay().mouse());
        assert!(c.on_hotkey(Cancel, 5000).is_none());
        until_stage(&c, AgentStage::Confirming).await;
        assert!(
            c.overlay().question_open(),
            "Escape waits for the reply before replacing the question"
        );
        assert!(!c.overlay().mouse());
        gate.notify_one();
        turn.await.unwrap();
        assert_eq!(
            c.overlay().events().last().unwrap(),
            "say:了|已複製到剪貼簿。"
        );
        assert!(!c.overlay().question_open());
        assert!(!c.overlay().mouse());
    }

    #[tokio::test(start_paused = true)]
    async fn the_clock_leaves_the_question_open_until_the_reply_is_shown() {
        let (c, turn, gate) = gated_question_on_screen(5_000).await;
        assert!(c.overlay().question_open());
        assert!(!c.overlay().mouse());
        tokio::time::advance(Duration::from_millis(5_000)).await;
        until_stage(&c, AgentStage::Confirming).await;
        assert!(
            c.overlay().question_open(),
            "timeout waits for the reply before replacing the question"
        );
        assert!(!c.overlay().mouse());
        gate.notify_one();
        turn.await.unwrap();
        assert_eq!(
            c.overlay().events().last().unwrap(),
            "say:了|已複製到剪貼簿。"
        );
        assert!(!c.overlay().question_open());
        assert!(!c.overlay().mouse());
    }

    #[tokio::test]
    async fn whatever_ends_a_question_closes_it_without_taking_the_mouse() {
        let (c, turn, gate) = gated_question_on_screen(30_000).await;
        assert!(c.overlay().question_open());
        assert!(!c.overlay().mouse());
        c.on_confirm("c-1", true);
        until_stage(&c, AgentStage::Confirming).await;
        assert!(c.overlay().question_open());
        assert!(!c.overlay().mouse());
        run(&c, Cancel, 6000).await;
        assert!(!c.overlay().question_open());
        assert!(!c.overlay().mouse());
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        let after_cancel = c.overlay().events();
        gate.notify_one();
        turn.await.unwrap();
        assert_eq!(
            c.overlay().events(),
            after_cancel,
            "no late reply after cancellation"
        );
        assert!(!c.overlay().question_open());
        assert!(!c.overlay().mouse());

        let (c, turn) = question_on_screen(30_000).await;
        assert!(c.overlay().question_open());
        assert!(!c.overlay().mouse());
        c.on_core_restarted();
        turn.await.unwrap();
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        assert!(!c.overlay().question_open());
        assert!(!c.overlay().mouse());

        let core = agent_core(question("c-1", 30_000));
        core.script(
            "agent.confirm",
            Err(RpcError::new(-32603, "internal error")),
        );
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        assert!(c.overlay().question_open());
        assert!(!c.overlay().mouse());
        c.on_confirm("c-1", false);
        turn.await.unwrap();
        ends_with_notice(&c, ASK_FAILED.zh);
        assert!(!c.overlay().question_open());
        assert!(!c.overlay().mouse());
    }

    #[tokio::test]
    async fn paste_last_does_nothing_while_a_question_is_asked() {
        let core = agent_core(question("c-1", 30_000));
        core.script("agent.confirm", Ok(answer("了", "已複製到剪貼簿。")));
        core.script(
            "history.latest",
            Ok(json!({"item": {"id": 3, "text": "上一次"}})),
        );
        let c = controller(
            core,
            FakePaster::copying("powershell.exe", CopyReason::Elevated),
        );
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        assert!(c.overlay().question_open());
        assert!(!c.overlay().mouse());
        assert!(c.on_hotkey(HotkeyEvent::PasteLast, 6000).is_none());
        settle().await;
        assert!(c.paster().delivered().is_empty());
        assert!(
            !c.overlay()
                .events()
                .iter()
                .any(|e| e.starts_with("notice:")),
            "{:?}",
            c.overlay().events()
        );
        assert!(
            c.overlay().question_open(),
            "PasteLast must not replace the question with a notice"
        );
        assert!(!c.overlay().mouse());
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(
            c.overlay().events().last().unwrap(),
            "say:了|已複製到剪貼簿。"
        );
        assert!(!c.overlay().question_open());
        assert!(!c.overlay().mouse());
    }

    #[tokio::test(start_paused = true)]
    async fn a_yes_to_a_t3_question_waits_for_the_long_press() {
        let core = agent_core(question_of_tier("c-1", "T3", 30_000));
        core.script("agent.confirm", Ok(answer("了", "已刪除。")));
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        c.on_confirm("c-1", true);
        settle().await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Asking));
        assert_eq!(c.core().count("agent.confirm"), 0);
        tokio::time::advance(Duration::from_millis(agent::T3_ARMS_AFTER_MS - 1)).await;
        c.on_confirm("c-1", true);
        settle().await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Asking));
        assert_eq!(c.core().count("agent.confirm"), 0);
        tokio::time::advance(Duration::from_millis(1)).await;
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": true})
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_no_is_never_held_back_and_neither_is_a_yes_to_a_t2_question() {
        let core = agent_core(question_of_tier("c-1", "T3", 30_000));
        core.script("agent.confirm", Ok(answer("了", "好")));
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        c.on_confirm("c-1", false);
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": false})
        );
        let (c, turn) = question_on_screen(30_000).await;
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": true})
        );
    }

    #[tokio::test(start_paused = true)]
    async fn escape_and_the_clock_deny_a_t3_question_whenever_they_come() {
        for escape in [true, false] {
            let core = agent_core(question_of_tier("c-1", "T3", 5_000));
            core.script("agent.confirm", Ok(answer("了", "好")));
            let c = controller(core, FakePaster::pasting("chrome.exe"));
            let turn = start_turn(&c).await;
            until_stage(&c, AgentStage::Asking).await;
            if escape {
                assert!(c.on_hotkey(Cancel, 5000).is_none());
            } else {
                tokio::time::advance(Duration::from_millis(5_000)).await;
            }
            turn.await.unwrap();
            assert_eq!(
                c.core().call_params("agent.confirm"),
                json!({"id": "c-1", "approved": false}),
                "escape: {escape}"
            );
        }
    }

    #[tokio::test]
    async fn a_paste_last_during_an_answer_on_screen_is_watched_for_corrections() {
        let hook = Arc::new(FakeHook::default());
        let core = agent_core(answer("答", "好"));
        core.script("history.latest", Ok(json!({"item": {"text": "hello"}})));
        let c = controller(core, FakePaster::pasting("notepad.exe")).with_after_paste(hook.clone());
        ask_aloud(&c).await;
        run(&c, HotkeyEvent::PasteLast, 5000).await;
        assert_eq!(
            *hook.0.lock().unwrap(),
            ["stopped", "stopped", "pasted:hello:notepad.exe"]
        );
    }

    #[tokio::test]
    async fn escape_before_the_question_was_started_opens_no_microphone_for_it() {
        let (core, gate) = FakeCore::default().gated("dictation.start");
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let first = c
            .on_hotkey(DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        let second = c
            .on_hotkey(AgentDown, 100)
            .expect("the question starts in a task");
        settle().await;
        let esc = c.on_hotkey(Cancel, 200).expect("the cancel runs in a task");
        gate.notify_one();
        first.await.unwrap();
        second.await.unwrap();
        esc.await.unwrap();
        assert_eq!(
            c.core().count("dictation.start"),
            1,
            "the question never reached the core"
        );
        assert_eq!(
            c.core().count("dictation.cancel"),
            1,
            "only the dictation was cancelled"
        );
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "greet", "hide"]
        );
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.cancel().last(), Some(false));
    }

    #[derive(Default)]
    struct FakeMedia(Mutex<Vec<&'static str>>);

    impl FakeMedia {
        fn seen(&self) -> Vec<&'static str> {
            self.0.lock().unwrap().clone()
        }
    }

    impl MediaPauser for FakeMedia {
        fn pause(&self) {
            self.0.lock().unwrap().push("pause");
        }
        fn resume(&self) {
            self.0.lock().unwrap().push("resume");
        }
    }

    fn pausing(c: Ctl) -> (Ctl, Arc<FakeMedia>) {
        let media = Arc::new(FakeMedia::default());
        let c = c.with_media(media.clone());
        (c, media)
    }

    fn end_dictation(c: &Ctl, mode: DictationMode, at: u64) -> Option<JoinHandle<()>> {
        if mode == DictationMode::Hold {
            return c.on_hotkey(DictationUp, at);
        }
        drop(c.on_hotkey(DictationUp, at - 1));
        c.on_hotkey(DictationDown, at)
    }

    fn end_question(c: &Ctl, mode: DictationMode, at: u64) -> Option<JoinHandle<()>> {
        if mode == DictationMode::Hold {
            return c.on_hotkey(AgentUp, at);
        }
        drop(c.on_hotkey(AgentUp, at - 1));
        c.on_hotkey(AgentDown, at)
    }

    #[tokio::test]
    async fn a_dictation_pauses_the_media_when_it_starts_and_resumes_it_when_the_recording_ends() {
        for mode in BOTH_MODES {
            let (core, gate) =
                FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.stop");
            let (c, media) = pausing(controller_in(
                mode,
                core,
                FakePaster::pasting("notepad.exe"),
            ));
            assert!(media.seen().is_empty(), "{mode:?}");
            run(&c, DictationDown, 0).await;
            assert_eq!(media.seen(), ["pause"], "{mode:?}");
            let stop = end_dictation(&c, mode, 900).expect("the stop runs in a task");
            settle().await;
            assert_eq!(c.phase(), Phase::Processing, "{mode:?}");
            assert_eq!(media.seen(), ["pause", "resume"], "{mode:?}");
            gate.notify_one();
            stop.await.unwrap();
            assert_eq!(c.paster().delivered(), vec!["好"], "{mode:?}");
            assert_eq!(
                media.seen(),
                ["pause", "resume"],
                "{mode:?}: the end of the dictation has nothing more to resume"
            );
        }
    }

    #[tokio::test]
    async fn a_question_pauses_the_media_when_it_starts_and_resumes_it_when_the_recording_ends() {
        for mode in BOTH_MODES {
            let (c, media) = pausing(controller_in(
                mode,
                agent_core(answer("答", "好")),
                FakePaster::pasting("chrome.exe"),
            ));
            run(&c, AgentDown, 0).await;
            assert_eq!(media.seen(), ["pause"], "{mode:?}");
            assert_eq!(c.agent_stage(), Some(AgentStage::Listening), "{mode:?}");
            let stop = end_question(&c, mode, 900).expect("the turn runs in a task");
            stop.await.unwrap();
            assert_eq!(c.agent_stage(), Some(AgentStage::Speaking), "{mode:?}");
            assert_eq!(
                media.seen(),
                ["pause", "resume"],
                "{mode:?}: the answer on screen resumes nothing more"
            );
        }
    }

    #[tokio::test]
    async fn the_media_is_not_held_for_the_thinking_and_the_asking_of_a_question() {
        let core = agent_core(question("c-1", 30_000));
        core.script("agent.confirm", Ok(answer("了", "已複製到剪貼簿。")));
        let (c, media) = pausing(controller(core, FakePaster::pasting("chrome.exe")));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        assert_eq!(media.seen(), ["pause", "resume"]);
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(media.seen(), ["pause", "resume"]);
    }

    #[tokio::test]
    async fn escape_while_recording_resumes_the_media() {
        for mode in BOTH_MODES {
            for ask in [false, true] {
                let (c, media) = pausing(controller_in(
                    mode,
                    agent_core(answer("答", "好")),
                    FakePaster::pasting("chrome.exe"),
                ));
                run(&c, if ask { AgentDown } else { DictationDown }, 0).await;
                assert_eq!(media.seen(), ["pause"], "{mode:?} {ask}");
                run(&c, Cancel, 500).await;
                assert_eq!(c.phase(), Phase::Idle, "{mode:?} {ask}");
                assert_eq!(media.seen(), ["pause", "resume"], "{mode:?} {ask}");
                run(&c, if ask { AgentUp } else { DictationUp }, 600).await;
                assert_eq!(media.seen(), ["pause", "resume"], "{mode:?} {ask}");
            }
        }
    }

    #[tokio::test]
    async fn escape_after_the_recording_ended_resumes_nothing_more() {
        for ask in [false, true] {
            let (core, gate) = FakeCore::with("dictation.stop", transcript("幫我複製這句話"))
                .gated("dictation.stop");
            let (c, media) = pausing(controller(core, FakePaster::pasting("chrome.exe")));
            run(&c, if ask { AgentDown } else { DictationDown }, 0).await;
            let stop = c
                .on_hotkey(if ask { AgentUp } else { DictationUp }, 900)
                .expect("the stop runs in a task");
            settle().await;
            assert_eq!(media.seen(), ["pause", "resume"], "{ask}");
            run(&c, Cancel, 1000).await;
            gate.notify_one();
            stop.await.unwrap();
            assert_eq!(c.phase(), Phase::Idle, "{ask}");
            assert_eq!(media.seen(), ["pause", "resume"], "{ask}");
        }
    }

    #[tokio::test]
    async fn the_quick_chord_pauses_and_resumes_media_once_in_both_modes() {
        for mode in BOTH_MODES {
            let (c, media) = pausing(controller_in(
                mode,
                agent_core(answer("答", "好")),
                FakePaster::pasting("chrome.exe"),
            ));
            if mode == DictationMode::Hold {
                run(&c, DictationDown, 0).await;
                assert_eq!(media.seen(), ["pause"], "{mode:?}");
            }
            run(&c, AgentDown, 150).await;
            assert_eq!(c.agent_stage(), Some(AgentStage::Listening), "{mode:?}");
            assert_eq!(
                c.core().count("dictation.start"),
                if mode == DictationMode::Hold { 2 } else { 1 },
                "{mode:?}"
            );
            assert_eq!(
                media.seen(),
                ["pause"],
                "{mode:?}: no resume and no second pause in between"
            );
            if mode == DictationMode::Hold {
                run(&c, AgentUp, 900).await;
                run(&c, DictationUp, 950).await;
            } else {
                run(&c, AgentUp, 200).await;
                run(&c, AgentDown, 3000).await;
                run(&c, AgentUp, 3100).await;
            }
            assert_eq!(c.core().count("dictation.stop"), 1, "{mode:?}");
            assert_eq!(media.seen(), ["pause", "resume"], "{mode:?}");
        }
    }

    #[tokio::test]
    async fn a_takeover_before_the_core_answered_is_still_one_pause_and_one_resume() {
        let (core, gate) = agent_core(answer("答", "好")).gated("dictation.start");
        let (c, media) = pausing(controller(core, FakePaster::pasting("chrome.exe")));
        let first = c
            .on_hotkey(DictationDown, 0)
            .expect("the start runs in a task");
        tokio::task::yield_now().await;
        let second = c
            .on_hotkey(AgentDown, 100)
            .expect("the question starts in a task");
        settle().await;
        assert_eq!(media.seen(), ["pause"]);
        gate.notify_one();
        first.await.unwrap();
        settle().await;
        gate.notify_one();
        second.await.unwrap();
        run(&c, AgentUp, 400).await;
        assert_eq!(media.seen(), ["pause", "resume"]);
    }

    #[tokio::test]
    async fn escape_after_a_takeover_resumes_the_media_once() {
        for mode in BOTH_MODES {
            let (c, media) = pausing(controller_in(
                mode,
                FakeCore::default(),
                FakePaster::pasting("notepad.exe"),
            ));
            run(&c, DictationDown, 0).await;
            run(&c, AgentDown, 100).await;
            run(&c, Cancel, 600).await;
            assert_eq!(c.phase(), Phase::Idle, "{mode:?}");
            assert_eq!(media.seen(), ["pause", "resume"], "{mode:?}");
        }
    }

    #[tokio::test]
    async fn paste_last_pressed_as_a_chord_resumes_the_media_the_dictation_paused() {
        for mode in BOTH_MODES {
            let (c, media) = pausing(controller_in(
                mode,
                FakeCore::with(
                    "history.latest",
                    json!({"item": {"id": 3, "text": "上一次"}}),
                ),
                FakePaster::pasting("notepad.exe"),
            ));
            run(&c, DictationDown, 0).await;
            run(&c, HotkeyEvent::PasteLast, 120).await;
            assert_eq!(c.phase(), Phase::Idle, "{mode:?}");
            assert_eq!(media.seen(), ["pause", "resume"], "{mode:?}");
            run(&c, DictationDown, 5000).await;
            run(&c, HotkeyEvent::PasteLast, 6500).await;
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
            assert_eq!(media.seen(), ["pause", "resume", "pause"], "{mode:?}");
        }
    }

    #[tokio::test]
    async fn a_failed_start_resumes_the_media() {
        let (c, media) = pausing(controller(
            FakeCore::failing("dictation.start", RpcError::new(NO_MICROPHONE, "gone")),
            FakePaster::pasting("notepad.exe"),
        ));
        run(&c, DictationDown, 0).await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(media.seen(), ["pause", "resume"]);
        run(&c, DictationDown, 5000).await;
        assert_eq!(media.seen(), ["pause", "resume", "pause", "resume"]);
    }

    #[tokio::test]
    async fn a_failed_stop_does_not_resume_twice() {
        let (c, media) = pausing(controller(
            FakeCore::failing("dictation.stop", RpcError::new(CORE_EXITED, "gone")),
            FakePaster::pasting("notepad.exe"),
        ));
        run(&c, DictationDown, 0).await;
        run(&c, DictationUp, 900).await;
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(media.seen(), ["pause", "resume"]);
    }

    #[tokio::test]
    async fn the_core_going_away_during_a_recording_resumes_the_media() {
        for restart in [true, false] {
            let (c, media) = pausing(controller(
                FakeCore::default(),
                FakePaster::pasting("notepad.exe"),
            ));
            run(&c, DictationDown, 0).await;
            if restart {
                c.on_core_restarted();
            } else {
                c.on_core_down();
            }
            assert_eq!(c.phase(), Phase::Idle, "{restart}");
            assert_eq!(media.seen(), ["pause", "resume"], "{restart}");
        }
    }

    #[tokio::test]
    async fn a_stop_that_races_the_start_pauses_and_resumes_at_the_keys_not_at_the_core() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.start");
        let (c, media) = pausing(controller(core, FakePaster::pasting("notepad.exe")));
        let start = c
            .on_hotkey(DictationDown, 0)
            .expect("the start runs in a task");
        settle().await;
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(media.seen(), ["pause"]);
        let stop = c
            .on_hotkey(DictationUp, 50)
            .expect("the stop runs in a task");
        settle().await;
        assert_eq!(
            c.core().count("dictation.stop"),
            0,
            "it waits for the start"
        );
        assert_eq!(media.seen(), ["pause", "resume"]);
        gate.notify_one();
        start.await.unwrap();
        stop.await.unwrap();
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(media.seen(), ["pause", "resume"]);
        assert_eq!(c.phase(), Phase::Idle);
    }

    #[tokio::test]
    async fn escape_that_races_the_start_pauses_and_resumes_once_each() {
        let (core, gate) = FakeCore::default().gated("dictation.start");
        let (c, media) = pausing(controller(core, FakePaster::pasting("notepad.exe")));
        let start = c
            .on_hotkey(DictationDown, 0)
            .expect("the start runs in a task");
        settle().await;
        let esc = c.on_hotkey(Cancel, 30).expect("the cancel runs in a task");
        settle().await;
        assert_eq!(media.seen(), ["pause", "resume"]);
        gate.notify_one();
        start.await.unwrap();
        esc.await.unwrap();
        assert_eq!(media.seen(), ["pause", "resume"]);
    }

    #[tokio::test]
    async fn a_key_that_is_ignored_neither_pauses_nor_resumes() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.stop");
        let (c, media) = pausing(controller(core, FakePaster::pasting("notepad.exe")));
        run(&c, DictationDown, 0).await;
        let stop = c.on_hotkey(DictationUp, 900).unwrap();
        settle().await;
        assert_eq!(media.seen(), ["pause", "resume"]);
        assert!(c.on_hotkey(DictationDown, 1000).is_none());
        assert!(c.on_hotkey(AgentDown, 1010).is_none());
        assert!(c.on_hotkey(DictationUp, 1020).is_none());
        assert_eq!(media.seen(), ["pause", "resume"]);
        gate.notify_one();
        stop.await.unwrap();
        assert_eq!(media.seen(), ["pause", "resume"]);
        assert!(c.on_hotkey(DictationUp, 2000).is_none());
        assert!(c.on_hotkey(AgentUp, 2010).is_none());
        assert_eq!(media.seen(), ["pause", "resume"]);
    }

    #[tokio::test]
    async fn every_recording_pauses_and_resumes_on_its_own() {
        let (c, media) = pausing(controller(
            agent_core(answer("答", "好")),
            FakePaster::pasting("notepad.exe"),
        ));
        run(&c, DictationDown, 0).await;
        run(&c, DictationUp, 900).await;
        run(&c, AgentDown, 5000).await;
        run(&c, AgentUp, 5900).await;
        run(&c, DictationDown, 6000).await;
        run(&c, DictationUp, 6900).await;
        assert_eq!(
            media.seen(),
            ["pause", "resume", "pause", "resume", "pause", "resume"]
        );
    }

    #[test]
    fn a_click_took_the_focus_when_a_window_of_ours_is_in_front_and_was_not() {
        let target = |pid| Target {
            hwnd: 1,
            pid,
            process_name: "x.exe".to_owned(),
            is_elevated: false,
        };
        let (other, ours) = (target(7), target(99));
        assert!(stole_focus(Some(&other), Some(&ours), 99));
        assert!(stole_focus(None, Some(&ours), 99));
        assert!(
            !stole_focus(Some(&ours), Some(&ours), 99),
            "it was ours before: nothing was taken"
        );
        assert!(!stole_focus(Some(&other), Some(&other), 99));
        assert!(!stole_focus(Some(&other), None, 99));
        assert!(!stole_focus(None, None, 99));
    }

    use crate::commands::DictationPhase as Phased;

    type Seen = Arc<Mutex<Vec<(Phased, bool)>>>;

    fn reporting(core: FakeCore, paster: FakePaster) -> (Ctl, Seen) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let c =
            controller(core, paster).with_phase_report(Arc::new(move |phase, agent, _member| {
                sink.lock().unwrap().push((phase, agent));
            }));
        (c, seen)
    }

    #[tokio::test]
    async fn a_pasted_dictation_goes_listening_processing_pasted() {
        let (c, seen) = reporting(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("Code.exe"),
        );
        run(&c, DictationDown, 0).await;
        assert_eq!(*seen.lock().unwrap(), [(Phased::Listening, false)]);
        run(&c, DictationUp, 900).await;
        assert_eq!(
            *seen.lock().unwrap(),
            [
                (Phased::Listening, false),
                (Phased::Processing, false),
                (Phased::Pasted, false)
            ]
        );
    }

    #[tokio::test]
    async fn text_that_was_only_copied_is_not_a_paste() {
        let (c, seen) = reporting(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::copying("Code.exe", CopyReason::Elevated),
        );
        run(&c, DictationDown, 0).await;
        run(&c, DictationUp, 900).await;
        assert_eq!(seen.lock().unwrap().last(), Some(&(Phased::Failed, false)));
    }

    #[tokio::test]
    async fn a_dictation_without_text_or_cancelled_says_so() {
        let (c, seen) = reporting(
            FakeCore::with("dictation.stop", stop_result("", None)),
            FakePaster::pasting("Code.exe"),
        );
        run(&c, DictationDown, 0).await;
        run(&c, DictationUp, 900).await;
        assert_eq!(seen.lock().unwrap().last(), Some(&(Phased::Failed, false)));

        let (c, seen) = reporting(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("Code.exe"),
        );
        run(&c, DictationDown, 0).await;
        run(&c, Cancel, 400).await;
        assert_eq!(
            *seen.lock().unwrap(),
            [(Phased::Listening, false), (Phased::Cancelled, false)]
        );
    }

    #[tokio::test]
    async fn a_question_is_reported_as_the_agent_s() {
        let core = agent_core(answer("答", "好"));
        let (c, seen) = reporting(core, FakePaster::pasting("chrome.exe"));
        ask_aloud(&c).await;
        assert_eq!(
            *seen.lock().unwrap(),
            [(Phased::Listening, true), (Phased::Processing, true)]
        );
    }

    #[tokio::test]
    async fn a_question_the_agent_cannot_answer_is_reported_failed() {
        let core = FakeCore::with("dictation.stop", transcript("明天會下雨嗎"));
        core.script("agent.ask", Err(RpcError::new(-32603, "boom".to_owned())));
        let (c, seen) = reporting(core, FakePaster::pasting("chrome.exe"));
        ask_aloud(&c).await;
        assert_eq!(
            *seen.lock().unwrap(),
            [
                (Phased::Listening, true),
                (Phased::Processing, true),
                (Phased::Failed, true)
            ]
        );
    }

    #[tokio::test]
    async fn a_reply_that_cannot_be_shown_is_reported_failed() {
        let core = agent_core(json!({"status": "nonsense"}));
        let (c, seen) = reporting(core, FakePaster::pasting("chrome.exe"));
        ask_aloud(&c).await;
        assert_eq!(seen.lock().unwrap().last(), Some(&(Phased::Failed, true)));
    }

    #[tokio::test]
    async fn a_failed_start_is_reported_failed() {
        let (c, seen) = reporting(
            FakeCore::failing(
                "dictation.start",
                RpcError::new(NO_MICROPHONE, "no".to_owned()),
            ),
            FakePaster::pasting("Code.exe"),
        );
        run(&c, DictationDown, 0).await;
        settle().await;
        assert_eq!(seen.lock().unwrap().last(), Some(&(Phased::Failed, false)));
    }

    #[tokio::test]
    async fn a_microphone_that_gives_no_sound_is_said_at_once_and_the_line_goes_when_sound_arrives()
    {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                FakeCore::with("dictation.stop", stop_result("好。", None)),
                FakePaster::pasting("Code.exe"),
            );
            run(&c, DictationDown, 0).await;
            if mode == DictationMode::Toggle {
                run(&c, DictationUp, 200).await;
            }
            let id = started_id(&c);
            c.on_sound(&json!({ "session_id": id, "heard": false }));
            assert_eq!(
                *c.overlay().greetings.lock().unwrap(),
                vec![MIC_QUIET.zh.to_owned()],
                "{mode:?}: said beside the listening emblem a second in"
            );
            assert_eq!(
                c.phase(),
                Phase::Recording,
                "{mode:?}: the recording goes on"
            );
            c.on_sound(&json!({ "session_id": id, "heard": true }));
            assert_eq!(
                c.overlay().events(),
                vec!["show:listening", "greet", "show:listening"],
                "{mode:?}: the line goes once sound arrives"
            );
            assert_eq!(c.phase(), Phase::Recording, "{mode:?}");
        }
    }

    #[tokio::test]
    async fn a_sound_notification_for_another_session_or_with_no_answer_is_dropped() {
        let c = controller_in(
            DictationMode::Hold,
            FakeCore::with("dictation.stop", stop_result("好。", None)),
            FakePaster::pasting("Code.exe"),
        );
        c.on_sound(&json!({ "session_id": "nobody", "heard": false }));
        run(&c, DictationDown, 0).await;
        let id = started_id(&c);
        c.on_sound(&json!({ "session_id": "other", "heard": false }));
        c.on_sound(&json!({ "session_id": id }));
        c.on_sound(&json!({ "session_id": id, "heard": "no" }));
        assert!(c.overlay().greetings.lock().unwrap().is_empty());
        assert_eq!(c.overlay().events(), vec!["show:listening"]);
    }

    fn started_id(c: &Ctl) -> String {
        c.core().call_params("dictation.start")["session_id"]
            .as_str()
            .expect("a session id")
            .to_owned()
    }

    async fn silence(c: &Ctl, session: &str, now_ms: u64) -> bool {
        match c.on_silence(&json!({ "session_id": session }), now_ms) {
            Some(task) => {
                task.await.unwrap();
                true
            }
            None => false,
        }
    }

    #[tokio::test]
    async fn notice_that_it_can_hear_nothing_more_stops_the_dictation_as_the_key_would() {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                FakeCore::with("dictation.stop", stop_result("明天開會。", None)),
                FakePaster::pasting("Code.exe"),
            );
            run(&c, DictationDown, 0).await;
            if mode == DictationMode::Toggle {
                run(&c, DictationUp, 200).await;
            }
            let id = started_id(&c);
            assert!(silence(&c, &id, 12_000).await, "{mode:?}");
            assert_eq!(c.paster().delivered(), vec!["明天開會。"], "{mode:?}");
            assert_eq!(
                c.overlay().events(),
                vec!["show:listening", "mode:thinking", "hide"],
                "{mode:?}: the overlay goes as for a stop by the key"
            );
            assert_eq!(c.phase(), Phase::Idle, "{mode:?}");
            assert_eq!(c.cancel().last(), Some(false), "{mode:?}");
            assert_eq!(c.core().call_params("dictation.stop")["session_id"], id);
            assert_eq!(
                c.core().call_params("dictation.stop")["target_app"],
                "Code.exe"
            );
        }
    }

    #[tokio::test]
    async fn after_the_core_stops_a_recording_the_keys_start_afresh() {
        let c = controller_in(
            DictationMode::Hold,
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("Code.exe"),
        );
        run(&c, DictationDown, 0).await;
        assert!(silence(&c, &started_id(&c), 10_500).await);
        run(&c, DictationUp, 11_000).await;
        assert_eq!(
            c.core().count("dictation.stop"),
            1,
            "the release stops nothing"
        );
        run(&c, DictationDown, 12_000).await;
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.core().count("dictation.start"), 2);

        let c = controller_in(
            DictationMode::Toggle,
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("Code.exe"),
        );
        run(&c, DictationDown, 0).await;
        run(&c, DictationUp, 200).await;
        assert!(silence(&c, &started_id(&c), 10_500).await);
        run(&c, DictationDown, 12_000).await;
        assert_eq!(c.phase(), Phase::Recording, "a fresh dictation");
        assert_eq!(c.core().count("dictation.start"), 2);
        assert_eq!(c.core().count("dictation.stop"), 1);
        run(&c, DictationUp, 12_200).await;
        run(&c, DictationDown, 13_000).await;
        assert_eq!(
            c.core().count("dictation.stop"),
            2,
            "and its own next press stops it"
        );
    }

    #[tokio::test]
    async fn a_stopped_session_in_which_nothing_was_said_ends_like_a_stop_that_heard_nothing() {
        let c = controller(
            FakeCore::with("dictation.stop", empty_result(false)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, DictationDown, 0).await;
        assert!(silence(&c, &started_id(&c), 10_000).await);
        assert!(c.paster().delivered().is_empty());
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        assert_eq!(c.phase(), Phase::Idle);

        let c = controller(
            FakeCore::with("dictation.stop", empty_result(true)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, DictationDown, 0).await;
        assert!(silence(&c, &started_id(&c), 10_000).await);
        assert!(c.paster().delivered().is_empty());
        assert_eq!(c.overlay().events().last().unwrap(), &notice(NO_SOUND.zh));
    }

    #[tokio::test]
    async fn a_notice_of_another_session_is_ignored() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        assert!(!silence(&c, "old", 1_000).await);
        run(&c, DictationDown, 2_000).await;
        assert!(!silence(&c, "old", 12_000).await);
        assert!(c.on_silence(&json!({}), 12_000).is_none());
        assert!(c.on_silence(&json!({ "session_id": 7 }), 12_000).is_none());
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.core().count("dictation.stop"), 0);
        let id = started_id(&c);
        run(&c, DictationUp, 13_000).await;
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert!(!silence(&c, &id, 13_100).await);
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(c.paster().delivered(), vec!["好"]);
    }

    #[tokio::test]
    async fn a_notice_while_the_stop_is_under_way_changes_nothing() {
        let (core, gate) =
            FakeCore::with("dictation.stop", stop_result("好", None)).gated("dictation.stop");
        let c = controller(core, FakePaster::pasting("notepad.exe"));
        run(&c, DictationDown, 0).await;
        let id = started_id(&c);
        let stopping = c
            .on_hotkey(DictationUp, 9_000)
            .expect("the stop runs in a task");
        settle().await;
        assert!(
            !silence(&c, &id, 10_000).await,
            "the session is no longer recording"
        );
        gate.notify_one();
        stopping.await.unwrap();
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(c.paster().delivered(), vec!["好"]);
    }

    #[tokio::test]
    async fn a_notice_after_esc_is_ignored() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, DictationDown, 0).await;
        let id = started_id(&c);
        run(&c, Cancel, 5_000).await;
        assert!(!silence(&c, &id, 10_000).await);
        assert_eq!(c.core().count("dictation.stop"), 0);
        assert!(c.paster().delivered().is_empty());
    }

    #[tokio::test]
    async fn notice_that_it_can_hear_nothing_more_ends_a_question_to_raphael_too() {
        for mode in BOTH_MODES {
            let c = controller_in(
                mode,
                agent_core(answer("答", "已複製。")),
                FakePaster::pasting("chrome.exe"),
            );
            run(&c, AgentDown, 0).await;
            if mode == DictationMode::Toggle {
                run(&c, AgentUp, 200).await;
            }
            let id = started_id(&c);
            assert!(silence(&c, &id, 10_000).await, "{mode:?}");
            assert_eq!(c.core().call_params("dictation.stop")["session_id"], id);
            assert_eq!(c.core().call_params("agent.ask")["text"], "幫我複製這句話");
            assert_eq!(
                c.overlay().events().last().unwrap(),
                "say:答|已複製。",
                "{mode:?}"
            );
            assert!(
                c.paster().delivered().is_empty(),
                "a question pastes nothing"
            );
            match mode {
                DictationMode::Hold => run(&c, AgentUp, 11_000).await,
                DictationMode::Toggle => {}
            }
            assert_eq!(c.core().count("dictation.stop"), 1, "{mode:?}");
        }
    }

    #[tokio::test]
    async fn the_stop_of_a_long_recording_is_given_longer() {
        let c = controller(
            FakeCore::with("dictation.stop", stop_result("好", None)),
            FakePaster::pasting("notepad.exe"),
        );
        run(&c, DictationDown, 1_000).await;
        run(&c, DictationUp, 2_000).await;
        assert_eq!(
            c.core().timeout("dictation.stop"),
            Some(dictation_stop_timeout(Duration::from_secs(1)))
        );
        run(&c, DictationDown, 10_000).await;
        assert!(silence(&c, &started_id(&c), 10_000 + 3_600_000).await);
        assert_eq!(
            c.core().timeout("dictation.stop"),
            Some(dictation_stop_timeout(Duration::from_secs(3600)))
        );
        assert!(
            c.core().timeout("dictation.stop").unwrap() > Duration::from_secs(10 + 3600 / 3),
            "room for the cleanup of an hour of speech"
        );
        let c = agent(answer("答", "好。"));
        run(&c, AgentDown, 0).await;
        run(&c, AgentUp, 600_000).await;
        assert_eq!(
            c.core().timeout("dictation.stop"),
            Some(dictation_stop_timeout(Duration::from_secs(600)))
        );
    }

    fn with_front(c: Ctl, on: bool) -> (Ctl, Arc<std::sync::atomic::AtomicBool>) {
        let front = Arc::new(std::sync::atomic::AtomicBool::new(on));
        let seen = front.clone();
        let c = c.with_app_front(Arc::new(move || {
            seen.load(std::sync::atomic::Ordering::SeqCst)
        }));
        (c, front)
    }

    fn set_front(front: &std::sync::atomic::AtomicBool, on: bool) {
        front.store(on, std::sync::atomic::Ordering::SeqCst);
    }

    async fn question_in_front(
        timeout_ms: u64,
    ) -> (
        Ctl,
        Arc<std::sync::atomic::AtomicBool>,
        Arc<Mutex<Vec<QuestionNews>>>,
        JoinHandle<Option<RpcError>>,
    ) {
        let (c, heard) = questioning(question("c-1", timeout_ms));
        opt_in(&c);
        let (c, front) = with_front(c, true);
        let turn = c.ask_typed("幫我複製這句話").unwrap();
        until_stage(&c, AgentStage::Asking).await;
        (c, front, heard, turn)
    }

    #[tokio::test]
    async fn a_quick_question_from_the_global_key_is_greeted_and_answered_whatever_the_switch() {
        for notify in [false, true] {
            let core = agent_core(answer("了", "好。"));
            core.script(
                "members.notification_enabled",
                Ok(json!({"notify": notify})),
            );
            let c = controller(core, FakePaster::pasting("chrome.exe"));
            run(&c, AgentDown, 0).await;
            assert_eq!(c.overlay().events(), vec!["greet"], "notify: {notify}");
            c.on_hotkey(AgentUp, 900)
                .expect("the turn runs in a task")
                .await
                .unwrap();
            assert_eq!(c.core().count("agent.ask"), 1);
            let events = c.overlay().events();
            assert!(
                events.iter().any(|e| e == "say:了|好。"),
                "{notify}: {events:?}"
            );
            assert!(!events.iter().any(|e| e == "hide"), "{notify}: {events:?}");
        }
    }

    #[tokio::test]
    async fn a_quick_question_from_the_global_key_is_greeted_at_once_while_the_core_is_slow() {
        let c = agent(answer("答", "好"));
        c.core()
            .notify_hangs
            .store(true, std::sync::atomic::Ordering::SeqCst);
        run(&c, AgentDown, 0).await;
        assert_eq!(c.overlay().events(), vec!["greet"]);
        c.on_hotkey(AgentUp, 900)
            .expect("the turn runs in a task")
            .await
            .unwrap();
        let events = c.overlay().events();
        assert!(events.iter().any(|e| e == "say:答|好"), "{events:?}");
    }

    #[tokio::test]
    async fn a_quick_confirmation_from_the_global_key_is_asked_on_the_overlay_with_the_switch_off()
    {
        let core = agent_core(question("c-1", 30_000));
        core.script("members.notification_enabled", Ok(json!({"notify": false})));
        core.script("agent.confirm", Ok(answer("Answer", "Done")));
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        tokio::time::sleep(NOTIFY_POLL * 2).await;
        let events = c.overlay().events();
        assert!(
            events.iter().any(|e| e.starts_with("ask:c-1|")),
            "{events:?}"
        );
        assert!(!events.iter().any(|e| e == "hide"), "{events:?}");
        c.on_confirm_in_app("c-1", true);
        turn.await.unwrap();
    }

    #[tokio::test]
    async fn a_quick_question_that_replaces_a_dictation_keeps_the_overlay_with_the_switch_off() {
        let core = agent_core(answer("了", "好。"));
        core.script("members.notification_enabled", Ok(json!({"notify": false})));
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        run(&c, DictationDown, 0).await;
        run(&c, AgentDown, 150).await;
        assert_eq!(c.overlay().events(), vec!["show:listening", "greet"]);
    }

    #[tokio::test]
    async fn a_quick_question_starts_recording_without_waiting_for_the_switch() {
        let c = agent(answer("答", "好"));
        c.core()
            .notify_hangs
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let press = c
            .on_hotkey(AgentDown, 0)
            .expect("the key press runs in a task");
        settle().await;
        assert_eq!(c.core().count("dictation.start"), 1);
        press.await.unwrap();
    }

    #[tokio::test]
    async fn a_notify_read_that_does_not_come_in_time_keeps_the_switch_as_it_was() {
        let core = agent_core(question("c-1", 30_000));
        core.script("agent.confirm", Ok(answer("Answer", "Done")));
        let (c, front) = with_front(controller(core, FakePaster::pasting("chrome.exe")), true);
        opt_in(&c);
        let task = c.ask_typed("please ask").unwrap();
        until_stage(&c, AgentStage::Asking).await;
        c.core()
            .notify_hangs
            .store(true, std::sync::atomic::Ordering::SeqCst);
        tokio::time::sleep(NOTIFY_POLL * 2).await;
        set_front(&front, false);
        tokio::time::sleep(FRONT_POLL * 2).await;
        assert!(!c.overlay().events().is_empty());
        c.on_confirm_in_app("c-1", true);
        task.await.unwrap();
    }

    #[tokio::test]
    async fn an_opted_out_typed_answer_and_confirmation_stay_in_the_conversation() {
        let core = agent_core(question("c-1", 30_000));
        core.script("members.notification_enabled", Ok(json!({"notify": false})));
        core.script("agent.confirm", Ok(answer("Answer", "Done")));
        let (c, front) = with_front(controller(core, FakePaster::pasting("chrome.exe")), true);
        let task = c.ask_typed("please ask").unwrap();
        until_stage(&c, AgentStage::Asking).await;
        set_front(&front, false);
        tokio::time::sleep(FRONT_POLL * 2).await;
        assert!(c.overlay().events().is_empty());
        c.on_confirm_in_app("c-1", true);
        task.await.unwrap();
        assert!(c.overlay().events().is_empty());
    }

    async fn composer_voice_answered_with_the_window_behind(notify: Option<bool>) -> Vec<String> {
        let (core, gate) = agent_core(answer("答", "好")).gated("agent.ask");
        if let Some(notify) = notify {
            core.script(
                "members.notification_enabled",
                Ok(json!({"notify": notify})),
            );
        }
        let (c, front) = with_front(controller(core, FakePaster::pasting("chrome.exe")), true);
        run(
            &c,
            HotkeyEvent::ConversationDown {
                member: 0,
                conversation: 42,
                quick: false,
            },
            0,
        )
        .await;
        let turn = c.on_hotkey(AgentUp, 900).expect("the turn runs in a task");
        settle().await;
        assert_eq!(c.core().count("agent.ask"), 1);
        set_front(&front, false);
        gate.notify_one();
        turn.await.unwrap();
        c.overlay().events()
    }

    #[tokio::test]
    async fn an_opted_out_composer_voice_answer_stays_in_the_conversation_with_the_window_behind() {
        let events = composer_voice_answered_with_the_window_behind(Some(false)).await;
        assert_eq!(events, vec!["show:listening", "mode:thinking", "hide"]);
    }

    #[tokio::test]
    async fn an_opted_in_composer_voice_answer_follows_the_window_to_the_overlay() {
        let events = composer_voice_answered_with_the_window_behind(Some(true)).await;
        assert!(events.iter().any(|e| e == "say:答|好"), "{events:?}");
    }

    #[tokio::test]
    async fn a_typed_question_with_the_page_in_front_puts_nothing_on_the_overlay() {
        let (c, _front) = with_front(agent(answer("答", "會，下午七成。")), true);
        c.ask_typed("明天會下雨嗎？").unwrap().await.unwrap();
        assert_eq!(c.core().count("agent.ask"), 1);
        assert_eq!(c.overlay().events(), Vec::<String>::new());
        assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
    }

    #[tokio::test]
    async fn a_quick_question_with_the_page_in_front_is_greeted_and_answered_on_the_overlay() {
        let (c, _front) = with_front(agent(answer("答", "台北現在二十四度。")), true);
        ask_aloud(&c).await;
        assert_eq!(c.core().count("agent.ask"), 1);
        assert_eq!(
            c.overlay().events(),
            vec!["greet", "mode:thinking", "say:答|台北現在二十四度。"]
        );
        assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
    }

    #[tokio::test]
    async fn a_quick_question_that_takes_over_the_overlay_keeps_it_with_the_page_in_front() {
        let (c, _front) = with_front(agent(answer("答", "好")), true);
        run(&c, DictationDown, 0).await;
        run(&c, AgentDown, 150).await;
        assert_eq!(c.agent_stage(), Some(AgentStage::Listening));
        assert_eq!(c.overlay().events(), vec!["show:listening", "greet"]);
        run(&c, AgentUp, 900).await;
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "greet", "mode:thinking", "say:答|好"]
        );
    }

    #[tokio::test]
    async fn a_focused_quick_composer_hears_on_the_corner_emblem_and_answers_inside_the_conversation()
     {
        let (c, _front) = with_front(agent(answer("答", "好")), true);
        run(
            &c,
            HotkeyEvent::ConversationDown {
                member: 0,
                conversation: 42,
                quick: true,
            },
            0,
        )
        .await;
        run(&c, AgentUp, 900).await;
        assert_eq!(c.core().count("agent.ask"), 1);
        assert_eq!(
            c.overlay().events(),
            vec!["show:listening", "mode:thinking", "hide"]
        );
        assert_eq!(*c.overlay().completions.lock().unwrap(), 1);
    }

    #[tokio::test]
    async fn composer_voice_shows_its_transcription_on_the_corner_emblem_as_dictation_does() {
        let (core, gate) = agent_core(answer("答", "好")).gated("dictation.stop");
        let (c, _front) = with_front(controller(core, FakePaster::pasting("chrome.exe")), true);
        run(
            &c,
            HotkeyEvent::ConversationDown {
                member: 3,
                conversation: 42,
                quick: false,
            },
            0,
        )
        .await;
        let id = session_of(&c);
        let turn = c.on_hotkey(AgentUp, 900).expect("the turn runs in a task");
        settle().await;
        c.on_progress(&progress_params(&id, "transcribing", 1, 3));
        c.on_progress(&progress_params("an-old-session", "transcribing", 2, 3));
        gate.notify_one();
        turn.await.unwrap();
        assert_eq!(
            c.overlay().timeline(),
            vec![
                "show:listening",
                "mode:thinking",
                "progress:transcribing:1/3:4.5",
                "hide",
            ]
        );
        assert_eq!(*c.overlay().completions.lock().unwrap(), 1);
        assert_eq!(c.core().count("agent.ask"), 1);
    }

    #[tokio::test]
    async fn remembering_is_said_with_the_answer_and_not_alone() {
        let mut reply = answer("答", "好的。");
        reply["notice"] = json!("remembered");
        let (c, _front) = with_front(agent(reply), true);
        c.ask_typed("記得我喜歡無糖").unwrap().await.unwrap();
        assert_eq!(c.overlay().events(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn a_failure_is_still_told_on_the_overlay_with_the_page_in_front() {
        let core = FakeCore::failing("agent.ask", RpcError::new(-32603, "boom"));
        let (c, _front) = with_front(controller(core, FakePaster::pasting("chrome.exe")), true);
        opt_in(&c);
        c.ask_typed("明天會下雨嗎？").unwrap().await.unwrap();
        assert_eq!(c.overlay().events(), vec![notice(ASK_FAILED.zh)]);
    }

    #[tokio::test]
    async fn leaving_the_window_while_raphael_thinks_puts_the_answer_on_the_overlay() {
        let (core, gate) = agent_core(answer("答", "好")).gated("agent.ask");
        let (c, front) = with_front(controller(core, FakePaster::pasting("chrome.exe")), true);
        opt_in(&c);
        let turn = c.ask_typed("明天會下雨嗎？").unwrap();
        settle().await;
        assert_eq!(c.core().count("agent.ask"), 1);
        set_front(&front, false);
        gate.notify_one();
        turn.await.unwrap();
        assert_eq!(c.overlay().events(), vec!["say:答|好"]);
    }

    #[tokio::test]
    async fn coming_back_while_raphael_thinks_keeps_the_quick_answer_on_the_overlay() {
        let (core, gate) = agent_core(answer("答", "好")).gated("agent.ask");
        let (c, front) = with_front(controller(core, FakePaster::pasting("chrome.exe")), false);
        let turn = start_turn(&c).await;
        settle().await;
        assert_eq!(c.overlay().events(), vec!["greet", "mode:thinking"]);
        set_front(&front, true);
        gate.notify_one();
        turn.await.unwrap();
        assert_eq!(
            c.overlay().events(),
            vec!["greet", "mode:thinking", "say:答|好"]
        );
        assert_eq!(c.agent_stage(), Some(AgentStage::Speaking));
    }

    #[tokio::test]
    async fn a_question_with_the_page_in_front_is_on_the_card_alone_and_the_card_answers_it() {
        let (c, _front, heard, turn) = question_in_front(30_000).await;
        assert_eq!(
            *heard.lock().unwrap(),
            vec![QuestionNews::Open(Box::new(AskPrompt {
                member_id: Some(0),
                ..prompt("c-1", 30_000)
            }))]
        );
        assert_eq!(c.overlay().events(), Vec::<String>::new());
        c.on_confirm_in_app("c-1", true);
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": true})
        );
        assert_eq!(heard.lock().unwrap().len(), 2, "and closed");
        assert_eq!(c.overlay().events(), Vec::<String>::new(), "nor the reply");
    }

    #[tokio::test]
    async fn esc_still_answers_no_to_a_question_the_page_shows() {
        let (c, _front, _heard, turn) = question_in_front(30_000).await;
        run(&c, Cancel, 1_000).await;
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": false})
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_question_the_page_shows_still_runs_out_as_a_no() {
        let (c, _front, _heard, turn) = question_in_front(5_000).await;
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": false})
        );
        assert_eq!(c.overlay().events(), Vec::<String>::new());
    }

    #[tokio::test(start_paused = true)]
    async fn a_waiting_question_follows_the_window_to_the_overlay_and_back() {
        let (c, front, _heard, turn) = question_in_front(60_000).await;
        tokio::time::advance(Duration::from_secs(1)).await;
        settle().await;
        assert_eq!(c.overlay().events(), Vec::<String>::new(), "still in front");
        assert!(
            !c.overlay().question_open(),
            "the question is in the main window"
        );
        assert!(!c.overlay().mouse());

        set_front(&front, false);
        tokio::time::advance(FRONT_POLL * 2).await;
        settle().await;
        let events = c.overlay().events();
        assert_eq!(events.len(), 1, "{events:?}");
        let left: u64 = events[0]
            .strip_prefix("ask:c-1|T2|問|要複製到剪貼簿嗎？|是|否|")
            .expect("the question")
            .parse()
            .unwrap();
        assert!((55_000..60_000).contains(&left), "{left}");
        assert!(
            c.overlay().question_open(),
            "the overlay now draws the question"
        );
        assert!(
            !c.overlay().mouse(),
            "opening a question alone must not take the mouse"
        );

        set_front(&front, true);
        tokio::time::advance(FRONT_POLL * 2).await;
        settle().await;
        assert_eq!(c.overlay().events().len(), 2);
        assert_eq!(c.overlay().events()[1], "hide");
        assert!(!c.overlay().question_open());
        assert!(!c.overlay().mouse());

        set_front(&front, false);
        tokio::time::advance(FRONT_POLL * 2).await;
        settle().await;
        assert!(c.overlay().events()[2].starts_with("ask:c-1|"));
        assert!(c.overlay().question_open());
        assert!(!c.overlay().mouse());
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(
            c.core().call_params("agent.confirm"),
            json!({"id": "c-1", "approved": true})
        );
        assert_eq!(
            c.overlay().events().last().unwrap(),
            "say:了|已複製到剪貼簿。"
        );
        assert!(
            !c.overlay().question_open(),
            "the reply replaces the returned question"
        );
        assert!(!c.overlay().mouse());
    }

    #[tokio::test]
    async fn a_dictation_and_a_report_of_the_background_never_look_at_the_window() {
        let (c, _front) = with_front(
            controller(
                FakeCore::with("dictation.stop", stop_result("好", None)),
                FakePaster::pasting("notepad.exe"),
            ),
            true,
        );
        assert!(c.try_say("告", "完成。").is_some());
        run(&c, DictationDown, 0).await;
        run(&c, DictationUp, 900).await;
        settle().await;
        let events = c.overlay().events();
        assert_eq!(events[0], "say:告|完成。");
        assert_eq!(events[1], "show:listening");
        assert_eq!(events[2], "mode:thinking");
        assert_eq!(c.paster().delivered(), vec!["好"]);
    }
    #[tokio::test]
    async fn local_command_flow_silent_confirm_ends_without_ask_failed() {
        let core = agent_core(question("c-1", 30_000));
        core.script(
            "agent.confirm",
            Ok(json!({"status":"done", "prefix":"", "text":"", "silent":true})),
        );
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert_eq!(c.agent_stage(), None);
        assert!(!c.overlay().question_open());
        assert_eq!(c.overlay().events().last().unwrap(), "hide");
        assert!(!c.overlay().events().contains(&notice(ASK_FAILED.zh)));
    }

    #[tokio::test]
    async fn local_command_flow_unmarked_empty_confirm_keeps_ask_failed() {
        let core = agent_core(question("c-1", 30_000));
        core.script(
            "agent.confirm",
            Ok(json!({"status":"done", "prefix":"", "text":""})),
        );
        let c = controller(core, FakePaster::pasting("chrome.exe"));
        let turn = start_turn(&c).await;
        until_stage(&c, AgentStage::Asking).await;
        c.on_confirm("c-1", true);
        turn.await.unwrap();
        assert!(c.overlay().events().contains(&notice(ASK_FAILED.zh)));
    }
}
