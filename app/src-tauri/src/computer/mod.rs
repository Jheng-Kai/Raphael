pub mod keys;
pub mod policy;
pub mod tree;
pub mod watch;

#[cfg(any(windows, target_os = "macos"))]
mod app;
#[cfg(target_os = "macos")]
mod ax;
#[cfg(windows)]
mod uia;

#[cfg(any(windows, target_os = "macos"))]
pub use app::spawn;

#[cfg(windows)]
type SystemDesktop = uia::UiaDesktop;
#[cfg(target_os = "macos")]
type SystemDesktop = ax::AxDesktop;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};

use keys::Chord;
use tree::Entry;

pub const MAX_TEXT_CHARS: usize = 1000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    Gone,
    Stale,
    Password,
    Elevated,
    RefusedApp,
    OwnWindow,
    BadRequest,
    KeysNotAllowed,
    Stopped,
    Handoff,
    Focus,
    Unconfirmed,
    Watch,
    Closes,
    Failed,
}

impl Failure {
    pub fn kind(self) -> &'static str {
        match self {
            Failure::Gone => "gone",
            Failure::Stale => "stale",
            Failure::Password => "password",
            Failure::Elevated => "elevated",
            Failure::RefusedApp => "refused_app",
            Failure::OwnWindow => "own_window",
            Failure::BadRequest => "bad_request",
            Failure::KeysNotAllowed => "keys_not_allowed",
            Failure::Stopped => "stopped",
            Failure::Handoff => "handoff",
            Failure::Focus => "focus",
            Failure::Unconfirmed => "unconfirmed",
            Failure::Watch => "watch",
            Failure::Closes => "closes",
            Failure::Failed => "failed",
        }
    }
}

#[derive(Debug, Default)]
pub struct Runs {
    active: Mutex<Option<(String, u64)>>,
    live: Arc<AtomicU64>,
    given: AtomicU64,
    refused: Mutex<Option<(String, u64)>>,
    unwatched: Arc<AtomicU64>,
}

impl Runs {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn begin(&self, run: &str) {
        let generation = self.given.fetch_add(1, Ordering::SeqCst) + 1;
        let mut active = crate::rpc::lock(&self.active);
        *crate::rpc::lock(&self.refused) = None;
        *active = Some((run.to_owned(), generation));
        self.live.store(generation, Ordering::SeqCst);
    }

    pub fn is_active(&self, run: &str) -> bool {
        matches!(crate::rpc::lock(&self.active).as_ref(), Some((id, _)) if id == run)
    }

    pub fn end(&self, run: &str) -> bool {
        let mut active = crate::rpc::lock(&self.active);
        if matches!(active.as_ref(), Some((id, _)) if id != run) {
            return false;
        }
        self.live.store(0, Ordering::SeqCst);
        *active = None;
        true
    }

    pub fn revoke(&self) {
        self.live.store(0, Ordering::SeqCst);
        *crate::rpc::lock(&self.active) = None;
    }

    pub fn refuse(&self, run: &str) {
        let mut active = crate::rpc::lock(&self.active);
        let Some((id, generation)) = active.take_if(|(id, _)| id.as_str() == run) else {
            return;
        };
        self.unwatched.store(generation, Ordering::SeqCst);
        self.live.store(0, Ordering::SeqCst);
        *crate::rpc::lock(&self.refused) = Some((id, generation));
    }

    pub fn ticket(&self, run: Option<&str>) -> Ticket {
        let active = crate::rpc::lock(&self.active);
        let refused = crate::rpc::lock(&self.refused);
        let generation = match (active.as_ref(), refused.as_ref(), run) {
            (Some((id, generation)), _, Some(run)) if id == run => *generation,
            (None, Some((id, generation)), Some(run)) if id == run => *generation,
            _ => 0,
        };
        Ticket {
            live: self.live.clone(),
            unwatched: self.unwatched.clone(),
            generation,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Ticket {
    live: Arc<AtomicU64>,
    unwatched: Arc<AtomicU64>,
    generation: u64,
}

impl Ticket {
    pub fn is_live(&self) -> bool {
        self.generation != 0 && self.live.load(Ordering::SeqCst) == self.generation
    }

    pub fn check(&self) -> Result<(), Failure> {
        if self.is_live() {
            Ok(())
        } else if self.generation != 0 && self.unwatched.load(Ordering::SeqCst) == self.generation {
            Err(Failure::Watch)
        } else {
            Err(Failure::Stopped)
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WindowInfo {
    pub id: i64,
    pub pid: u32,
    pub exe: String,
    pub name: String,
    pub title: String,
    pub class: String,
    pub foreground: bool,
    pub elevated: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    Click,
    Type(String),
    Keys(Chord),
    Scroll(Direction),
    Focus,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Up,
    Down,
    Left,
    Right,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Step {
    pub window: i64,
    pub element: Option<u32>,
    pub action: Action,
    pub confirmed: bool,
    pub cleared: Vec<String>,
}

impl Step {
    pub fn hands_over(&self, name: &str) -> bool {
        if self.cleared.is_empty() {
            return policy::is_handoff_name(name);
        }
        let name = policy::clean(name, tree::Caps::default().name_chars);
        name.ends_with('…') || !self.cleared.iter().any(|cleared| *cleared == name)
    }
}

pub trait Desktop: Send + Sync + 'static {
    fn windows(&self) -> Vec<WindowInfo>;
    fn window(&self, id: i64) -> Option<WindowInfo>;
    fn look(&self, id: i64, ticket: &Ticket) -> Result<(Vec<Entry>, bool), Failure>;
    fn act(&self, step: &Step, ticket: &Ticket) -> Result<&'static str, Failure>;
    fn focus(&self, id: i64, ticket: &Ticket) -> Result<(), Failure>;
    fn forget(&self);
}

pub struct Service<D: Desktop> {
    desktop: D,
    own_pid: u32,
}

impl<D: Desktop> Service<D> {
    pub fn new(desktop: D, own_pid: u32) -> Self {
        Self { desktop, own_pid }
    }

    pub fn desktop(&self) -> &D {
        &self.desktop
    }

    pub fn handle(
        &self,
        op: &str,
        args: &Value,
        allowed: &[String],
        ticket: &Ticket,
    ) -> Result<Value, Failure> {
        if !matches!(op, "apps" | "look" | "act" | "focus" | "check") {
            return Err(Failure::BadRequest);
        }
        ticket.check()?;
        match op {
            "check" => Ok(json!({})),
            "apps" => Ok(self.apps(allowed)),
            "look" => {
                let window = self.checked(window_arg(args)?)?;
                let (entries, truncated) = self.desktop.look(window.id, ticket)?;
                Ok(json!({
                    "window": window.id,
                    "app": {"exe": window.exe, "name": window.name},
                    "title": window.title,
                    "elements": entries,
                    "truncated": truncated,
                    "always_allowed": allowed.contains(&window.exe),
                }))
            }
            "act" => {
                let step = parse_step(args)?;
                self.checked(step.window)?;
                let method = self.desktop.act(&step, ticket)?;
                Ok(json!({ "method": method }))
            }
            _ => {
                let window = self.checked(window_arg(args)?)?;
                self.desktop.focus(window.id, ticket)?;
                Ok(json!({}))
            }
        }
    }

    fn apps(&self, allowed: &[String]) -> Value {
        let windows: Vec<Value> = self
            .desktop
            .windows()
            .into_iter()
            .filter(|w| {
                w.pid != self.own_pid && !w.exe.is_empty() && !policy::is_shell_class(&w.class)
            })
            .map(|w| {
                json!({
                    "id": w.id,
                    "exe": w.exe,
                    "name": w.name,
                    "title": w.title,
                    "foreground": w.foreground,
                    "always_allowed": allowed.contains(&w.exe),
                })
            })
            .collect();
        json!({ "windows": windows })
    }

    fn checked(&self, id: i64) -> Result<WindowInfo, Failure> {
        let window = self.desktop.window(id).ok_or(Failure::Gone)?;
        if window.pid == self.own_pid {
            return Err(Failure::OwnWindow);
        }
        if policy::is_refused(&window.exe) {
            return Err(Failure::RefusedApp);
        }
        if window.elevated {
            return Err(Failure::Elevated);
        }
        Ok(window)
    }
}

fn window_arg(args: &Value) -> Result<i64, Failure> {
    args.get("window")
        .and_then(Value::as_i64)
        .filter(|id| *id > 0)
        .ok_or(Failure::BadRequest)
}

pub fn breaks_lines(text: &str) -> bool {
    text.contains(['\n', '\r'])
}

pub fn parse_step(args: &Value) -> Result<Step, Failure> {
    let window = window_arg(args)?;
    let element = match args.get("element") {
        None | Some(Value::Null) => None,
        Some(value) => Some(
            value
                .as_u64()
                .and_then(|id| u32::try_from(id).ok())
                .filter(|id| *id > 0)
                .ok_or(Failure::BadRequest)?,
        ),
    };
    let text = |name: &str| args.get(name).and_then(Value::as_str);
    let action = match text("action") {
        Some("click") => Action::Click,
        Some("focus") => Action::Focus,
        Some("type") => {
            let typed = text("text")
                .filter(|t| !t.is_empty())
                .ok_or(Failure::BadRequest)?;
            if typed.chars().count() > MAX_TEXT_CHARS
                || typed
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
            {
                return Err(Failure::BadRequest);
            }
            Action::Type(typed.to_owned())
        }
        Some("keys") => {
            let chord = text("keys").ok_or(Failure::BadRequest)?;
            Action::Keys(keys::parse_chord(chord).map_err(|_| Failure::KeysNotAllowed)?)
        }
        Some("scroll") => Action::Scroll(match text("direction").unwrap_or("down") {
            "up" => Direction::Up,
            "down" => Direction::Down,
            "left" => Direction::Left,
            "right" => Direction::Right,
            _ => return Err(Failure::BadRequest),
        }),
        _ => return Err(Failure::BadRequest),
    };
    if element.is_none() && matches!(action, Action::Click | Action::Scroll(_) | Action::Focus) {
        return Err(Failure::BadRequest);
    }
    Ok(Step {
        window,
        element,
        action,
        confirmed: args.get("confirmed") == Some(&Value::Bool(true)),
        cleared: args
            .get("cleared")
            .and_then(Value::as_array)
            .map(|names| {
                names
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default(),
    })
}

fn core_id(value: Option<&Value>) -> Option<String> {
    let id = value?.as_str()?;
    (id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())).then(|| id.to_owned())
}

#[derive(Clone, Debug, PartialEq)]
pub struct Request {
    pub id: String,
    pub op: String,
    pub args: Value,
    pub run: Option<String>,
}

pub fn parse_request(params: &Value) -> Option<Request> {
    let id = core_id(params.get("id"))?;
    let op = params.get("op")?.as_str()?;
    let args = params.get("args").cloned().unwrap_or_else(|| json!({}));
    args.is_object().then(|| Request {
        id,
        op: op.to_owned(),
        args,
        run: core_id(params.get("run")),
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Phase {
    Begin(String),
    Step(String),
    Pause,
    End(Option<String>),
}

const MAX_LINE_CHARS: usize = 120;

pub fn parse_state(params: &Value) -> Option<(Phase, String)> {
    let line = params
        .get("line")
        .and_then(Value::as_str)
        .map(|line| policy::clean(line, MAX_LINE_CHARS))
        .filter(|line| !line.is_empty());
    let run = core_id(params.get("run"))?;
    let phase = match params.get("phase")?.as_str()? {
        "begin" => Phase::Begin(line?),
        "step" => Phase::Step(line?),
        "pause" => Phase::Pause,
        "end" => Phase::End(line),
        _ => return None,
    };
    Some((phase, run))
}

pub fn reply(id: &str, outcome: Result<Value, Failure>) -> Value {
    match outcome {
        Ok(result) => json!({ "id": id, "ok": true, "result": result }),
        Err(failure) => json!({ "id": id, "ok": false, "error": failure.kind() }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWN: u32 = 100;
    const RUN: &str = "0123456789abcdef0123456789abcdef";
    const OTHER_RUN: &str = "fedcba9876543210fedcba9876543210";

    fn live() -> Ticket {
        let runs = Runs::new();
        runs.begin(RUN);
        runs.ticket(Some(RUN))
    }

    fn window(id: i64, pid: u32, exe: &str) -> WindowInfo {
        WindowInfo {
            id,
            pid,
            exe: exe.to_owned(),
            name: policy::fallback_name(exe),
            title: format!("title of {id}"),
            class: "AppWindow".to_owned(),
            foreground: id == 1,
            elevated: false,
        }
    }

    #[derive(Default)]
    struct FakeDesktop {
        windows: Vec<WindowInfo>,
        steps: Mutex<Vec<Step>>,
        looks: Mutex<Vec<i64>>,
        focused: Mutex<Vec<i64>>,
    }

    impl Desktop for FakeDesktop {
        fn windows(&self) -> Vec<WindowInfo> {
            self.windows.clone()
        }
        fn window(&self, id: i64) -> Option<WindowInfo> {
            self.windows.iter().find(|w| w.id == id).cloned()
        }
        fn look(&self, id: i64, _ticket: &Ticket) -> Result<(Vec<Entry>, bool), Failure> {
            self.looks.lock().unwrap().push(id);
            let shot = tree::build(tree::tests::calculator(), tree::Caps::default(), || false);
            Ok((shot.entries, shot.truncated))
        }
        fn act(&self, step: &Step, _ticket: &Ticket) -> Result<&'static str, Failure> {
            self.steps.lock().unwrap().push(step.clone());
            Ok("invoke")
        }
        fn focus(&self, id: i64, _ticket: &Ticket) -> Result<(), Failure> {
            self.focused.lock().unwrap().push(id);
            Ok(())
        }
        fn forget(&self) {}
    }

    fn service() -> Service<FakeDesktop> {
        let mut shell = window(5, 7, "explorer.exe");
        shell.class = "Shell_TrayWnd".to_owned();
        let mut admin = window(6, 8, "mmcadmin.exe");
        admin.elevated = true;
        Service::new(
            FakeDesktop {
                windows: vec![
                    window(1, 10, "calculatorapp.exe"),
                    window(2, OWN, "raphael.exe"),
                    window(3, 11, "cmd.exe"),
                    shell,
                    admin,
                ],
                ..FakeDesktop::default()
            },
            OWN,
        )
    }

    #[test]
    fn the_listing_leaves_out_raphaels_own_windows_and_the_shells() {
        let service = service();
        let listed = service
            .handle(
                "apps",
                &json!({}),
                &["calculatorapp.exe".to_owned()],
                &live(),
            )
            .unwrap();
        let ids: Vec<i64> = listed["windows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| w["id"].as_i64().unwrap())
            .collect();
        assert_eq!(ids, [1, 3, 6]);
        assert_eq!(listed["windows"][0]["always_allowed"], true);
        assert_eq!(listed["windows"][1]["always_allowed"], false);
        assert_eq!(listed["windows"][0]["title"], "title of 1");
    }

    #[test]
    fn a_look_is_sent_without_any_password_and_with_the_app() {
        let service = service();
        let look = service
            .handle("look", &json!({"window": 1}), &[], &live())
            .unwrap();
        assert_eq!(look["window"], 1);
        assert_eq!(
            look["app"],
            json!({"exe": "calculatorapp.exe", "name": "calculatorapp"})
        );
        assert_eq!(look["always_allowed"], false);
        assert!(!look.to_string().contains("hunter2"));
        assert!(look["elements"].as_array().unwrap().len() >= 4);
    }

    #[test]
    fn own_refused_elevated_and_gone_windows_are_never_touched() {
        let service = service();
        for (window, failure) in [
            (2, Failure::OwnWindow),
            (3, Failure::RefusedApp),
            (6, Failure::Elevated),
            (99, Failure::Gone),
        ] {
            for (op, args) in [
                ("look", json!({"window": window})),
                ("focus", json!({"window": window})),
                (
                    "act",
                    json!({"window": window, "element": 1, "action": "click"}),
                ),
            ] {
                assert_eq!(
                    service.handle(op, &args, &[], &live()),
                    Err(failure),
                    "{op} {window}"
                );
            }
        }
        assert!(service.desktop().steps.lock().unwrap().is_empty());
        assert!(service.desktop().looks.lock().unwrap().is_empty());
    }

    #[test]
    fn a_step_is_read_and_checked_before_it_reaches_the_desktop() {
        let service = service();
        let done = service
            .handle(
                "act",
                &json!({"window": 1, "element": 3, "action": "click"}),
                &[],
                &live(),
            )
            .unwrap();
        assert_eq!(done, json!({"method": "invoke"}));
        let keys = parse_step(&json!({"window": 1, "action": "keys", "keys": "Ctrl+S"})).unwrap();
        assert!(matches!(keys.action, Action::Keys(chord) if chord.ctrl));
        let typed =
            parse_step(&json!({"window": 1, "element": null, "action": "type", "text": "12*34"}))
                .unwrap();
        assert_eq!(typed.action, Action::Type("12*34".into()));
        let scroll = parse_step(&json!({"window": 1, "element": 2, "action": "scroll"})).unwrap();
        assert_eq!(scroll.action, Action::Scroll(Direction::Down));
    }

    #[test]
    fn a_step_of_the_wrong_shape_or_with_keys_outside_the_allowlist_is_refused() {
        for (args, failure) in [
            (
                json!({"window": 1, "action": "keys", "keys": "Win+L"}),
                Failure::KeysNotAllowed,
            ),
            (
                json!({"window": 1, "action": "keys", "keys": "Alt+Tab"}),
                Failure::KeysNotAllowed,
            ),
            (json!({"window": 1, "action": "click"}), Failure::BadRequest),
            (
                json!({"window": 1, "element": 0, "action": "click"}),
                Failure::BadRequest,
            ),
            (
                json!({"window": 1, "element": -2, "action": "click"}),
                Failure::BadRequest,
            ),
            (
                json!({"window": 1, "action": "type", "text": ""}),
                Failure::BadRequest,
            ),
            (
                json!({"window": 1, "action": "type", "text": "字".repeat(1001)}),
                Failure::BadRequest,
            ),
            (
                json!({"window": 1, "element": 2, "action": "scroll", "direction": "sideways"}),
                Failure::BadRequest,
            ),
            (
                json!({"window": 1, "element": 2, "action": "drag"}),
                Failure::BadRequest,
            ),
            (
                json!({"window": "1", "action": "focus"}),
                Failure::BadRequest,
            ),
            (
                json!({"action": "click", "element": 1}),
                Failure::BadRequest,
            ),
        ] {
            assert_eq!(parse_step(&args), Err(failure), "{args}");
        }
        assert_eq!(
            service().handle("teleport", &json!({}), &[], &live()),
            Err(Failure::BadRequest)
        );
    }

    #[test]
    fn requests_and_states_are_read_with_suspicion() {
        let id = "0123456789abcdef0123456789abcdef";
        assert_eq!(
            parse_request(&json!({"id": id, "op": "apps", "args": {}, "run": RUN})),
            Some(Request {
                id: id.to_owned(),
                op: "apps".to_owned(),
                args: json!({}),
                run: Some(RUN.to_owned()),
            })
        );
        for run in [json!(null), json!("short"), json!(7)] {
            let request = parse_request(&json!({"id": id, "op": "apps", "run": run})).unwrap();
            assert_eq!(request.run, None, "{run}");
        }
        for bad in [
            json!({"id": "short", "op": "apps"}),
            json!({"id": id, "op": 3}),
            json!({"id": id, "op": "apps", "args": [1]}),
            json!({"op": "apps"}),
        ] {
            assert_eq!(parse_request(&bad), None, "{bad}");
        }
        let state = |phase: Phase| Some((phase, RUN.to_owned()));
        assert_eq!(
            parse_state(&json!({"phase": "begin", "line": "《告。操作中：開始》", "run": RUN})),
            state(Phase::Begin("《告。操作中：開始》".into()))
        );
        assert_eq!(
            parse_state(&json!({"phase": "step", "line": "a\nb", "run": RUN})),
            state(Phase::Step("a b".into()))
        );
        assert_eq!(
            parse_state(&json!({"phase": "pause", "line": null, "run": RUN})),
            state(Phase::Pause)
        );
        assert_eq!(
            parse_state(&json!({"phase": "end", "line": null, "run": RUN})),
            state(Phase::End(None))
        );
        assert_eq!(parse_state(&json!({"phase": "step", "run": RUN})), None);
        assert_eq!(
            parse_state(&json!({"phase": "dance", "line": "x", "run": RUN})),
            None
        );
        assert_eq!(parse_state(&json!({"phase": "end", "line": null})), None);
    }

    #[test]
    fn a_reply_says_the_result_or_the_kind() {
        assert_eq!(
            reply("a", Ok(json!({"method": "invoke"}))),
            json!({"id": "a", "ok": true, "result": {"method": "invoke"}})
        );
        assert_eq!(
            reply("a", Err(Failure::Password)),
            json!({"id": "a", "ok": false, "error": "password"})
        );
        for failure in [
            Failure::Gone,
            Failure::Stale,
            Failure::Password,
            Failure::Elevated,
            Failure::RefusedApp,
            Failure::OwnWindow,
            Failure::BadRequest,
            Failure::KeysNotAllowed,
            Failure::Stopped,
            Failure::Handoff,
            Failure::Focus,
            Failure::Unconfirmed,
            Failure::Watch,
            Failure::Closes,
            Failure::Failed,
        ] {
            assert!(
                failure
                    .kind()
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c == '_')
            );
        }
    }

    #[test]
    fn a_ticket_is_live_only_while_its_run_is_the_shells() {
        let runs = Runs::new();
        assert!(!runs.ticket(Some(RUN)).is_live(), "before any begin");
        runs.begin(RUN);
        let ticket = runs.ticket(Some(RUN));
        assert!(ticket.is_live() && ticket.check().is_ok());
        assert!(!runs.ticket(Some(OTHER_RUN)).is_live(), "another run's");
        assert!(!runs.ticket(None).is_live(), "of no run");
        assert!(runs.end(RUN));
        assert_eq!(ticket.check(), Err(Failure::Stopped));
        runs.begin(RUN);
        assert!(!ticket.is_live());
        assert!(runs.ticket(Some(RUN)).is_live());
    }

    #[test]
    fn the_late_end_of_a_replaced_run_leaves_the_newer_one_alone() {
        let runs = Runs::new();
        runs.begin(RUN);
        let old = runs.ticket(Some(RUN));
        runs.begin(OTHER_RUN);
        let new = runs.ticket(Some(OTHER_RUN));
        assert!(!old.is_live(), "replaced");
        assert!(!runs.end(RUN));
        assert!(new.is_live() && runs.is_active(OTHER_RUN));
        assert!(runs.end(OTHER_RUN));
        assert!(!new.is_live() && !runs.is_active(OTHER_RUN));
    }

    #[test]
    fn the_owners_own_input_revokes_the_run_at_once() {
        let runs = Runs::new();
        runs.begin(RUN);
        let ticket = runs.ticket(Some(RUN));
        runs.revoke();
        assert!(!ticket.is_live());
        assert!(
            !runs.ticket(Some(RUN)).is_live(),
            "no new ticket for it either"
        );
        assert!(!runs.is_active(RUN));
        assert!(runs.end(RUN));
    }

    #[test]
    fn a_request_of_a_run_that_ended_never_reaches_the_desktop() {
        let service = service();
        let runs = Runs::new();
        runs.begin(RUN);
        let ticket = runs.ticket(Some(RUN));
        runs.end(RUN);
        for (op, args) in [
            ("apps", json!({})),
            ("look", json!({"window": 1})),
            ("focus", json!({"window": 1})),
            ("act", json!({"window": 1, "element": 3, "action": "click"})),
            (
                "act",
                json!({"window": 1, "action": "keys", "keys": "Enter", "confirmed": true}),
            ),
        ] {
            assert_eq!(
                service.handle(op, &args, &[], &ticket),
                Err(Failure::Stopped),
                "{op}"
            );
        }
        let desktop = service.desktop();
        assert!(desktop.steps.lock().unwrap().is_empty());
        assert!(desktop.looks.lock().unwrap().is_empty());
        assert!(desktop.focused.lock().unwrap().is_empty());
        assert_eq!(Failure::Stopped.kind(), "stopped");
    }

    #[test]
    fn a_check_says_whether_the_run_is_the_shells_and_does_nothing() {
        let service = service();
        let runs = Runs::new();
        runs.begin(RUN);
        assert_eq!(
            service.handle("check", &json!({}), &[], &runs.ticket(Some(RUN))),
            Ok(json!({}))
        );
        assert_eq!(
            service.handle("check", &json!({}), &[], &runs.ticket(Some(OTHER_RUN))),
            Err(Failure::Stopped)
        );
        runs.refuse(RUN);
        assert_eq!(
            service.handle("check", &json!({}), &[], &runs.ticket(Some(RUN))),
            Err(Failure::Watch)
        );
        let desktop = service.desktop();
        assert!(desktop.steps.lock().unwrap().is_empty());
        assert!(desktop.looks.lock().unwrap().is_empty());
        assert!(desktop.focused.lock().unwrap().is_empty());
    }

    #[test]
    fn a_run_that_cannot_be_watched_does_nothing_and_says_why() {
        let service = service();
        let runs = Runs::new();
        runs.begin(RUN);
        let early = runs.ticket(Some(RUN));
        runs.refuse(RUN);
        assert!(
            !runs.is_active(RUN),
            "no state of it shows 「操作中」 again"
        );
        for ticket in [early, runs.ticket(Some(RUN))] {
            assert!(!ticket.is_live());
            for (op, args) in [
                ("apps", json!({})),
                ("look", json!({"window": 1})),
                (
                    "act",
                    json!({"window": 1, "element": 3, "action": "click", "confirmed": true}),
                ),
            ] {
                assert_eq!(
                    service.handle(op, &args, &[], &ticket),
                    Err(Failure::Watch),
                    "{op}"
                );
            }
        }
        assert!(service.desktop().steps.lock().unwrap().is_empty());
        assert!(service.desktop().looks.lock().unwrap().is_empty());
        assert_eq!(runs.ticket(Some(OTHER_RUN)).check(), Err(Failure::Stopped));
        runs.begin(OTHER_RUN);
        assert!(runs.ticket(Some(OTHER_RUN)).is_live());
        assert_eq!(runs.ticket(Some(RUN)).check(), Err(Failure::Stopped));
        assert_eq!(Failure::Watch.kind(), "watch");
    }

    #[test]
    fn a_step_says_whether_the_owner_said_yes_to_it() {
        let step = |extra: Value| {
            let mut args = json!({"window": 1, "action": "type", "text": "a\nb"});
            args.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            parse_step(&args).unwrap().confirmed
        };
        assert!(step(json!({"confirmed": true})));
        assert!(!step(json!({})));
        assert!(!step(json!({"confirmed": "true"})));
        assert!(!step(json!({"confirmed": 1})));
        assert!(breaks_lines("a\nb") && breaks_lines("a\r") && !breaks_lines("a\tb"));
    }

    #[test]
    fn a_step_says_whether_the_second_look_cleared_its_words() {
        let step = |extra: Value| {
            let mut args = json!({"window": 1, "element": 2, "action": "click"});
            args.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            parse_step(&args).unwrap()
        };
        let cleared = step(json!({"cleared": ["Payment history"]}));
        assert!(
            !cleared.hands_over("Payment history") && !cleared.hands_over("  Payment\nhistory ")
        );
        assert!(
            cleared.hands_over("Pay") && cleared.hands_over("Amount") && cleared.hands_over("")
        );
        assert!(!cleared.confirmed);
        let plain = step(json!({}));
        assert!(plain.hands_over("Payment history") && !plain.hands_over("Amount"));
        assert!(step(json!({"cleared": true})).hands_over("Payment history"));
        assert!(step(json!({"cleared": "Payment history"})).hands_over("Payment history"));
        let long = "Payment history ".repeat(10);
        let cut = policy::clean(&long, tree::Caps::default().name_chars);
        assert!(step(json!({"cleared": [cut]})).hands_over(&long));
    }

    #[test]
    fn typed_text_with_a_control_character_that_could_be_a_key_is_refused() {
        for text in ["a\u{1b}b", "a\u{8}", "\u{7f}", "a\u{0}", "\u{85}"] {
            assert_eq!(
                parse_step(&json!({"window": 1, "action": "type", "text": text})),
                Err(Failure::BadRequest),
                "{text:?}"
            );
        }
        for text in ["a\tb", "a\nb", "a\r\nb", "七 seven"] {
            assert!(
                parse_step(&json!({"window": 1, "action": "type", "text": text})).is_ok(),
                "{text:?}"
            );
        }
    }
}
