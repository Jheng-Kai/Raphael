mod apps;
#[cfg(target_os = "macos")]
mod ax;
pub(crate) mod corrections;
#[cfg_attr(not(windows), allow(dead_code))]
mod keystrokes;
#[cfg(all(test, windows))]
mod native_tests;
#[cfg_attr(not(windows), allow(dead_code))]
mod terminal;
#[cfg(windows)]
mod uia;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

#[cfg(target_os = "macos")]
pub use ax::AxProbe;
pub use corrections::{MIN_KEPT_SHARE, Revision, Tracker};
#[cfg(windows)]
pub use uia::UiaProbe;

#[cfg(windows)]
pub type SystemProbe = UiaProbe;
#[cfg(target_os = "macos")]
pub type SystemProbe = AxProbe;

#[cfg(any(windows, target_os = "macos"))]
use crate::commands::MainEvent;
use crate::notices::{self, LanguageCell};
use crate::overlay::OverlayApi;
use crate::paste::{PasteReceipt, Target};
use crate::rpc::CoreApi;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Snapshot {
    Text(String),
    Paused,
    Cleared,
    Left,
}

#[derive(Clone, Copy, PartialEq)]
enum Focus {
    Field,
    SameWindow,
    Away,
}

fn held_read(mut focus: impl FnMut() -> Focus, read: impl FnOnce() -> Option<String>) -> Snapshot {
    let before = focus();
    if before == Focus::Away {
        return Snapshot::Paused;
    }
    let Some(text) = read() else {
        return Snapshot::Left;
    };
    let after = focus();
    if after == Focus::Field && before == Focus::Field {
        Snapshot::Text(text)
    } else if after == Focus::SameWindow && text.trim().is_empty() {
        Snapshot::Cleared
    } else {
        Snapshot::Paused
    }
}

#[derive(PartialEq)]
pub enum FieldId {
    #[cfg(any(windows, test))]
    Runtime(Vec<i32>),
    #[cfg(target_os = "macos")]
    Element(crate::macos::ax::Element),
}

pub trait WatchedField {
    fn read(&mut self) -> Snapshot;

    fn identity(&self) -> Option<FieldId> {
        None
    }

    fn revision(&self) -> Option<Option<Revision>> {
        None
    }

    fn submitted(&self) -> Option<bool> {
        None
    }
}

pub trait FieldProbe: Send + Sync + 'static {
    fn focused(&self, target: &Target) -> Option<Box<dyn WatchedField>>;

    fn after_paste(
        &self,
        target: &Target,
        _pasted: &str,
        _scope: WatchScope,
    ) -> Option<Box<dyn WatchedField>> {
        self.focused(target)
    }
}

const WATCH_LIMIT: Duration = Duration::from_secs(180);

#[derive(Clone, Default)]
pub struct LearnSwitch(Arc<AtomicBool>);

impl LearnSwitch {
    pub fn get(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    pub fn set(&self, on: bool) {
        self.0.store(on, Ordering::SeqCst);
    }
}

#[derive(Clone)]
pub struct WatchScope {
    deadline: Instant,
    generation: Arc<AtomicU64>,
    started: u64,
    #[cfg(windows)]
    input: Option<handy_keys::InputCheckpoint>,
}

impl WatchScope {
    fn active(&self) -> bool {
        self.generation.load(Ordering::SeqCst) == self.started && Instant::now() < self.deadline
    }
}

#[cfg(any(windows, target_os = "macos"))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LimitReason {
    AccessibilityOff,
}

#[cfg(any(windows, target_os = "macos"))]
impl LimitReason {
    const fn id(self) -> &'static str {
        match self {
            LimitReason::AccessibilityOff => "accessibility_off",
        }
    }
}

#[cfg(any(windows, target_os = "macos"))]
#[derive(Default)]
struct Told(Vec<(&'static str, &'static str)>);

#[cfg(any(windows, target_os = "macos"))]
impl Told {
    fn first(&mut self, app: &'static str, reason: LimitReason) -> bool {
        let key = (app, reason.id());
        if self.0.contains(&key) {
            return false;
        }
        self.0.push(key);
        true
    }
}

#[cfg(any(windows, target_os = "macos"))]
static TOLD: Mutex<Told> = Mutex::new(Told(Vec::new()));

#[cfg(any(windows, target_os = "macos"))]
fn report_limited(app: &'static str, reason: LimitReason) {
    report_once(&TOLD, app, reason, crate::commands::tell_main_window);
}

#[cfg(any(windows, target_os = "macos"))]
fn report_once(
    told: &Mutex<Told>,
    app: &'static str,
    reason: LimitReason,
    send: impl FnOnce(MainEvent),
) {
    if !told
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .first(app, reason)
    {
        return;
    }
    log::info!(
        "learn: learning is limited (app: {app}, reason: {})",
        reason.id()
    );
    send(MainEvent::LearnLimited {
        app: app.to_owned(),
        reason: reason.id().to_owned(),
    });
}

pub trait AfterPaste: Send + Sync + 'static {
    fn pasted(&self, text: &str, target: &Target);
    fn pasted_with_receipt(&self, text: &str, target: &Target, _receipt: PasteReceipt) {
        self.pasted(text, target);
    }
    fn dictation_started(&self);
    fn stop_watching(&self) {}
}

#[derive(Clone, Copy, Debug)]
pub struct Timing {
    pub poll: Duration,
    pub quick: Duration,
    pub find_polls: u32,
    pub watch_polls: u32,
}

pub const TIMING: Timing = Timing {
    poll: Duration::from_millis(500),
    quick: Duration::from_millis(100),
    find_polls: 6,
    watch_polls: 1_800,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum End {
    Sent,
    Left,
    Timeout,
    Stopped,
}

struct Stretch {
    current: Tracker,
    settled: Tracker,
    deadline: Instant,
}

#[derive(Default)]
struct FieldWatch {
    identity: Option<FieldId>,
    stretches: Vec<Stretch>,
}

impl FieldWatch {
    fn begin(
        &mut self,
        identity: Option<FieldId>,
        text: &str,
        tracker: Tracker,
        deadline: Instant,
    ) {
        if identity.is_none() || self.identity != identity {
            self.stretches.clear();
        }
        self.identity = identity;
        if !self.stretches.is_empty() {
            let before = tracker.without_paste();
            self.stretches.retain_mut(|stretch| {
                if stretch.deadline <= Instant::now() {
                    return false;
                }
                stretch.current = stretch.current.advanced(&before).advanced(text);
                stretch.current.kept() >= MIN_KEPT_SHARE
            });
        }
        self.stretches.push(Stretch {
            current: tracker.clone(),
            settled: tracker,
            deadline,
        });
    }
}

#[cfg(test)]
fn watch(
    field: &mut dyn WatchedField,
    pasted: &str,
    timing: Timing,
    wait: impl FnMut(Duration) -> bool,
) -> Option<Revision> {
    watch_revisions(
        field,
        pasted,
        timing,
        wait,
        &Mutex::default(),
        Instant::now() + WATCH_LIMIT,
    )
    .pop()
}

fn watch_revisions(
    field: &mut dyn WatchedField,
    pasted: &str,
    timing: Timing,
    mut wait: impl FnMut(Duration) -> bool,
    watch: &Mutex<FieldWatch>,
    deadline: Instant,
) -> Vec<Revision> {
    let mut initial = None;
    for attempt in 0..=timing.find_polls {
        match field.read() {
            Snapshot::Text(text) => {
                if let Some(tracker) = Tracker::new(&text, pasted) {
                    initial = Some((text, tracker));
                    break;
                }
            }
            Snapshot::Paused => {}
            Snapshot::Left | Snapshot::Cleared => {
                log::info!("learn: the field was left before the dictation showed in it");
                return Vec::new();
            }
        }
        if attempt == timing.find_polls || !wait(timing.poll) {
            break;
        }
    }
    let Some((text, tracker)) = initial else {
        log::info!(
            "learn: the pasted text ({} characters) is not in the field; not watching",
            pasted.chars().count()
        );
        return Vec::new();
    };

    let mut is_settled = {
        let mut state = watch.lock().unwrap_or_else(PoisonError::into_inner);
        state.begin(field.identity(), &text, tracker, deadline);
        state.stretches.len() == 1
    };
    let mut last = Some(text);
    let mut end = End::Timeout;
    for _ in 0..timing.watch_polls {
        let interval = if is_settled {
            timing.poll
        } else {
            timing.quick
        };
        if !wait(interval) {
            end = End::Stopped;
            break;
        }
        let snapshot = field.read();
        let mut state = watch.lock().unwrap_or_else(PoisonError::into_inner);
        let stretches = &mut state.stretches;
        stretches.retain(|stretch| stretch.deadline > Instant::now());
        if stretches.is_empty() {
            return Vec::new();
        }
        match snapshot {
            Snapshot::Text(text) => {
                if last.as_ref() == Some(&text) {
                    if !is_settled {
                        for stretch in stretches {
                            stretch.settled = stretch.current.clone();
                        }
                        is_settled = true;
                    }
                    continue;
                }
                let multiple = stretches.len() > 1;
                for stretch in stretches.iter_mut() {
                    stretch.current = if multiple {
                        stretch.current.advanced_among_pastes(&text)
                    } else {
                        stretch.current.advanced(&text)
                    };
                }
                if field.revision().is_none()
                    && stretches.iter().all(|s| s.current.kept() < MIN_KEPT_SHARE)
                {
                    end = End::Sent;
                    break;
                }
                if multiple {
                    stretches.retain(|s| s.current.kept() >= MIN_KEPT_SHARE);
                }
                last = Some(text);
                is_settled = false;
            }
            Snapshot::Paused => {
                if !is_settled {
                    for stretch in stretches {
                        stretch.current = stretch.settled.clone();
                    }
                }
                last = None;
                is_settled = true;
            }
            Snapshot::Cleared => {
                end = End::Sent;
                break;
            }
            Snapshot::Left => {
                end = End::Left;
                break;
            }
        }
    }
    if !field.submitted().unwrap_or(end == End::Sent) {
        log::info!("learn: the watch ended ({end:?}) without a send; nothing is learned");
        return Vec::new();
    }
    if let Some(revision) = field.revision() {
        return revision.into_iter().collect();
    }
    watch
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .stretches
        .drain(..)
        .filter_map(|stretch| stretch.settled.revision())
        .collect()
}

#[derive(Default)]
struct Delivery {
    sequence: u64,
    window: Option<(u32, isize)>,
    watch: Weak<Mutex<FieldWatch>>,
}

pub struct Learner<C: CoreApi, O: OverlayApi, P: FieldProbe> {
    core: Arc<C>,
    overlay: Arc<O>,
    probe: Arc<P>,
    generation: Arc<AtomicU64>,
    latest_delivery: Mutex<Delivery>,
    timing: Timing,
    language: LanguageCell,
    switch: LearnSwitch,
}

impl<C: CoreApi, O: OverlayApi, P: FieldProbe> Learner<C, O, P> {
    pub fn new(core: Arc<C>, overlay: Arc<O>, probe: Arc<P>) -> Self {
        Self {
            core,
            overlay,
            probe,
            generation: Arc::new(AtomicU64::new(0)),
            latest_delivery: Mutex::default(),
            timing: TIMING,
            language: LanguageCell::default(),
            switch: LearnSwitch::default(),
        }
    }

    pub fn with_switch(mut self, switch: LearnSwitch) -> Self {
        self.switch = switch;
        self
    }

    pub fn with_language(mut self, language: LanguageCell) -> Self {
        self.language = language;
        self
    }

    fn start(&self, text: &str, target: &Target) -> Option<JoinHandle<()>> {
        self.start_with_receipt(text, target, PasteReceipt::new())
    }

    fn start_with_receipt(
        &self,
        text: &str,
        target: &Target,
        mut receipt: PasteReceipt,
    ) -> Option<JoinHandle<()>> {
        if target.is_elevated {
            log::info!("learn: not watching an elevated window");
            return None;
        }
        let mut latest_delivery = self
            .latest_delivery
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if receipt.sequence <= latest_delivery.sequence {
            return None;
        }
        latest_delivery.sequence = receipt.sequence;
        #[cfg(windows)]
        handy_keys::cancel_edit_observations();
        let deadline = receipt.started + WATCH_LIMIT;
        let core = self.core.clone();
        let overlay = self.overlay.clone();
        let probe = self.probe.clone();
        let started = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let scope = WatchScope {
            deadline,
            generation: self.generation.clone(),
            started,
            #[cfg(windows)]
            input: receipt.input,
        };
        let window = Some((target.pid, target.hwnd));
        let previous = latest_delivery.watch.upgrade().and_then(|watch| {
            let previous =
                std::mem::take(&mut *watch.lock().unwrap_or_else(PoisonError::into_inner));
            (latest_delivery.window == window).then_some(previous)
        });
        let watch = Arc::new(Mutex::new(previous.unwrap_or_default()));
        latest_delivery.window = window;
        latest_delivery.watch = Arc::downgrade(&watch);
        drop(latest_delivery);
        #[cfg(any(windows, target_os = "macos"))]
        if target.pid == std::process::id() {
            crate::commands::tell_main_window(MainEvent::DictationPasted {
                text: text.to_owned(),
            });
            return None;
        }
        if !self.switch.get() {
            return None;
        }
        let timing = self.timing;
        let switch = self.switch.clone();
        let language = self.language.clone();
        let (text, target, read) = (text.to_owned(), target.clone(), receipt.read.take());
        Some(tokio::spawn(async move {
            let (found, revision) = oneshot::channel();
            let enabled = switch.clone();
            let thread = std::thread::Builder::new()
                .name("raphael-learn".to_owned())
                .spawn(move || {
                    let active = || scope.active() && enabled.get();
                    if let Some(read) = read {
                        let _ = read.recv();
                    }
                    if !active() {
                        drop(found.send(Vec::new()));
                        return;
                    }
                    let Some(mut field) = probe.after_paste(&target, &text, scope.clone()) else {
                        log::info!("learn: the focused field cannot be read; not watching");
                        drop(found.send(Vec::new()));
                        return;
                    };
                    let wait = |interval: Duration| {
                        std::thread::sleep(
                            interval.min(deadline.saturating_duration_since(Instant::now())),
                        );
                        active()
                    };
                    let result = if active() {
                        watch_revisions(field.as_mut(), &text, timing, wait, &watch, deadline)
                    } else {
                        Vec::new()
                    };
                    drop(field);
                    drop(found.send(if active() { result } else { Vec::new() }));
                });
            if let Err(err) = thread {
                log::error!("learn: could not start the watch: {err}");
                return;
            }
            let Ok(revisions) = revision.await else {
                log::error!("learn: the watch ended without an answer");
                return;
            };
            for revision in revisions {
                if !switch.get() {
                    break;
                }
                let (words, undo) = learn(core.as_ref(), &revision).await;
                if words.is_empty() {
                    continue;
                }
                let language = language.get();
                overlay.learned_batch(
                    &notices::learned(&words, &language),
                    &words,
                    undo.as_deref(),
                    &language,
                );
            }
        }))
    }
}

impl<C: CoreApi, O: OverlayApi, P: FieldProbe> AfterPaste for Learner<C, O, P> {
    fn pasted(&self, text: &str, target: &Target) {
        drop(self.start(text, target));
    }

    fn pasted_with_receipt(&self, text: &str, target: &Target, receipt: PasteReceipt) {
        drop(self.start_with_receipt(text, target, receipt));
    }

    fn dictation_started(&self) {
        #[cfg(windows)]
        handy_keys::cancel_edit_observations();
    }

    fn stop_watching(&self) {
        let mut delivery = self
            .latest_delivery
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        delivery.watch = Weak::new();
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.dictation_started();
    }
}

async fn learn<C: CoreApi>(core: &C, revision: &Revision) -> (Vec<String>, Option<String>) {
    let params = json!({
        "undoable": true,
        "hold_undo": true,
        "revision": { "pasted": revision.pasted, "sent": revision.sent },
    });
    match core.call("dictionary.learn", params).await {
        Ok(reply) => (
            reply
                .get("learned")
                .and_then(Value::as_array)
                .map(|words| {
                    words
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default(),
            reply.get("undo").and_then(Value::as_str).map(str::to_owned),
        ),
        Err(err) => {
            log::warn!("learn: dictionary.learn failed: {err}");
            (Vec::new(), None)
        }
    }
}

#[cfg(test)]
impl<C: CoreApi, O: OverlayApi, P: FieldProbe> Learner<C, O, P> {
    pub fn quick(core: Arc<C>, overlay: Arc<O>, probe: Arc<P>) -> Self {
        let switch = LearnSwitch::default();
        switch.set(true);
        Self {
            timing: Timing {
                poll: Duration::ZERO,
                quick: Duration::ZERO,
                find_polls: 2,
                watch_polls: 20,
            },
            switch,
            ..Self::new(core, overlay, probe)
        }
    }

    pub fn switch(&self) -> LearnSwitch {
        self.switch.clone()
    }

    pub fn generation(&self) -> Arc<AtomicU64> {
        self.generation.clone()
    }
}

#[cfg(all(test, windows))]
mod limited_tests {
    use std::cell::RefCell;

    use super::*;

    fn limited(app: &str) -> MainEvent {
        MainEvent::LearnLimited {
            app: app.to_owned(),
            reason: "accessibility_off".to_owned(),
        }
    }

    #[test]
    fn the_identifiers_the_main_window_knows_do_not_change() {
        assert_eq!(LimitReason::AccessibilityOff.id(), "accessibility_off");
    }

    #[test]
    fn each_limit_is_reported_once_per_session() {
        let told = Mutex::new(Told::default());
        let sent = RefCell::new(Vec::new());
        for _ in 0..3 {
            report_once(&told, "vscode", LimitReason::AccessibilityOff, |event| {
                sent.borrow_mut().push(event);
            });
        }
        report_once(&told, "cursor", LimitReason::AccessibilityOff, |event| {
            sent.borrow_mut().push(event);
        });
        report_once(&told, "vscode", LimitReason::AccessibilityOff, |event| {
            sent.borrow_mut().push(event);
        });
        assert_eq!(*sent.borrow(), [limited("vscode"), limited("cursor")]);
    }
}

#[cfg(test)]
pub mod fake {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    use super::{FieldProbe, Snapshot, WatchedField};
    use crate::paste::Target;

    #[derive(Clone, Debug)]
    pub enum Step {
        Read(Snapshot),
        NewDictationThen(String),
    }

    pub fn text(text: &str) -> Step {
        Step::Read(Snapshot::Text(text.to_owned()))
    }

    #[derive(Default)]
    pub struct FakeProbe {
        steps: Option<Vec<Step>>,
        pub reads: Arc<AtomicUsize>,
        pub asked: Mutex<Vec<Target>>,
        pub generation: Mutex<Option<Arc<AtomicU64>>>,
    }

    impl FakeProbe {
        pub fn reading(steps: Vec<Step>) -> Self {
            Self {
                steps: Some(steps),
                ..Self::default()
            }
        }

        pub fn unreadable() -> Self {
            Self::default()
        }

        pub fn reads(&self) -> usize {
            self.reads.load(Ordering::SeqCst)
        }
    }

    struct FakeField {
        steps: VecDeque<Step>,
        reads: Arc<AtomicUsize>,
        generation: Option<Arc<AtomicU64>>,
    }

    impl WatchedField for FakeField {
        fn read(&mut self) -> Snapshot {
            self.reads.fetch_add(1, Ordering::SeqCst);
            match self.steps.pop_front() {
                Some(Step::Read(snapshot)) => snapshot,
                Some(Step::NewDictationThen(text)) => {
                    if let Some(generation) = &self.generation {
                        generation.fetch_add(1, Ordering::SeqCst);
                    }
                    Snapshot::Text(text)
                }
                None => Snapshot::Left,
            }
        }
    }

    impl FieldProbe for FakeProbe {
        fn focused(&self, target: &Target) -> Option<Box<dyn WatchedField>> {
            self.asked.lock().unwrap().push(target.clone());
            let steps = self.steps.clone()?;
            Some(Box::new(FakeField {
                steps: steps.into(),
                reads: self.reads.clone(),
                generation: self.generation.lock().unwrap().clone(),
            }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::{FakeProbe, Step, text};
    use super::*;
    use crate::overlay::{Mode, Progress};
    use crate::rpc::RpcError;
    use std::sync::Mutex;

    const PASTED: &str = "我昨天買了一支新的首機，拍照很漂亮，電池也很耐用，整體來說我很滿意";

    fn scope() -> WatchScope {
        WatchScope {
            deadline: Instant::now() + WATCH_LIMIT,
            generation: Arc::new(AtomicU64::new(7)),
            started: 7,
            #[cfg(windows)]
            input: None,
        }
    }

    #[test]
    fn discovery_and_reads_share_the_generation_and_the_paste_deadline() {
        let mut scope = scope();
        assert!(scope.active());
        scope.generation.fetch_add(1, Ordering::SeqCst);
        assert!(!scope.active());
        scope.generation.store(7, Ordering::SeqCst);
        scope.deadline = Instant::now() - Duration::from_secs(1);
        assert!(!scope.active());
    }

    fn fixed() -> String {
        PASTED.replacen("首機", "手提電話", 1)
    }

    struct Script(Vec<Snapshot>, usize);

    impl WatchedField for Script {
        fn read(&mut self) -> Snapshot {
            self.1 += 1;
            if self.0.is_empty() {
                Snapshot::Left
            } else {
                self.0.remove(0)
            }
        }
    }

    fn t(text: &str) -> Snapshot {
        Snapshot::Text(text.to_owned())
    }

    const QUICK: Timing = Timing {
        poll: Duration::ZERO,
        quick: Duration::ZERO,
        find_polls: 2,
        watch_polls: 10,
    };

    struct Timed {
        clock: std::rc::Rc<std::cell::Cell<Duration>>,
        script: Vec<(Duration, String)>,
    }

    impl WatchedField for Timed {
        fn read(&mut self) -> Snapshot {
            let now = self.clock.get();
            let text = self
                .script
                .iter()
                .rev()
                .find(|(from, _)| *from <= now)
                .map(|(_, text)| text.clone())
                .unwrap_or_default();
            Snapshot::Text(text)
        }
    }

    fn watch_timed(
        script: &[(u64, &str)],
        deadline: Duration,
    ) -> (Option<Revision>, Vec<Duration>) {
        let clock = std::rc::Rc::new(std::cell::Cell::new(Duration::ZERO));
        let mut field = Timed {
            clock: clock.clone(),
            script: script
                .iter()
                .map(|(ms, text)| (Duration::from_millis(*ms), (*text).to_owned()))
                .collect(),
        };
        let mut waits = Vec::new();
        let revision = watch(&mut field, PASTED, TIMING, |interval| {
            waits.push(interval);
            clock.set(clock.get() + interval);
            clock.get() < deadline
        });
        (revision, waits)
    }

    #[test]
    fn a_fix_sent_a_moment_after_it_was_typed_is_learned() {
        let fixed = fixed();
        let (revision, _) = watch_timed(&[(0, PASTED), (2_300, &fixed), (2_750, "")], WATCH_LIMIT);
        assert_eq!(pasted_and_sent(&revision), Some((PASTED, fixed.as_str())));
    }

    #[test]
    fn the_watch_looks_again_soon_while_the_text_changes_and_rests_once_it_settles() {
        let fixed = fixed();
        let half = fixed.replacen("手提電話", "手提", 1);
        let (revision, waits) = watch_timed(
            &[(0, PASTED), (1_200, &half), (1_350, &fixed), (5_000, "")],
            WATCH_LIMIT,
        );
        assert_eq!(pasted_and_sent(&revision), Some((PASTED, fixed.as_str())));
        let ms: Vec<u128> = waits.iter().map(Duration::as_millis).collect();
        assert_eq!(ms[..5], [500, 500, 500, 100, 500], "{ms:?}");
        assert!(ms.iter().all(|&wait| wait == 100 || wait == 500), "{ms:?}");
    }

    #[test]
    fn a_long_review_sent_after_the_first_minute_is_learned() {
        let fixed = fixed();
        let (revision, _) =
            watch_timed(&[(0, PASTED), (70_000, &fixed), (80_000, "")], WATCH_LIMIT);
        assert_eq!(pasted_and_sent(&revision), Some((PASTED, fixed.as_str())));
        let (revision, waits) = watch_timed(&[(0, PASTED), (70_000, &fixed)], WATCH_LIMIT);
        assert!(revision.is_none());
        assert!(waits.iter().sum::<Duration>() >= WATCH_LIMIT);
    }

    #[test]
    fn the_reads_last_the_whole_watch_even_at_the_quick_rate() {
        assert!(TIMING.quick < TIMING.poll);
        assert!(TIMING.quick * TIMING.watch_polls >= WATCH_LIMIT);
    }

    #[test]
    fn a_short_name_corrected_in_a_normal_field_is_kept_before_submission() {
        let pasted = "Please use Sample Tool Ex";
        let mut field = Script(
            vec![
                t(pasted),
                t("Please use SampleToolX"),
                t("Please use SampleToolX"),
                t(""),
                t("Unrelated output"),
            ],
            0,
        );
        let revision = watch(&mut field, pasted, QUICK, |_| true);
        assert_eq!(
            pasted_and_sent(&revision),
            Some((pasted, "Please use SampleToolX"))
        );
        assert_eq!(field.1, 4, "never read output after a cleared field");
    }

    fn pasted_and_sent(revision: &Option<Revision>) -> Option<(&str, &str)> {
        revision
            .as_ref()
            .map(|r| (r.pasted.as_str(), r.sent.as_str()))
    }

    #[test]
    fn the_text_before_the_field_was_cleared_is_the_final_one() {
        let fixed = fixed();
        let mut field = Script(
            vec![t(PASTED), t(&fixed), t(&fixed), t(""), t("下一則訊息")],
            0,
        );
        let revision = watch(&mut field, PASTED, QUICK, |_| true);
        assert_eq!(pasted_and_sent(&revision), Some((PASTED, fixed.as_str())));
        assert_eq!(field.1, 4, "no read after the send");
    }

    #[test]
    fn a_send_after_a_half_typed_read_uses_the_last_stable_text() {
        let fixed = fixed();
        let half = fixed.replacen("手提電話", "手提", 1);
        let mut field = Script(vec![t(PASTED), t(&fixed), t(&fixed), t(&half), t("")], 0);
        let revision = watch(&mut field, PASTED, QUICK, |_| true);
        assert_eq!(pasted_and_sent(&revision), Some((PASTED, fixed.as_str())));
        assert_eq!(field.1, 5);
    }

    #[test]
    fn text_that_was_never_stable_before_the_send_is_not_learned() {
        let mut field = Script(vec![t(PASTED), t(&fixed()), t("")], 0);
        assert!(watch(&mut field, PASTED, QUICK, |_| true).is_none());
        let (typo, right) = (PASTED.replacen("首機", "守機", 1), fixed());
        let mut field = Script(vec![t(PASTED), t(&typo), t(&typo), t(&right), t("")], 0);
        let revision = watch(&mut field, PASTED, QUICK, |_| true);
        assert_eq!(pasted_and_sent(&revision), Some((PASTED, typo.as_str())));
    }

    #[test]
    fn the_watch_waits_for_the_pasted_text_to_show_up() {
        let fixed = fixed();
        let mut field = Script(vec![t(""), t(PASTED), t(&fixed), t(&fixed), t("")], 0);
        let revision = watch(&mut field, PASTED, QUICK, |_| true);
        assert_eq!(pasted_and_sent(&revision), Some((PASTED, fixed.as_str())));
    }

    #[test]
    fn a_field_that_never_shows_the_text_is_given_up() {
        let mut field = Script(vec![t(""), t(""), t(""), t(PASTED), t(&fixed())], 0);
        assert!(watch(&mut field, PASTED, QUICK, |_| true).is_none());
        assert_eq!(field.1, 3, "find_polls + 1 reads");
    }

    #[test]
    fn leaving_the_field_learns_nothing() {
        let fixed = fixed();
        let mut field = Script(vec![t(PASTED), t(&fixed), t(&fixed), Snapshot::Paused], 0);
        assert!(watch(&mut field, PASTED, QUICK, |_| true).is_none());
        assert_eq!(field.1, 5, "the field closed without regaining focus");
    }

    #[test]
    fn returning_to_the_field_resumes_from_the_last_agreed_read() {
        let fixed = fixed();
        let half = fixed.replacen("手提電話", "手提", 1);
        let mut field = Script(
            vec![
                t(PASTED),
                t(&fixed),
                t(&fixed),
                t(&half),
                Snapshot::Paused,
                t(&half),
                t(""),
            ],
            0,
        );
        let revision = watch(&mut field, PASTED, QUICK, |_| true);
        assert_eq!(pasted_and_sent(&revision), Some((PASTED, fixed.as_str())));
        let mut field = Script(
            vec![t(PASTED), Snapshot::Paused, t(&fixed), t(&fixed), t("")],
            0,
        );
        let revision = watch(&mut field, PASTED, QUICK, |_| true);
        assert_eq!(pasted_and_sent(&revision), Some((PASTED, fixed.as_str())));
    }

    #[test]
    fn a_send_button_clearing_the_held_field_uses_only_the_last_agreed_text() {
        let fixed = fixed();
        let mut field = Script(
            vec![
                t(PASTED),
                t(&fixed),
                t(&fixed),
                t(&fixed.replacen("手提電話", "手", 1)),
                held_read(|| Focus::SameWindow, || Some(fixed.clone())),
                held_read(|| Focus::SameWindow, || Some(String::new())),
            ],
            0,
        );
        let revision = watch(&mut field, PASTED, QUICK, |_| true);
        assert_eq!(pasted_and_sent(&revision), Some((PASTED, fixed.as_str())));
    }

    #[test]
    fn focus_staying_in_another_window_until_the_deadline_learns_nothing() {
        let mut reads = vec![t(PASTED), t(&fixed()), t(&fixed())];
        reads.extend((0..10).map(|_| held_read(|| Focus::Away, || panic!("background read"))));
        let mut field = Script(reads, 0);
        assert!(watch(&mut field, PASTED, QUICK, |_| true).is_none());
        assert_eq!(field.1, 1 + QUICK.watch_polls as usize);
    }

    #[test]
    fn a_window_change_during_the_read_cannot_make_an_empty_field_a_send() {
        let mut focus = [Focus::Field, Focus::Away].into_iter();
        assert_eq!(
            held_read(|| focus.next().unwrap(), || Some(String::new())),
            Snapshot::Paused
        );
    }

    #[test]
    fn the_watch_ends_after_its_time_and_learns_nothing_from_an_unsent_field() {
        let fixed = fixed();
        let mut reads = vec![t(PASTED), t(&fixed)];
        reads.extend(std::iter::repeat_n(t(&fixed), 20));
        let mut field = Script(reads, 0);
        assert!(watch(&mut field, PASTED, QUICK, |_| true).is_none());
        assert_eq!(field.1, 1 + QUICK.watch_polls as usize);
    }

    #[test]
    fn a_new_dictation_stops_the_watch_and_learns_nothing() {
        let fixed = fixed();
        let mut field = Script(vec![t(PASTED), t(&fixed), t(&fixed), t(PASTED)], 0);
        let mut waits = 0;
        let revision = watch(&mut field, PASTED, QUICK, |_| {
            waits += 1;
            waits < 3
        });
        assert!(revision.is_none());
        assert_eq!(field.1, 3);
    }

    #[test]
    fn a_keyboard_source_keeps_its_per_key_history_through_submission() {
        use super::keystrokes::Keystrokes;
        use handy_keys::EditEvent;

        const ENGLISH: &str = "Please ask Allice about the release plan today.";
        struct KeyboardField {
            keys: Keystrokes,
            step: usize,
        }
        impl WatchedField for KeyboardField {
            fn read(&mut self) -> Snapshot {
                self.step += 1;
                match self.step {
                    1 => Snapshot::Text(ENGLISH.to_owned()),
                    2 => {
                        for _ in 0..30 {
                            self.keys.apply(EditEvent::Left { shift: false });
                        }
                        for _ in 0..6 {
                            self.keys.apply(EditEvent::Backspace);
                        }
                        for byte in b"Alice" {
                            self.keys.apply(EditEvent::Ascii(*byte));
                        }
                        self.keys.apply(EditEvent::Enter);
                        Snapshot::Text(self.keys.text().unwrap().to_owned())
                    }
                    _ => Snapshot::Left,
                }
            }
            fn revision(&self) -> Option<Option<Revision>> {
                Some(self.keys.revision())
            }
            fn submitted(&self) -> Option<bool> {
                Some(self.keys.is_complete())
            }
        }
        let mut field = KeyboardField {
            keys: Keystrokes::new(ENGLISH).unwrap(),
            step: 0,
        };
        let revision = watch(&mut field, ENGLISH, QUICK, |_| true);
        assert_eq!(
            pasted_and_sent(&revision),
            Some((ENGLISH, "Please ask Alice about the release plan today."))
        );
        assert_eq!(field.step, 3);
    }

    #[derive(Default)]
    struct Core {
        replies: Mutex<Vec<(String, Value)>>,
        calls: Mutex<Vec<(String, Value)>>,
    }

    impl Core {
        fn on(self, method: &str, reply: Value) -> Self {
            self.replies
                .lock()
                .unwrap()
                .push((method.to_owned(), reply));
            self
        }

        fn calls(&self, method: &str) -> Vec<Value> {
            let calls = self.calls.lock().unwrap();
            calls
                .iter()
                .filter(|(m, _)| m == method)
                .map(|(_, p)| p.clone())
                .collect()
        }
    }

    impl CoreApi for Core {
        async fn call(&self, method: &str, params: Value) -> Result<Value, RpcError> {
            self.calls.lock().unwrap().push((method.to_owned(), params));
            let replies = self.replies.lock().unwrap();
            let reply = replies
                .iter()
                .find(|(m, _)| m == method)
                .map(|(_, r)| r.clone());
            Ok(reply.unwrap_or_else(|| json!({})))
        }
    }

    #[derive(Default)]
    struct Overlay(Mutex<Vec<String>>, AtomicU64);

    impl OverlayApi for Overlay {
        fn show(&self, _: Mode) {}
        fn greet(&self, _: &str) {}
        fn set_mode(&self, _: Mode) {}
        fn think_quietly(&self, _: &[&str]) {}
        fn level(&self, _: f32) {}
        fn notice(&self, text: &str) {
            self.0.lock().unwrap().push(text.to_owned());
        }
        fn learned_notice(&self, text: &str) {
            self.1.fetch_add(1, Ordering::SeqCst);
            self.notice(text);
        }
        fn say(&self, _: &str, _: &str) {}
        fn ask(&self, _: &crate::overlay::AskPrompt) {}
        fn hide(&self) {}
        fn progress(&self, _: Progress) {}
    }

    fn target(process_name: &str) -> Target {
        Target {
            hwnd: 42,
            pid: 7,
            process_name: process_name.to_owned(),
            is_elevated: false,
        }
    }

    type Fixture = (
        Arc<Core>,
        Arc<Overlay>,
        Arc<FakeProbe>,
        Learner<Core, Overlay, FakeProbe>,
    );

    fn learner(core: Core, probe: FakeProbe) -> Fixture {
        let (core, overlay, probe) = (
            Arc::new(core),
            Arc::new(Overlay::default()),
            Arc::new(probe),
        );
        let learner = Learner::quick(core.clone(), overlay.clone(), probe.clone());
        *probe.generation.lock().unwrap() = Some(learner.generation());
        (core, overlay, probe, learner)
    }

    fn sent_field() -> FakeProbe {
        FakeProbe::reading(vec![text(PASTED), text(&fixed()), text(&fixed()), text("")])
    }

    async fn run(learner: &Learner<Core, Overlay, FakeProbe>, target: &Target) {
        if let Some(task) = learner.start(PASTED, target) {
            task.await.unwrap();
        }
    }

    #[tokio::test]
    async fn a_correction_is_learned_and_reported_once() {
        let core = Core::default().on("dictionary.learn", json!({"learned": ["手提電話"]}));
        let (core, overlay, probe, learner) = learner(core, sent_field());
        run(&learner, &target("LINE.exe")).await;
        assert_eq!(
            core.calls("dictionary.learn"),
            [
                json!({"undoable": true, "hold_undo": true, "revision": {"pasted": PASTED, "sent": fixed()}})
            ]
        );
        assert_eq!(
            *overlay.0.lock().unwrap(),
            ["《了。「手提電話」已加入詞典。》".to_owned()],
            "one line, in the default language"
        );
        assert_eq!(probe.asked.lock().unwrap()[0].process_name, "LINE.exe");
    }

    #[tokio::test]
    async fn the_learned_words_are_named_in_the_interface_language() {
        for (language, expected) in [
            ("ja", "《了。「手提電話」を辞書に追加しました。》"),
            ("en", "《Understood. “手提電話” added to the dictionary.》"),
        ] {
            let core = Core::default().on("dictionary.learn", json!({"learned": ["手提電話"]}));
            let (_, overlay, _, learner) = learner(core, sent_field());
            let cell = LanguageCell::default();
            cell.set(language);
            let learner = learner.with_language(cell);
            run(&learner, &target("LINE.exe")).await;
            assert_eq!(
                *overlay.0.lock().unwrap(),
                [expected.to_owned()],
                "{language}"
            );
        }
    }

    #[tokio::test]
    async fn confirmed_words_use_the_dedicated_learned_notice_route() {
        let core = Core::default().on("dictionary.learn", json!({"learned": ["Wordnote"]}));
        let (_, overlay, _, learner) = learner(core, sent_field());
        run(&learner, &target("notepad.exe")).await;
        assert_eq!(overlay.1.load(Ordering::SeqCst), 1);
        assert_eq!(overlay.0.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn an_older_identical_paste_cannot_cancel_the_newer_watch() {
        let older = PasteReceipt::new();
        let newer = PasteReceipt::new();
        assert!(older.sequence < newer.sequence);
        let (core, _, probe, learner) = learner(Core::default(), sent_field());
        let target = target("notepad.exe");
        let newest = learner.start_with_receipt(PASTED, &target, newer).unwrap();
        let generation = learner.generation.load(Ordering::SeqCst);
        assert!(learner.start_with_receipt(PASTED, &target, older).is_none());
        assert_eq!(learner.generation.load(Ordering::SeqCst), generation);
        newest.await.unwrap();
        assert_eq!(probe.asked.lock().unwrap().len(), 1);
        assert_eq!(core.calls("dictionary.learn").len(), 1);
    }

    #[tokio::test]
    async fn the_field_is_looked_for_once_the_pasted_text_was_read() {
        let (core, _, probe, learner) = learner(Core::default(), sent_field());
        let mut receipt = PasteReceipt::new();
        let until_read = receipt.until_read();
        let watch = learner
            .start_with_receipt(PASTED, &target("notepad.exe"), receipt)
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(probe.asked.lock().unwrap().is_empty());
        drop(until_read);
        watch.await.unwrap();
        assert_eq!(probe.asked.lock().unwrap().len(), 1);
        assert_eq!(core.calls("dictionary.learn").len(), 1);
    }

    const SECOND: &str = "Please ask Allice to check the plan tomorrow.";

    #[test]
    fn a_second_paste_does_not_extend_the_deadline_of_the_first() {
        let mut state = FieldWatch::default();
        let identity = || Some(FieldId::Runtime(vec![1]));
        state.begin(
            identity(),
            PASTED,
            Tracker::new(PASTED, PASTED).unwrap(),
            Instant::now(),
        );
        let combined = format!("{PASTED} {SECOND}");
        state.begin(
            identity(),
            &combined,
            Tracker::new(&combined, SECOND).unwrap(),
            Instant::now() + WATCH_LIMIT,
        );
        assert_eq!(state.stretches.len(), 1);
        let sent = combined.replace("Allice", "Alice");
        let second = state.stretches[0]
            .current
            .advanced(&sent)
            .revision()
            .unwrap();
        assert_eq!(second.pasted, SECOND);
    }

    async fn two_dictations(second_id: i32, first_edited: bool) -> Vec<Value> {
        struct Editor {
            id: i32,
            reads: Script,
            pause: Option<(oneshot::Sender<()>, std::sync::mpsc::Receiver<()>)>,
        }
        impl WatchedField for Editor {
            fn identity(&self) -> Option<FieldId> {
                Some(FieldId::Runtime(vec![self.id]))
            }

            fn read(&mut self) -> Snapshot {
                if self.reads.0.is_empty()
                    && let Some((ready, resume)) = self.pause.take()
                {
                    ready.send(()).unwrap();
                    resume.recv_timeout(Duration::from_secs(10)).unwrap();
                    return t("");
                }
                self.reads.read()
            }
        }
        struct Editors(Mutex<Vec<Editor>>);
        impl FieldProbe for Editors {
            fn focused(&self, _: &Target) -> Option<Box<dyn WatchedField>> {
                Some(Box::new(self.0.lock().unwrap().remove(0)))
            }
        }
        let (ready, waiting) = oneshot::channel();
        let (resume, paused) = std::sync::mpsc::channel();
        let first_read = if first_edited {
            fixed()
        } else {
            PASTED.to_owned()
        };
        let combined = format!("{first_read} {SECOND}");
        let sent = format!("{} {SECOND}", fixed()).replace("Allice", "Alice");
        let probe = Editors(Mutex::new(vec![
            Editor {
                id: 1,
                reads: Script(vec![t(PASTED), t(&first_read), t(&first_read)], 0),
                pause: Some((ready, paused)),
            },
            Editor {
                id: second_id,
                reads: Script(vec![t(&combined), t(&sent), t(&sent), t("")], 0),
                pause: None,
            },
        ]));
        let core = Arc::new(Core::default());
        let learner = Learner::quick(core.clone(), Arc::new(Overlay::default()), Arc::new(probe));
        let target = target("notepad.exe");
        let first = learner.start(PASTED, &target).unwrap();
        waiting.await.unwrap();
        learner.dictation_started();
        assert!(core.calls("dictionary.learn").is_empty());
        let second = learner.start(SECOND, &target).unwrap();
        resume.send(()).unwrap();
        first.await.unwrap();
        second.await.unwrap();
        core.calls("dictionary.learn")
            .into_iter()
            .map(|params| params["revision"].clone())
            .collect()
    }

    #[tokio::test]
    async fn a_second_dictation_in_the_same_field_learns_both_stretches_at_send() {
        assert_eq!(
            two_dictations(1, true).await,
            [
                json!({"pasted": PASTED, "sent": fixed()}),
                json!({"pasted": SECOND, "sent": SECOND.replace("Allice", "Alice")}),
            ]
        );
    }

    #[tokio::test]
    async fn both_stretches_can_be_corrected_between_the_same_two_reads() {
        assert_eq!(
            two_dictations(1, false).await,
            [
                json!({"pasted": PASTED, "sent": fixed()}),
                json!({"pasted": SECOND, "sent": SECOND.replace("Allice", "Alice")}),
            ]
        );
    }

    #[tokio::test]
    async fn a_second_dictation_in_another_field_of_the_same_window_ends_the_first_watch() {
        assert_eq!(
            two_dictations(2, true).await,
            [json!({"pasted": SECOND, "sent": SECOND.replace("Allice", "Alice")})]
        );
    }

    #[tokio::test]
    async fn learning_does_not_ask_the_core_whether_it_may() {
        let core = Core::default()
            .on(
                "settings.get",
                json!({"settings": {"learn_corrections": false}}),
            )
            .on("dictionary.learn", json!({"learned": ["手提電話"]}));
        let (core, overlay, probe, learner) = learner(core, sent_field());
        run(&learner, &target("notepad.exe")).await;
        assert!(core.calls("settings.get").is_empty());
        assert_eq!(probe.asked.lock().unwrap().len(), 1);
        assert_eq!(core.calls("dictionary.learn").len(), 1);
        assert_eq!(overlay.0.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn with_learning_off_no_field_is_watched_and_nothing_is_sent() {
        let core = Core::default().on("dictionary.learn", json!({"learned": ["手提電話"]}));
        let (core, overlay, probe, learner) = learner(core, sent_field());
        learner.switch().set(false);
        assert!(learner.start(PASTED, &target("LINE.exe")).is_none());
        assert!(probe.asked.lock().unwrap().is_empty());
        assert!(core.calls("dictionary.learn").is_empty());
        assert!(overlay.0.lock().unwrap().is_empty());
        learner.switch().set(true);
        run(&learner, &target("LINE.exe")).await;
        assert_eq!(core.calls("dictionary.learn").len(), 1);
    }

    #[test]
    fn learning_is_off_until_the_owner_turns_it_on() {
        assert!(!LearnSwitch::default().get());
    }

    #[tokio::test]
    async fn elevated_windows_are_not_watched() {
        let (core, _, probe, learner) = learner(Core::default(), sent_field());
        let elevated = Target {
            is_elevated: true,
            ..target("notepad.exe")
        };
        assert!(learner.start(PASTED, &elevated).is_none());
        assert!(probe.asked.lock().unwrap().is_empty());
        assert!(core.calls("dictionary.learn").is_empty());
    }

    #[tokio::test]
    async fn terminals_are_probed_after_a_paste() {
        let (core, _, probe, learner) = learner(Core::default(), sent_field());
        run(&learner, &target("WindowsTerminal.exe")).await;
        assert_eq!(probe.asked.lock().unwrap().len(), 1);
        assert_eq!(core.calls("dictionary.learn").len(), 1);
    }

    #[tokio::test]
    async fn an_unreadable_field_learns_nothing() {
        let (core, overlay, _, learner) = learner(Core::default(), FakeProbe::unreadable());
        run(&learner, &target("notepad.exe")).await;
        assert!(core.calls("dictionary.learn").is_empty());
        assert!(overlay.0.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn cancellation_during_discovery_prevents_the_first_text_read() {
        struct CancellingProbe(Arc<std::sync::atomic::AtomicUsize>);
        struct UnusedField(Arc<std::sync::atomic::AtomicUsize>);
        impl WatchedField for UnusedField {
            fn read(&mut self) -> Snapshot {
                self.0.fetch_add(1, Ordering::SeqCst);
                t(PASTED)
            }
        }
        impl FieldProbe for CancellingProbe {
            fn focused(&self, _: &Target) -> Option<Box<dyn WatchedField>> {
                unreachable!()
            }
            fn after_paste(
                &self,
                _: &Target,
                _: &str,
                scope: WatchScope,
            ) -> Option<Box<dyn WatchedField>> {
                scope.generation.fetch_add(1, Ordering::SeqCst);
                assert!(!scope.active());
                Some(Box::new(UnusedField(self.0.clone())))
            }
        }
        let reads = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let core = Arc::new(Core::default());
        let learner = Learner::quick(
            core.clone(),
            Arc::new(Overlay::default()),
            Arc::new(CancellingProbe(reads.clone())),
        );
        learner
            .start(PASTED, &target("Code.exe"))
            .unwrap()
            .await
            .unwrap();
        assert_eq!(reads.load(Ordering::SeqCst), 0);
        assert!(core.calls("dictionary.learn").is_empty());
    }

    #[tokio::test]
    async fn no_corrections_no_call() {
        let probe = FakeProbe::reading(vec![text(PASTED), text(PASTED), text("")]);
        let (core, _, _, learner) = learner(Core::default(), probe);
        run(&learner, &target("notepad.exe")).await;
        assert!(core.calls("dictionary.learn").is_empty());
    }

    #[tokio::test]
    async fn nothing_new_in_the_dictionary_no_notice() {
        let core = Core::default().on("dictionary.learn", json!({"learned": []}));
        let (core, overlay, _, learner) = learner(core, sent_field());
        run(&learner, &target("notepad.exe")).await;
        assert_eq!(core.calls("dictionary.learn").len(), 1);
        assert!(overlay.0.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_new_dictation_ends_the_watch_and_learns_nothing_from_an_unsent_field() {
        let core = Core::default().on("dictionary.learn", json!({"learned": ["手提電話"]}));
        let probe = FakeProbe::reading(vec![
            text(PASTED),
            text(&fixed()),
            text(&fixed()),
            Step::NewDictationThen(fixed()),
            text(PASTED),
        ]);
        let (core, overlay, probe, learner) = learner(core, probe);
        run(&learner, &target("notepad.exe")).await;
        assert_eq!(probe.reads(), 4, "no read after the new dictation");
        assert!(
            core.calls("dictionary.learn").is_empty(),
            "the message was not sent"
        );
        assert_eq!(overlay.1.load(Ordering::SeqCst), 0);
        assert!(overlay.0.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_focus_move_or_the_end_of_the_watch_learns_nothing() {
        let core = Core::default().on("dictionary.learn", json!({"learned": ["手提電話"]}));
        let moved = FakeProbe::reading(vec![text(PASTED), text(&fixed()), text(&fixed())]);
        let (core, overlay, _, moved_on) = learner(core, moved);
        run(&moved_on, &target("notepad.exe")).await;
        assert!(core.calls("dictionary.learn").is_empty());
        let mut open = vec![text(PASTED)];
        open.extend(std::iter::repeat_n(text(&fixed()), 40));
        let (core, _, _, timed_out) = learner(Core::default(), FakeProbe::reading(open));
        run(&timed_out, &target("notepad.exe")).await;
        assert!(core.calls("dictionary.learn").is_empty());
        assert!(overlay.0.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn several_words_get_one_notice() {
        let core = Core::default().on("dictionary.learn", json!({"learned": ["手機", "Wordnote"]}));
        let (_, overlay, _, learner) = learner(core, sent_field());
        run(&learner, &target("notepad.exe")).await;
        assert_eq!(
            overlay.0.lock().unwrap()[0],
            "《了。「手機」、「Wordnote」已加入詞典。》"
        );
    }
}
