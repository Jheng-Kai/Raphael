use std::collections::VecDeque;
#[cfg(any(debug_assertions, test))]
use std::ffi::OsString;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdout, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::sync::watch;

#[path = "core_stderr.rs"]
mod stderr;

pub use crate::rpc::CoreApi;
use crate::rpc::{
    CORE_EXITED, NOTIFICATION_BACKLOG, Notification, Notifications, RpcClient, RpcError, lock,
};

pub const CORE_READY: &str = "core.ready";
pub const CORE_RESTARTED: &str = "core.restarted";
pub const CORE_DOWN: &str = "core.down";
pub const CORE_GONE: &str = "core.gone";

type ExitHook = Box<dyn Fn() + Send + Sync>;

const PROTOCOL_VERSION: u64 = 1;
const HELLO_TIMEOUT: Duration = Duration::from_secs(300);
const UPDATE_STOP_WAIT: Duration = Duration::from_secs(8);
const STARTUP_NOTIFICATION_BACKLOG: usize = NOTIFICATION_BACKLOG - 1;

const TURN_TIMEOUT_S: u64 = 30 * 24 * 3600;

pub fn timeout_for(method: &str) -> Duration {
    let seconds = match method {
        "core.hello" => return HELLO_TIMEOUT,
        "agent.ask" | "agent.confirm" => TURN_TIMEOUT_S,
        "integrations.connect" => 1080,
        "connectors.connect" => 780,
        "chatgpt.sign_in" => 600,
        "models.ensure"
        | "models.local_use"
        | "skills.library.list"
        | "skills.library.import"
        | "skills.library.update"
        | "members.skills.import"
        | "members.skills.update"
        | "members.template" => 3600,
        _ => 600,
    };
    Duration::from_secs(seconds)
}

pub fn dictation_stop_timeout(recorded: Duration) -> Duration {
    timeout_for("dictation.stop") + recorded / 3
}

pub fn tidy_timeout(chars: usize) -> Duration {
    timeout_for("dictation.tidy") + Duration::from_secs((chars / 10) as u64)
}

#[derive(Debug, Clone)]
pub struct CoreCommand {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
}

#[cfg(any(debug_assertions, test))]
const PYTHON_OVERRIDE: &str = "RAPHAEL_CORE_PYTHON";

pub fn resolve_app_core_command(app: &tauri::AppHandle) -> Result<CoreCommand, String> {
    use tauri::Manager;

    #[cfg(debug_assertions)]
    let mut command = resolve_core_command()?;
    #[cfg(not(debug_assertions))]
    let mut command = {
        let resources = app
            .path()
            .resource_dir()
            .map_err(|err| format!("could not locate the packaged core's resources: {err}"))?;
        packaged_command_in(&resources)?
    };
    let logs = app
        .path()
        .app_log_dir()
        .map_err(|err| format!("could not locate this app's logs: {err}"))?;
    command.env.push((
        "RAPHAEL_LOG_PATH".to_owned(),
        logs.join("raphael.log").display().to_string(),
    ));
    Ok(command)
}

#[cfg(any(debug_assertions, test))]
pub fn resolve_core_command() -> Result<CoreCommand, String> {
    command_in(&repo_root()?, std::env::var_os(PYTHON_OVERRIDE))
}

#[cfg(any(debug_assertions, test))]
fn repo_root() -> Result<PathBuf, String> {
    let manifest_dir = env!("CARGO_MANIFEST_DIR");
    Path::new(manifest_dir)
        .ancestors()
        .nth(2)
        .map(Path::to_path_buf)
        .ok_or_else(|| format!("{manifest_dir} is not two levels below the repo root"))
}

#[cfg(any(debug_assertions, test))]
fn command_in(repo: &Path, python: Option<OsString>) -> Result<CoreCommand, String> {
    let core_dir = repo.join("core");
    if !core_dir.is_dir() {
        return Err(format!(
            "the core's directory {} does not exist",
            core_dir.display()
        ));
    }
    let program = match python.filter(|python| !python.is_empty()) {
        Some(python) => PathBuf::from(python),
        None => {
            let venv_python = venv_python(&core_dir.join(".venv"));
            if !venv_python.is_file() {
                return Err(format!(
                    "the core's Python {} does not exist: run `uv sync` in {}, or set \
                     {PYTHON_OVERRIDE} to another interpreter",
                    venv_python.display(),
                    core_dir.display()
                ));
            }
            venv_python
        }
    };
    let source = core_dir.join("src").display().to_string();
    Ok(CoreCommand {
        program,
        args: vec!["-m".to_owned(), "raphael_core".to_owned()],
        cwd: core_dir,
        env: vec![
            ("PYTHONIOENCODING".to_owned(), "utf-8".to_owned()),
            ("PYTHONPATH".to_owned(), source),
        ],
    })
}

#[cfg(any(debug_assertions, test))]
fn venv_python(venv: &Path) -> PathBuf {
    if cfg!(windows) {
        venv.join("Scripts").join("python.exe")
    } else {
        venv.join("bin").join("python")
    }
}

pub(crate) const PACKAGED_CORE: &str = if cfg!(windows) {
    "raphael-core.exe"
} else {
    "raphael-core"
};

#[cfg(any(not(debug_assertions), test))]
fn packaged_command_in(resources: &Path) -> Result<CoreCommand, String> {
    let core_dir = resources.join("core");
    let program = core_dir.join(PACKAGED_CORE);
    if !program.is_file() {
        return Err(format!(
            "the packaged core executable {} does not exist: reinstall Raphael",
            program.display()
        ));
    }
    let runtime_dir = core_dir.join("_internal");
    if !runtime_dir.is_dir() {
        return Err(format!(
            "the packaged core runtime directory {} does not exist: reinstall Raphael",
            runtime_dir.display()
        ));
    }
    Ok(CoreCommand {
        program,
        args: Vec::new(),
        cwd: core_dir,
        env: vec![("PYTHONIOENCODING".to_owned(), "utf-8".to_owned())],
    })
}

#[derive(Debug, Clone, Copy)]
struct RestartPolicy {
    delay: Duration,
    max_restarts: usize,
    window: Duration,
    hello_timeout: Duration,
}

impl RestartPolicy {
    const DEFAULT: Self = Self {
        delay: Duration::from_secs(1),
        max_restarts: 5,
        window: Duration::from_secs(60),
        hello_timeout: HELLO_TIMEOUT,
    };
}

struct RestartBudget {
    max: usize,
    window: Duration,
    taken: VecDeque<Instant>,
}

impl RestartBudget {
    fn new(max: usize, window: Duration) -> Self {
        Self {
            max,
            window,
            taken: VecDeque::new(),
        }
    }

    fn allow(&mut self, now: Instant) -> bool {
        while let Some(&oldest) = self.taken.front() {
            if now.saturating_duration_since(oldest) < self.window {
                break;
            }
            self.taken.pop_front();
        }
        if self.taken.len() >= self.max {
            return false;
        }
        self.taken.push_back(now);
        true
    }
}

#[cfg(windows)]
pub(crate) mod job {
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
        JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_BASIC_LIMIT_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, SetInformationJobObject,
    };
    use windows::core::PCWSTR;

    pub struct Job(HANDLE);

    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn new() -> Result<Self, String> {
            let handle = unsafe { CreateJobObjectW(None, PCWSTR::null()) }
                .map_err(|err| format!("could not create the Job Object: {err}"))?;
            let job = Self(handle);

            let limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
                BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION {
                    LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                        | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION
                        | JOB_OBJECT_LIMIT_BREAKAWAY_OK,
                    ..Default::default()
                },
                ..Default::default()
            };
            unsafe {
                SetInformationJobObject(
                    job.0,
                    JobObjectExtendedLimitInformation,
                    (&raw const limits).cast(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            }
            .map_err(|err| format!("could not set up the Job Object: {err}"))?;
            Ok(job)
        }

        pub fn add(&self, child: &Child) -> Result<(), String> {
            unsafe { AssignProcessToJobObject(self.0, HANDLE(child.as_raw_handle())) }
                .map_err(|err| err.to_string())
        }

        pub fn add_current(&self) -> Result<(), String> {
            unsafe {
                AssignProcessToJobObject(
                    self.0,
                    windows::Win32::System::Threading::GetCurrentProcess(),
                )
            }
            .map_err(|err| err.to_string())
        }

        #[cfg(test)]
        pub fn handle(&self) -> HANDLE {
            self.0
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            let _ = unsafe { CloseHandle(self.0) };
        }
    }
}

#[cfg(not(windows))]
mod job {
    use std::process::Child;

    pub struct Job;

    impl Job {
        pub fn new() -> Result<Self, String> {
            Ok(Self)
        }

        pub fn add(&self, _child: &Child) -> Result<(), String> {
            Ok(())
        }
    }
}

use job::Job;

#[cfg(windows)]
fn hide_console_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

enum Phase {
    Starting {
        generation: u64,
        held: VecDeque<Notification>,
    },
    Ready(u64, Value),
    StartupRefused(u64, RpcError),
    Gone,
    Down,
}

struct Shared {
    command: CoreCommand,
    policy: RestartPolicy,
    rpc: RpcClient,
    phase: watch::Sender<Phase>,
    job: Job,
    child: Mutex<Option<Child>>,
    stopping: AtomicBool,
    restart: tokio::sync::Mutex<()>,
    exit_hooks: Mutex<Vec<ExitHook>>,
}

impl Shared {
    fn is_stopping(&self) -> bool {
        self.stopping.load(Ordering::SeqCst)
    }

    fn handle_line(&self, generation: u64, line: &str) {
        let Some(notification) = self.rpc.handle_line_for(generation, line) else {
            return;
        };
        self.phase.send_if_modified(|phase| {
            match phase {
                Phase::Starting {
                    generation: current,
                    held,
                } if *current == generation => {
                    if held.len() == STARTUP_NOTIFICATION_BACKLOG {
                        held.pop_front();
                        log::warn!("discarded the oldest core startup notification: queue full");
                    }
                    held.push_back(notification);
                }
                Phase::Ready(current, _) if *current == generation => {
                    self.rpc.notify_for(generation, notification);
                }
                _ => {}
            }
            false
        });
    }

    fn child_runs(&self) -> bool {
        let state = lock(&self.child).as_mut().map(Child::try_wait);
        matches!(state, Some(Ok(None)))
    }

    fn kill_child(&self) {
        if let Some(child) = lock(&self.child).as_mut() {
            let _ = child.kill();
        }
    }

    fn reap_child(&self) -> Option<ExitStatus> {
        let mut child = lock(&self.child).take()?;
        for _ in 0..20 {
            match child.try_wait() {
                Ok(Some(status)) => return Some(status),
                Ok(None) => thread::sleep(Duration::from_millis(10)),
                Err(_) => break,
            }
        }
        kill_and_reap(&mut child)
    }

    fn shut_down(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        self.rpc.set_writer(None);
        self.kill_child();
    }
}

fn kill_and_reap(child: &mut Child) -> Option<ExitStatus> {
    let _ = child.kill();
    child.wait().ok()
}

fn spawn_core(shared: &Arc<Shared>, exits: &mpsc::Sender<()>) -> Result<u64, String> {
    let command = &shared.command;
    let mut process = Command::new(&command.program);
    process
        .args(&command.args)
        .current_dir(&command.cwd)
        .envs(command.env.iter().map(|(name, value)| (name, value)))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    hide_console_window(&mut process);
    #[cfg(target_os = "macos")]
    crate::macos::shell_path::configure(&mut process);

    log::info!(
        "starting the core: {} {}",
        command.program.display(),
        command.args.join(" ")
    );
    let mut child = process.spawn().map_err(|err| {
        format!(
            "could not start {} in {}: {err}",
            command.program.display(),
            command.cwd.display()
        )
    })?;
    let (Some(stdin), Some(stdout), Some(stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        kill_and_reap(&mut child);
        return Err("the core was started without its pipes".to_owned());
    };

    if let Err(err) = shared.job.add(&child) {
        if matches!(child.try_wait(), Ok(Some(_))) {
            log::warn!("the core exited before it could join its Job Object ({err})");
        } else {
            kill_and_reap(&mut child);
            return Err(format!("could not put the core in its Job Object: {err}"));
        }
    }

    {
        let mut slot = lock(&shared.child);
        if shared.is_stopping() {
            kill_and_reap(&mut child);
            return Err("the core is being shut down".to_owned());
        }
        *slot = Some(child);
    }

    shared.rpc.set_writer(Some(Box::new(stdin)));
    let generation = shared.rpc.advance_generation();
    shared.phase.send_replace(Phase::Starting {
        generation,
        held: VecDeque::new(),
    });
    let threads = thread::Builder::new()
        .name("core-stderr".to_owned())
        .spawn(move || log_stderr(stderr))
        .and_then(|_| {
            let (shared, exits) = (shared.clone(), exits.clone());
            thread::Builder::new()
                .name("core-stdout".to_owned())
                .spawn(move || read_stdout(&shared, generation, stdout, &exits))
        });
    if let Err(err) = threads {
        shared.phase.send_replace(Phase::Gone);
        shared.rpc.set_writer(None);
        if let Some(mut child) = lock(&shared.child).take() {
            kill_and_reap(&mut child);
        }
        return Err(format!(
            "could not start the threads that read the core's output: {err}"
        ));
    }
    Ok(generation)
}

const MAX_RPC_LINE: usize = 64 * 1024 * 1024;

#[derive(Debug, PartialEq)]
enum PipeLine {
    End,
    Complete,
    Oversized,
}

fn read_pipe_line(
    reader: &mut impl BufRead,
    line: &mut Vec<u8>,
    limit: usize,
) -> std::io::Result<PipeLine> {
    line.clear();
    let read = std::io::Read::take(&mut *reader, limit as u64 + 1).read_until(b'\n', line)?;
    if read == 0 {
        return Ok(PipeLine::End);
    }
    if read <= limit {
        return Ok(PipeLine::Complete);
    }
    let mut ended = line.last() == Some(&b'\n');
    line.clear();
    while !ended {
        let (used, found) = {
            let bytes = reader.fill_buf()?;
            if bytes.is_empty() {
                break;
            }
            match bytes.iter().position(|byte| *byte == b'\n') {
                Some(at) => (at + 1, true),
                None => (bytes.len(), false),
            }
        };
        reader.consume(used);
        ended = found;
    }
    Ok(PipeLine::Oversized)
}

fn read_stdout(shared: &Shared, generation: u64, stdout: ChildStdout, exits: &mpsc::Sender<()>) {
    let mut lines = BufReader::new(stdout);
    let mut line = Vec::new();
    loop {
        match read_pipe_line(&mut lines, &mut line, MAX_RPC_LINE) {
            Ok(PipeLine::End) => break,
            Ok(PipeLine::Complete) => {
                shared.handle_line(generation, &String::from_utf8_lossy(&line));
            }
            Ok(PipeLine::Oversized) => log::warn!("discarded an oversized core protocol line"),
            Err(err) => {
                log::error!("could not read the core's output: {err}");
                break;
            }
        }
    }
    shared.phase.send_modify(|phase| {
        shared.rpc.advance_generation();
        *phase = Phase::Gone;
    });
    for hook in lock(&shared.exit_hooks).iter() {
        hook();
    }
    shared.rpc.set_writer(None);
    shared
        .rpc
        .fail_all(RpcError::new(CORE_EXITED, "the core exited"));
    shared.rpc.notify_local(local_notification(CORE_GONE));
    let _ = exits.send(());
}

fn log_stderr(stderr: ChildStderr) {
    let _ = stderr::read_lines(BufReader::new(stderr), |text| {
        if !text.is_empty() {
            log::info!("core: {text}");
        }
    });
}

async fn say_hello(shared: &Shared, generation: u64, event: &str) -> bool {
    let reply = shared
        .rpc
        .call_for(
            generation,
            "core.hello",
            json!({}),
            shared.policy.hello_timeout,
        )
        .await;
    shared.phase.send_if_modified(|phase| {
        let Phase::Starting { generation: current, held, .. } = phase else {
            return false;
        };
        if *current != generation || shared.is_stopping() {
            return false;
        }
        match reply {
            Ok(hello) if hello.get("protocol").and_then(Value::as_u64) == Some(PROTOCOL_VERSION) => {
                crate::webview_power::startup_trace("core_hello");
                log::info!(
                    "core.hello: protocol {PROTOCOL_VERSION}, core version {}",
                    hello.get("version").and_then(Value::as_str).unwrap_or("?")
                );
                let held = std::mem::take(held);
                *phase = Phase::Ready(generation, hello);
                shared.rpc.notify_for(generation, local_notification(event));
                for notification in held {
                    shared.rpc.notify_for(generation, notification);
                }
            }
            Err(err) if startup_database_refusal(&err) => {
                *phase = Phase::StartupRefused(generation, err);
            }
            Ok(hello) => {
                let other = hello.get("protocol").and_then(Value::as_u64);
                log::error!("the core speaks protocol {other:?}, but this app needs protocol {PROTOCOL_VERSION}");
                return false;
            }
            Err(err) => {
                log::error!("core.hello failed: {err}");
                return false;
            }
        }
        true
    })
}

pub(crate) fn startup_database_refusal(error: &RpcError) -> bool {
    matches!(
        (error.code, error.message.as_str()),
        (1007, "newer_database") | (1008, "database_recovery")
    )
}

fn local_notification(method: &str) -> Notification {
    Notification {
        method: method.to_owned(),
        params: json!({}),
    }
}

fn supervise(
    shared: &Arc<Shared>,
    exits: &mpsc::Receiver<()>,
    spawn_exits: &mpsc::Sender<()>,
    mut generation: u64,
) {
    let mut budget = RestartBudget::new(shared.policy.max_restarts, shared.policy.window);
    let mut unready_restarts = 0;
    let mut event = CORE_READY;
    loop {
        if tauri::async_runtime::block_on(say_hello(shared, generation, event)) {
            unready_restarts = 0;
        } else {
            shared.kill_child();
        }
        if exits.recv().is_err() || shared.is_stopping() {
            return;
        }
        match shared.reap_child() {
            Some(status) => log::warn!("the core exited ({status})"),
            None => log::warn!("the core exited"),
        }

        loop {
            if unready_restarts >= shared.policy.max_restarts || !budget.allow(Instant::now()) {
                log::error!(
                    "the core exhausted its restart budget ({} within {:?} or consecutive failed starts)",
                    shared.policy.max_restarts,
                    shared.policy.window
                );
                shared.phase.send_modify(|phase| {
                    *phase = Phase::Down;
                    shared.rpc.notify_local(local_notification(CORE_DOWN));
                });
                return;
            }
            unready_restarts += 1;
            thread::sleep(shared.policy.delay);
            let _restart = shared.restart.blocking_lock();
            if shared.is_stopping() {
                return;
            }
            log::info!("restarting the core");
            match spawn_core(shared, spawn_exits) {
                Ok(started) => {
                    generation = started;
                    break;
                }
                Err(err) => log::error!("could not restart the core: {err}"),
            }
        }

        event = CORE_RESTARTED;
    }
}

pub struct CoreProcess {
    shared: Arc<Shared>,
}

impl CoreProcess {
    pub fn start(command: CoreCommand) -> Result<Arc<Self>, String> {
        Self::start_with(command, RestartPolicy::DEFAULT)
    }

    fn start_with(command: CoreCommand, policy: RestartPolicy) -> Result<Arc<Self>, String> {
        let shared = Arc::new(Shared {
            command,
            policy,
            rpc: RpcClient::new(),
            phase: watch::channel(Phase::Gone).0,
            job: Job::new()?,
            child: Mutex::new(None),
            stopping: AtomicBool::new(false),
            restart: tokio::sync::Mutex::new(()),
            exit_hooks: Mutex::new(Vec::new()),
        });
        let (exits_tx, exits_rx) = mpsc::channel();
        let generation = spawn_core(&shared, &exits_tx)?;

        let supervisor = {
            let shared = shared.clone();
            thread::Builder::new()
                .name("core-supervisor".to_owned())
                .spawn(move || supervise(&shared, &exits_rx, &exits_tx, generation))
        };
        if let Err(err) = supervisor {
            shared.shut_down();
            return Err(format!(
                "could not start the thread that restarts the core: {err}"
            ));
        }

        Ok(Arc::new(Self { shared }))
    }

    pub fn subscribe(&self) -> Notifications {
        self.shared.rpc.subscribe()
    }

    pub fn subscribe_page(&self) -> Notifications {
        let phase = self.shared.phase.borrow();
        let mut events = self.subscribe();
        match *phase {
            Phase::Ready(generation, _) => {
                events.replay(Some(generation), local_notification(CORE_READY))
            }
            Phase::Down => events.replay(None, local_notification(CORE_DOWN)),
            _ => {}
        }
        events
    }

    async fn ready_for_call(&self) -> Result<(u64, Value), RpcError> {
        let mut phases = self.shared.phase.subscribe();
        let mut starting = None;
        loop {
            match &*phases.borrow_and_update() {
                Phase::Ready(generation, hello)
                    if starting.is_none_or(|start| start == *generation) =>
                {
                    return Ok((*generation, hello.clone()));
                }
                Phase::StartupRefused(generation, error)
                    if starting.is_none_or(|start| start == *generation) =>
                {
                    return Err(error.clone());
                }
                Phase::Starting { generation, .. }
                    if starting.is_none_or(|start| start == *generation) =>
                {
                    starting = Some(*generation);
                }
                _ => break,
            }
            if phases.changed().await.is_err() {
                break;
            }
        }
        Err(RpcError::unsent("the core is not running"))
    }

    pub fn on_exit(&self, hook: impl Fn() + Send + Sync + 'static) {
        lock(&self.shared.exit_hooks).push(Box::new(hook));
    }

    pub(crate) async fn hold_restart(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.shared.restart.lock().await
    }

    pub(crate) async fn stop_after_update(&self) {
        self.shared.stopping.store(true, Ordering::SeqCst);
        self.shared.rpc.set_writer(None);
        let began = Instant::now();
        while self.shared.child_runs() && began.elapsed() < UPDATE_STOP_WAIT {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        self.shared.kill_child();
    }
}

impl Drop for CoreProcess {
    fn drop(&mut self) {
        self.shared.shut_down();
    }
}

impl CoreApi for CoreProcess {
    async fn call(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        self.call_within(method, params, timeout_for(method)).await
    }

    async fn call_within(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, RpcError> {
        #[cfg(target_os = "macos")]
        let params = crate::macos::shell_path::checked(method, params).await;
        let (generation, hello) = self.ready_for_call().await?;
        let result = if method == "core.hello" {
            Ok(hello)
        } else {
            self.shared
                .rpc
                .call_for(generation, method, params, timeout)
                .await
        };
        if generation == self.shared.rpc.generation()
            || result.as_ref().is_err_and(RpcError::not_admitted)
        {
            result
        } else {
            Err(RpcError::new(CORE_EXITED, "the core exited"))
        }
    }
}

#[cfg(test)]
impl CoreProcess {
    pub fn kill_child_for_test(&self) {
        self.shared.kill_child();
    }

    fn child_id_for_test(&self) -> Option<u32> {
        lock(&self.shared.child).as_ref().map(Child::id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::ffi::OsString;
    use std::time::{Duration, Instant};
    use tokio::sync::broadcast::error::{RecvError, TryRecvError};

    #[test]
    fn pipe_lines_bound_allocation_discard_oversized_content_and_resume() {
        let mut terminated = vec![b'x'; 100_000];
        terminated.extend_from_slice(b"\nOK\n");
        for input in [terminated, vec![b'x'; 100_000]] {
            let resumes = input.ends_with(b"OK\n");
            let mut reader = BufReader::with_capacity(3, std::io::Cursor::new(input));
            let mut line = Vec::new();
            assert_eq!(
                read_pipe_line(&mut reader, &mut line, 8).unwrap(),
                PipeLine::Oversized
            );
            assert!(
                line.is_empty(),
                "oversized private content must not reach parsers or logs"
            );
            assert!(
                line.capacity() <= 16,
                "a long line must not grow the allocation without bound"
            );
            let next = read_pipe_line(&mut reader, &mut line, 8).unwrap();
            if resumes {
                assert_eq!(next, PipeLine::Complete);
                assert_eq!(line, b"OK\n");
            } else {
                assert_eq!(next, PipeLine::End);
            }
        }
    }

    #[test]
    fn pipe_lines_preserve_the_exact_limit_final_fragments_and_utf8_bytes() {
        for input in [
            b"1234567\n".as_slice(),
            b"12345678".as_slice(),
            "hello\u{4f60}".as_bytes(),
        ] {
            let mut reader = BufReader::new(std::io::Cursor::new(input));
            let mut line = Vec::new();
            assert_eq!(
                read_pipe_line(&mut reader, &mut line, 8).unwrap(),
                PipeLine::Complete
            );
            assert_eq!(line, input);
            assert_eq!(
                read_pipe_line(&mut reader, &mut line, 8).unwrap(),
                PipeLine::End
            );
        }
    }

    #[test]
    fn the_repo_root_holds_the_core() {
        assert!(
            repo_root()
                .unwrap()
                .join("core")
                .join("pyproject.toml")
                .is_file()
        );
    }

    fn fake_repo(with_venv: bool) -> tempfile::TempDir {
        let repo = tempfile::tempdir().unwrap();
        let python = venv_python(&repo.path().join("core").join(".venv"));
        std::fs::create_dir_all(python.parent().unwrap()).unwrap();
        if with_venv {
            std::fs::write(&python, b"").unwrap();
        }
        repo
    }

    #[test]
    fn the_command_runs_the_core_module_from_the_venv() {
        let repo = fake_repo(true);
        let command = command_in(repo.path(), None).unwrap();
        let core_dir = repo.path().join("core");
        assert_eq!(command.program, venv_python(&core_dir.join(".venv")));
        assert_eq!(command.args, ["-m", "raphael_core"]);
        assert_eq!(command.cwd, core_dir);
        assert!(
            command
                .env
                .contains(&("PYTHONIOENCODING".to_owned(), "utf-8".to_owned()))
        );
        let source = core_dir.join("src").display().to_string();
        assert!(command.env.contains(&("PYTHONPATH".to_owned(), source)));
    }

    #[test]
    fn raphael_core_python_overrides_the_interpreter() {
        let repo = fake_repo(false);
        let python = OsString::from(r"C:\Python312\python.exe");
        let command = command_in(repo.path(), Some(python)).unwrap();
        assert_eq!(command.program, PathBuf::from(r"C:\Python312\python.exe"));
        assert_eq!(command.args, ["-m", "raphael_core"]);
        assert_eq!(command.cwd, repo.path().join("core"));
        let source = repo.path().join("core").join("src").display().to_string();
        assert!(command.env.contains(&("PYTHONPATH".to_owned(), source)));
    }

    #[test]
    fn an_empty_override_means_no_override() {
        let repo = fake_repo(true);
        let command = command_in(repo.path(), Some(OsString::new())).unwrap();
        assert_eq!(
            command.program,
            venv_python(&repo.path().join("core").join(".venv"))
        );
    }

    #[test]
    fn a_missing_venv_is_reported_with_the_way_out() {
        let repo = fake_repo(false);
        let err = command_in(repo.path(), None).unwrap_err();
        let python = venv_python(&repo.path().join("core").join(".venv"));
        assert!(err.contains(&python.display().to_string()), "{err}");
        assert!(err.contains("uv sync"), "{err}");
        assert!(err.contains("RAPHAEL_CORE_PYTHON"), "{err}");
    }

    #[test]
    fn a_missing_core_directory_is_an_error() {
        let repo = tempfile::tempdir().unwrap();
        let err = command_in(repo.path(), Some(OsString::from("python"))).unwrap_err();
        assert!(err.contains("core"), "{err}");
    }

    #[test]
    fn packaged_core_runs_from_a_resource_directory_with_spaces() {
        let dir = tempfile::tempdir().unwrap();
        let resources = dir.path().join("Raphael install resources");
        let core_dir = resources.join("core");
        std::fs::create_dir_all(core_dir.join("_internal")).unwrap();
        std::fs::write(core_dir.join(PACKAGED_CORE), b"").unwrap();

        let command = packaged_command_in(&resources).unwrap();
        assert_eq!(command.program, core_dir.join(PACKAGED_CORE));
        assert_eq!(command.cwd, core_dir);
        assert!(command.args.is_empty());
        assert!(
            command
                .env
                .contains(&("PYTHONIOENCODING".to_owned(), "utf-8".to_owned()))
        );
    }

    #[test]
    fn packaged_core_missing_executable_cannot_fall_back_to_a_development_venv() {
        let resources = fake_repo(true);
        let err = packaged_command_in(resources.path()).unwrap_err();
        assert!(
            err.contains(
                &resources
                    .path()
                    .join("core")
                    .join(PACKAGED_CORE)
                    .display()
                    .to_string()
            ),
            "{err}"
        );
        assert!(!err.contains("uv sync"), "{err}");
        assert!(!err.contains(PYTHON_OVERRIDE), "{err}");
    }

    #[test]
    fn packaged_core_requires_the_adjacent_runtime_directory() {
        let resources = tempfile::tempdir().unwrap();
        let core_dir = resources.path().join("core");
        std::fs::create_dir_all(&core_dir).unwrap();
        std::fs::write(core_dir.join(PACKAGED_CORE), b"").unwrap();

        let err = packaged_command_in(resources.path()).unwrap_err();
        assert!(
            err.contains(&core_dir.join("_internal").display().to_string()),
            "{err}"
        );
    }

    #[test]
    fn timeouts_follow_the_method() {
        assert_eq!(timeout_for("connectors.connect"), Duration::from_secs(780));
        assert_eq!(
            timeout_for("connectors.google.connect"),
            Duration::from_secs(600)
        );
        assert_eq!(timeout_for("connectors.status"), Duration::from_secs(600));
        assert_eq!(timeout_for("dictation.stop"), Duration::from_secs(600));
        assert_eq!(timeout_for("models.ensure"), Duration::from_secs(3600));
        assert_eq!(timeout_for("models.local_use"), Duration::from_secs(3600));
        assert_eq!(
            timeout_for("agent.ask"),
            Duration::from_secs(TURN_TIMEOUT_S)
        );
        assert_eq!(
            timeout_for("agent.confirm"),
            Duration::from_secs(TURN_TIMEOUT_S)
        );
        assert_eq!(
            timeout_for("integrations.refresh"),
            Duration::from_secs(600)
        );
        assert_eq!(
            timeout_for("integrations.connect"),
            Duration::from_secs(1080)
        );
        for method in [
            "secrets.set_openrouter_key",
            "status.check_openrouter",
            "history.list",
            "agent.cancel",
            "agent.history.list",
            "integrations.add",
            "integrations.connect_cancel",
            "integrations.catalog",
            "anything.else",
        ] {
            assert_eq!(timeout_for(method), Duration::from_secs(600), "{method}");
        }
    }

    #[test]
    fn startup_and_skill_methods_have_dedicated_waits() {
        assert_eq!(timeout_for("core.hello"), Duration::from_secs(300));
        for method in [
            "skills.library.list",
            "skills.library.import",
            "skills.library.update",
            "members.skills.import",
            "members.skills.update",
            "members.template",
        ] {
            assert_eq!(timeout_for(method), Duration::from_secs(3600), "{method}");
        }
    }

    #[test]
    fn the_stop_of_a_long_recording_is_given_time_for_its_cleanup() {
        let stop = |seconds| dictation_stop_timeout(Duration::from_secs(seconds));
        assert_eq!(tidy_timeout(0), Duration::from_secs(600));
        assert_eq!(tidy_timeout(2_500), Duration::from_secs(850));
        assert!(tidy_timeout(30_000) > Duration::from_secs(3_000));
        assert_eq!(stop(0), Duration::from_secs(600));
        assert_eq!(stop(30), Duration::from_secs(610));
        assert_eq!(stop(3600), Duration::from_secs(1800));
        assert!(stop(3600) > Duration::from_secs(10 + 3600 / 3));
    }

    #[test]
    fn five_restarts_a_minute_and_no_more() {
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        let mut budget = RestartBudget::new(5, Duration::from_secs(60));
        for second in 0..5 {
            assert!(budget.allow(at(second)), "restart at {second} s");
        }
        assert!(!budget.allow(at(5)));
        assert!(!budget.allow(at(59)));
        assert!(budget.allow(at(60)));
        assert!(!budget.allow(at(60)));
        assert!(budget.allow(at(61)));
    }

    const FAKE_CORE: &str = "RAPHAEL_TEST_FAKE_CORE";
    const FAKE_CORE_LOG: &str = "RAPHAEL_TEST_FAKE_CORE_LOG";
    const FAKE_CORE_HELLO_GATE: &str = "RAPHAEL_TEST_FAKE_CORE_HELLO_GATE";
    const FAKE_APP: &str = "RAPHAEL_TEST_FAKE_APP";

    #[test]
    fn fake_core_entry() {
        let Ok(mode) = std::env::var(FAKE_CORE) else {
            return;
        };
        run_fake_core(&mode);
    }

    fn send(message: &Value) {
        use std::io::Write;
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{message}");
        let _ = out.flush();
    }

    fn run_fake_core(mode: &str) -> ! {
        use std::io::{BufRead, Write};

        println!();
        eprintln!("fake core ({mode}) started");
        let mut mode = mode;
        if let Some(log) = std::env::var_os(FAKE_CORE_LOG) {
            let restarted = Path::new(&log).exists();
            if let Some((first, later)) = mode.split_once("-then-") {
                mode = if restarted { later } else { first };
            }
            let mut log = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(log)
                .unwrap();
            writeln!(log, "started").unwrap();
        }
        if mode == "die" {
            std::process::exit(3);
        }
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            let Ok(request) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let id = request["id"].clone();
            let method = request["method"].as_str();
            if method == Some("core.hello") {
                if let Some(gate) = std::env::var_os(FAKE_CORE_HELLO_GATE) {
                    let gate = Path::new(&gate);
                    while !gate.exists() {
                        thread::sleep(Duration::from_millis(5));
                    }
                }
                if matches!(mode, "startup" | "wrong-startup" | "newer") {
                    send(&json!({"jsonrpc": "2.0", "method": "brains.changed"}));
                }
                if mode == "startup-overflow" {
                    for sequence in 0..NOTIFICATION_BACKLOG {
                        send(
                            &json!({"jsonrpc": "2.0", "method": "test.startup", "params": sequence}),
                        );
                    }
                }
            }
            let reply = match method {
                Some("core.hello") if matches!(mode, "wrong" | "wrong-startup") => {
                    json!({"jsonrpc": "2.0", "id": id, "result": {"protocol": 2}})
                }
                Some("core.hello") if mode == "silent" => continue,
                Some("core.hello") if mode == "failed" => {
                    json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32603, "message": "Hello failed"}})
                }
                Some("core.hello") if mode == "slow" => {
                    let reply = json!({"jsonrpc": "2.0", "id": id, "result": {"protocol": 1, "version": "slow"}});
                    let log = PathBuf::from(std::env::var_os(FAKE_CORE_LOG).unwrap());
                    std::fs::write(log.with_extension("reply"), reply.to_string()).unwrap();
                    std::thread::sleep(Duration::from_secs(10));
                    reply
                }
                Some("core.hello") if mode == "delayed" => {
                    std::thread::sleep(Duration::from_millis(150));
                    json!({"jsonrpc": "2.0", "id": id, "result": {"protocol": 1}})
                }
                _ if mode == "newer" => {
                    json!({"jsonrpc": "2.0", "id": id, "error": {"code": 1007, "message": "newer_database"}})
                }
                Some("core.hello") if mode == "recovery" => {
                    json!({"jsonrpc": "2.0", "id": id, "error": {"code": 1008, "message": "database_recovery",
                        "data": {"database": "example.sqlite3", "backup": "example.recovery.sqlite3", "private": "discard"}}})
                }
                Some("core.hello") if mode == "recovery-backup" => {
                    json!({"jsonrpc": "2.0", "id": id, "error": {"code": 1008, "message": "database_recovery",
                        "data": {"database": "example.sqlite3", "backup": null, "reason": "backup", "private": "discard"}}})
                }
                Some("core.hello") => {
                    json!({"jsonrpc": "2.0", "id": id, "result": {"protocol": 1, "version": "fake"}})
                }
                Some("test.echo") => {
                    json!({"jsonrpc": "2.0", "id": id, "result": request["params"]})
                }
                Some("test.notify") => {
                    send(
                        &json!({"jsonrpc": "2.0", "method": "audio.level", "params": {"level": 0.5}}),
                    );
                    json!({"jsonrpc": "2.0", "id": id, "result": {}})
                }
                Some("test.crash") => std::process::exit(7),
                _ => {
                    json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Method not found"}})
                }
            };
            send(&reply);
            if method == Some("core.hello") && mode == "startup" {
                send(&json!({"jsonrpc": "2.0", "method": "member.notice"}));
            }
        }
        if mode == "tidy" {
            std::thread::sleep(Duration::from_millis(200));
            std::fs::write(std::env::var_os(FAKE_CORE_LOG).unwrap(), "ended").unwrap();
        }
        if mode == "stubborn" {
            std::thread::sleep(Duration::from_secs(60));
            std::process::exit(1);
        }
        std::process::exit(0)
    }

    fn fake_core_command(mode: &str) -> CoreCommand {
        CoreCommand {
            program: std::env::current_exe().unwrap(),
            args: [
                "core_process::tests::fake_core_entry",
                "--exact",
                "--nocapture",
                "--test-threads=1",
            ]
            .map(String::from)
            .to_vec(),
            cwd: std::env::current_dir().unwrap(),
            env: vec![(FAKE_CORE.to_owned(), mode.to_owned())],
        }
    }

    fn logged_core_command(mode: &str, log: &Path) -> CoreCommand {
        let mut command = fake_core_command(mode);
        let log = log.display().to_string();
        command.env.push((FAKE_CORE_LOG.to_owned(), log));
        command
    }

    fn quick_restarts(delay_ms: u64) -> RestartPolicy {
        RestartPolicy {
            delay: Duration::from_millis(delay_ms),
            ..RestartPolicy::DEFAULT
        }
    }

    fn start_with_subscriber(
        mut command: CoreCommand,
        dir: &tempfile::TempDir,
    ) -> (Arc<CoreProcess>, Notifications) {
        let gate = dir.path().join("hello");
        command
            .env
            .push((FAKE_CORE_HELLO_GATE.to_owned(), gate.display().to_string()));
        let core = CoreProcess::start_with(command, quick_restarts(20)).unwrap();
        let events = core.subscribe_page();
        std::fs::write(&gate, []).unwrap();
        (core, events)
    }

    async fn wait_for(
        notifications: &mut Notifications,
        method: &str,
        within: Duration,
    ) -> Notification {
        let found = tokio::time::timeout(within, async {
            loop {
                match notifications.recv().await {
                    Ok(notification) if notification.method == method => return notification,
                    Ok(_) | Err(RecvError::Lagged(_)) => {}
                    Err(RecvError::Closed) => panic!("the notification channel closed"),
                }
            }
        })
        .await;
        found.unwrap_or_else(|_| panic!("no {method} notification within {within:?}"))
    }

    #[tokio::test]
    async fn handshake_rejects_incompatible_first_start() {
        let core =
            CoreProcess::start_with(fake_core_command("wrong"), quick_restarts(100)).unwrap();
        let mut events = core.subscribe_page();
        let hello = core.call("core.hello", json!({})).await;
        assert!(
            hello.is_err(),
            "the initial readiness probe accepted {hello:?}"
        );
        assert_eq!(
            core.call("test.echo", json!({})).await.unwrap_err().code,
            CORE_EXITED
        );
        assert_stays_unready_until_down(&mut events, "wrong").await;
    }

    async fn assert_stays_unready_until_down(events: &mut Notifications, mode: &str) {
        let next = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let event = events.recv().await.unwrap();
                if matches!(
                    event.method.as_str(),
                    CORE_READY | CORE_RESTARTED | CORE_DOWN
                ) {
                    break event.method;
                }
            }
        })
        .await
        .expect("failed handshakes must exhaust the restart budget");
        assert_eq!(next, CORE_DOWN, "{mode} announced readiness");
    }

    async fn assert_failed_restarts(mode: &str) {
        let dir = tempfile::tempdir().unwrap();
        let starts = dir.path().join("starts.log");
        let command = logged_core_command(mode, &starts);
        let mut policy = quick_restarts(20);
        policy.max_restarts = 2;
        policy.hello_timeout = Duration::from_millis(600);
        if mode.ends_with("silent") {
            policy.window = Duration::from_millis(100);
        }
        let core = CoreProcess::start_with(command, policy).unwrap();
        let mut notifications = core.subscribe_page();
        core.call("core.hello", json!({})).await.unwrap();
        wait_for(&mut notifications, CORE_READY, Duration::from_secs(2)).await;
        assert_eq!(
            core.call("test.crash", json!({})).await.unwrap_err().code,
            CORE_EXITED
        );
        assert_stays_unready_until_down(&mut notifications, mode).await;
        assert_eq!(std::fs::read_to_string(starts).unwrap().lines().count(), 3);
        assert_eq!(
            core.call("test.echo", json!({})).await.unwrap_err().code,
            CORE_EXITED
        );
        assert!(matches!(notifications.try_recv(), Err(TryRecvError::Empty)));
        assert_eq!(core.subscribe_page().try_recv().unwrap().method, CORE_DOWN);
    }

    #[tokio::test]
    async fn handshake_mismatched_restarts_spend_the_budget_without_announcing_ready() {
        assert_failed_restarts("serve-then-wrong").await;
    }

    #[tokio::test]
    async fn handshake_errored_restarts_spend_the_budget_without_announcing_ready() {
        assert_failed_restarts("serve-then-failed").await;
    }

    #[tokio::test]
    async fn handshake_silent_restarts_spend_the_budget_without_announcing_ready() {
        assert_failed_restarts("serve-then-silent").await;
    }

    #[tokio::test]
    async fn handshake_slow_first_attempt_is_replaced_before_it_can_announce_ready() {
        let dir = tempfile::tempdir().unwrap();
        let starts = dir.path().join("starts.log");
        let command = logged_core_command("slow-then-serve", &starts);
        let mut policy = quick_restarts(20);
        policy.hello_timeout = Duration::from_millis(600);
        let core = CoreProcess::start_with(command, policy).unwrap();
        let retired = core.shared.rpc.generation();
        let mut events = core.subscribe_page();
        let first = tokio::time::timeout(Duration::from_secs(4), async {
            loop {
                let event = events.recv().await.unwrap();
                if matches!(event.method.as_str(), CORE_READY | CORE_RESTARTED) {
                    break event.method;
                }
            }
        })
        .await
        .expect("the delayed hello must time out and allow a replacement to handshake");
        assert_eq!(first, CORE_RESTARTED);
        let late = std::fs::read_to_string(starts.with_extension("reply")).unwrap();
        core.shared.handle_line(retired, &late);
        core.shared
            .handle_line(retired, r#"{"jsonrpc":"2.0","method":"audio.level"}"#);
        assert_eq!(
            core.call("core.hello", json!({})).await.unwrap()["version"],
            "fake"
        );
        assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    }

    #[tokio::test]
    async fn a_core_cannot_restart_and_accept_work_during_an_update_handoff() {
        let core = CoreProcess::start_with(fake_core_command("serve"), quick_restarts(20)).unwrap();
        let mut events = core.subscribe_page();
        wait_for(&mut events, CORE_READY, Duration::from_secs(3)).await;
        let held = core.hold_restart().await;
        core.kill_child_for_test();
        wait_for(&mut events, CORE_GONE, Duration::from_secs(3)).await;
        let restarted = wait_for(&mut events, CORE_RESTARTED, Duration::from_secs(4));
        tokio::pin!(restarted);
        assert!(
            tokio::time::timeout(Duration::from_millis(500), &mut restarted)
                .await
                .is_err()
        );
        drop(held);
        restarted.await;
    }

    #[tokio::test]
    async fn handshake_announces_first_ready_and_restart_once_each() {
        let core =
            CoreProcess::start_with(fake_core_command("delayed"), quick_restarts(20)).unwrap();
        let mut events = core.subscribe_page();
        wait_for(&mut events, CORE_READY, Duration::from_secs(2)).await;
        assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
        let mut reloaded = core.subscribe_page();
        assert_eq!(reloaded.try_recv().unwrap().method, CORE_READY);
        assert!(matches!(reloaded.try_recv(), Err(TryRecvError::Empty)));
        core.kill_child_for_test();
        wait_for(&mut events, CORE_RESTARTED, Duration::from_secs(4)).await;
        assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    }

    async fn next_startup_event(events: &mut Notifications, expected: &str) -> Notification {
        let event = tokio::time::timeout(Duration::from_secs(2), events.recv())
            .await
            .unwrap_or_else(|_| panic!("timed out waiting for {expected}"))
            .unwrap();
        assert_eq!(event.method, expected);
        event
    }

    async fn assert_startup_notifications(
        core: &CoreProcess,
        events: &mut Notifications,
        readiness: &str,
    ) {
        next_startup_event(events, readiness).await;
        next_startup_event(events, "brains.changed").await;
        next_startup_event(events, "member.notice").await;
        core.call("test.echo", json!({})).await.unwrap();
        assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    }

    #[tokio::test]
    async fn handshake_delivers_startup_notifications_after_first_ready() {
        let dir = tempfile::tempdir().unwrap();
        let (core, mut events) = start_with_subscriber(fake_core_command("startup"), &dir);
        assert_startup_notifications(&core, &mut events, CORE_READY).await;
    }

    #[tokio::test]
    async fn handshake_discards_startup_notifications_from_incompatible_core() {
        let dir = tempfile::tempdir().unwrap();
        let starts = dir.path().join("starts.log");
        let command = logged_core_command("wrong-startup-then-serve", &starts);
        let (core, mut events) = start_with_subscriber(command, &dir);
        next_startup_event(&mut events, CORE_GONE).await;
        next_startup_event(&mut events, CORE_RESTARTED).await;
        core.call("test.echo", json!({})).await.unwrap();
        assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    }

    #[tokio::test]
    async fn handshake_delivers_startup_notifications_after_restart() {
        let core =
            CoreProcess::start_with(fake_core_command("startup"), quick_restarts(20)).unwrap();
        core.call("test.echo", json!({})).await.unwrap();
        let mut events = core.subscribe();
        assert_eq!(
            core.call("test.crash", json!({})).await.unwrap_err().code,
            CORE_EXITED
        );
        next_startup_event(&mut events, CORE_GONE).await;
        assert_startup_notifications(&core, &mut events, CORE_RESTARTED).await;
    }

    #[tokio::test]
    async fn handshake_keeps_readiness_when_startup_notifications_overflow() {
        let dir = tempfile::tempdir().unwrap();
        let (core, mut events) = start_with_subscriber(fake_core_command("startup-overflow"), &dir);
        core.call("test.echo", json!({})).await.unwrap();
        next_startup_event(&mut events, CORE_READY).await;
        for sequence in 1..NOTIFICATION_BACKLOG {
            let event = next_startup_event(&mut events, "test.startup").await;
            assert_eq!(event.params, json!(sequence));
        }
        assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    }

    #[tokio::test]
    async fn handshake_drops_notifications_queued_by_a_replaced_core() {
        let core = CoreProcess::start_with(fake_core_command("serve"), quick_restarts(20)).unwrap();
        let mut old_events = core.subscribe();
        let mut current_events = core.subscribe();
        core.call("core.hello", json!({})).await.unwrap();
        core.call("test.notify", json!({})).await.unwrap();
        core.kill_child_for_test();
        wait_for(&mut current_events, CORE_RESTARTED, Duration::from_secs(4)).await;
        loop {
            let event = old_events.recv().await.unwrap();
            assert_ne!(
                event.method, "audio.level",
                "an older core's notification survived its replacement"
            );
            if event.method == CORE_RESTARTED {
                break;
            }
        }
    }

    #[tokio::test]
    async fn handshake_preserves_newer_database_refusal() {
        let dir = tempfile::tempdir().unwrap();
        let (core, mut events) = start_with_subscriber(fake_core_command("newer"), &dir);
        assert_eq!(
            core.call("settings.get", json!({}))
                .await
                .unwrap_err()
                .to_string(),
            "[1007] newer_database"
        );
        assert_eq!(
            core.call("members.list", json!({}))
                .await
                .unwrap_err()
                .to_string(),
            "[1007] newer_database"
        );
        assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    }

    #[tokio::test]
    async fn handshake_preserves_database_recovery_on_the_startup_screen() {
        let dir = tempfile::tempdir().unwrap();
        let (core, mut events) = start_with_subscriber(fake_core_command("recovery"), &dir);
        let error = core.call("settings.get", json!({})).await.unwrap_err();
        assert_eq!(error.code, 1008);
        assert_eq!(
            crate::commands::window_error("settings.get", &error),
            r#"[1008] database_recovery {"backup":"example.recovery.sqlite3","database":"example.sqlite3"}"#
        );
        assert_eq!(
            crate::commands::window_error("members.list", &error),
            "[1008] database_recovery"
        );
        assert!(matches!(events.try_recv(), Err(TryRecvError::Empty)));
    }

    #[tokio::test]
    async fn handshake_tells_the_startup_screen_that_a_backup_failed() {
        let dir = tempfile::tempdir().unwrap();
        let (core, _events) = start_with_subscriber(fake_core_command("recovery-backup"), &dir);
        let error = core.call("settings.get", json!({})).await.unwrap_err();
        assert_eq!(error.code, 1008);
        assert_eq!(
            crate::commands::window_error("settings.get", &error),
            r#"[1008] database_recovery {"backup":null,"database":"example.sqlite3","reason":"backup"}"#
        );
    }

    #[tokio::test]
    async fn startup_database_recovery_allows_update_installation() {
        let core =
            CoreProcess::start_with(fake_core_command("recovery"), quick_restarts(20)).unwrap();
        assert_eq!(
            core.call("members.list", json!({})).await.unwrap_err().code,
            1008
        );
        assert!(crate::updates::safe_to_install(&core).await);
    }

    #[cfg(windows)]
    fn process_is_running(pid: u32) -> bool {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        const STILL_ACTIVE: u32 = 259;
        unsafe {
            let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return false;
            };
            let mut code = 0;
            let alive = GetExitCodeProcess(process, &mut code).is_ok() && code == STILL_ACTIVE;
            let _ = CloseHandle(process);
            alive
        }
    }

    #[cfg(windows)]
    fn process_is_in_job(pid: u32, job: &Job) -> bool {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::JobObjects::IsProcessInJob;
        use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        use windows::core::BOOL;
        unsafe {
            let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return false;
            };
            let mut in_job = BOOL(0);
            let known = IsProcessInJob(process, Some(job.handle()), &mut in_job).is_ok();
            let _ = CloseHandle(process);
            known && in_job.as_bool()
        }
    }

    #[tokio::test]
    async fn talks_to_the_core_it_started() {
        let core = CoreProcess::start(fake_core_command("serve")).unwrap();
        let hello = core.call("core.hello", json!({})).await.unwrap();
        assert_eq!(hello["protocol"], 1);

        let echoed = core
            .call("test.echo", json!({"text": "明天下午三點開會"}))
            .await
            .unwrap();
        assert_eq!(echoed, json!({"text": "明天下午三點開會"}));

        let err = core.call("no.such.method", json!({})).await.unwrap_err();
        assert_eq!(err.code, -32601);
    }

    #[tokio::test]
    async fn notifications_from_the_core_reach_subscribers() {
        let core = CoreProcess::start(fake_core_command("serve")).unwrap();
        let mut notifications = core.subscribe();
        core.call("test.notify", json!({})).await.unwrap();
        let level = wait_for(&mut notifications, "audio.level", Duration::from_secs(5)).await;
        assert_eq!(level.params, json!({"level": 0.5}));
    }

    #[tokio::test]
    async fn restarts_a_core_that_crashed() {
        let core = CoreProcess::start(fake_core_command("serve")).unwrap();
        let mut notifications = core.subscribe();
        assert_eq!(
            core.call("core.hello", json!({})).await.unwrap()["protocol"],
            1
        );

        let crashed = core.call("test.crash", json!({})).await.unwrap_err();
        assert_eq!(crashed.code, CORE_EXITED);

        let asked = Instant::now();
        let during = core.call("core.hello", json!({})).await.unwrap_err();
        assert_eq!(during.code, CORE_EXITED);
        assert!(asked.elapsed() < Duration::from_millis(500));

        let restarted = wait_for(&mut notifications, CORE_RESTARTED, Duration::from_secs(10)).await;
        assert_eq!(restarted.params, json!({}));
        assert_eq!(
            core.call("core.hello", json!({})).await.unwrap()["protocol"],
            1
        );
    }

    #[tokio::test]
    async fn a_call_never_sent_because_the_core_was_replaced_says_it_was_not_taken() {
        let core = CoreProcess::start(fake_core_command("serve")).unwrap();
        core.call("core.hello", json!({})).await.unwrap();
        core.shared.rpc.advance_generation();
        let unsent = core.call("test.echo", json!({})).await.unwrap_err();
        assert_eq!(unsent.code, CORE_EXITED);
        assert!(unsent.not_admitted());
    }

    #[tokio::test]
    async fn a_call_the_core_may_have_read_before_it_died_never_says_it_was_not_taken() {
        let core = CoreProcess::start(fake_core_command("serve")).unwrap();
        core.call("core.hello", json!({})).await.unwrap();
        let crashed = core.call("test.crash", json!({})).await.unwrap_err();
        assert_eq!(crashed.code, CORE_EXITED);
        assert!(!crashed.not_admitted());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn what_was_done_for_a_core_that_died_stops_at_once_not_at_its_restart() {
        let core =
            CoreProcess::start_with(fake_core_command("serve"), quick_restarts(5_000)).unwrap();
        let mut notifications = core.subscribe();
        core.call("core.hello", json!({})).await.unwrap();
        let revoked = Arc::new(AtomicBool::new(false));
        let seen = revoked.clone();
        core.on_exit(move || seen.store(true, Ordering::SeqCst));
        let killed = Instant::now();

        core.kill_child_for_test();

        wait_for(&mut notifications, CORE_GONE, Duration::from_secs(4)).await;
        assert!(
            revoked.load(Ordering::SeqCst),
            "the hook ran before core.gone"
        );
        assert!(killed.elapsed() < Duration::from_secs(4));
        assert!(matches!(notifications.try_recv(), Err(TryRecvError::Empty)));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn restarts_a_core_that_was_killed() {
        let core = CoreProcess::start_with(fake_core_command("serve"), quick_restarts(50)).unwrap();
        let mut notifications = core.subscribe();
        core.call("core.hello", json!({})).await.unwrap();
        let first = core.child_id_for_test().unwrap();

        core.kill_child_for_test();

        wait_for(&mut notifications, CORE_RESTARTED, Duration::from_secs(10)).await;
        assert_eq!(
            core.call("core.hello", json!({})).await.unwrap()["protocol"],
            1
        );
        assert_ne!(core.child_id_for_test().unwrap(), first);
        assert!(!process_is_running(first));
    }

    #[tokio::test]
    async fn gives_up_after_five_restarts_and_says_so() {
        let core =
            CoreProcess::start_with(fake_core_command("serve"), quick_restarts(100)).unwrap();
        let mut notifications = core.subscribe_page();
        wait_for(&mut notifications, CORE_READY, Duration::from_secs(4)).await;
        assert_eq!(
            core.call("test.crash", json!({})).await.unwrap_err().code,
            CORE_EXITED
        );

        let (mut restarts, mut gone) = (0, 0);
        loop {
            let next = tokio::time::timeout(Duration::from_secs(20), notifications.recv())
                .await
                .expect("the core should be given up on within 20 s")
                .unwrap();
            match next.method.as_str() {
                CORE_GONE => gone += 1,
                CORE_RESTARTED => {
                    restarts += 1;
                    assert_eq!(
                        core.call("test.crash", json!({})).await.unwrap_err().code,
                        CORE_EXITED
                    );
                }
                CORE_DOWN => break,
                other => panic!("unexpected notification {other}"),
            }
        }
        assert_eq!(restarts, 5);
        assert_eq!(gone, 6);

        let err = core.call("core.hello", json!({})).await.unwrap_err();
        assert_eq!(err.code, CORE_EXITED);
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(matches!(notifications.try_recv(), Err(TryRecvError::Empty)));
    }

    #[test]
    fn a_program_that_cannot_start_is_an_error_not_a_panic() {
        let command = CoreCommand {
            program: PathBuf::from(r"Z:\no\such\python.exe"),
            args: vec!["-m".to_owned(), "raphael_core".to_owned()],
            cwd: std::env::temp_dir(),
            env: Vec::new(),
        };
        let Err(err) = CoreProcess::start(command) else {
            panic!("a program that does not exist cannot start");
        };
        assert!(err.contains(r"Z:\no\such\python.exe"), "{err}");
    }

    #[tokio::test]
    async fn an_update_waits_for_the_core_to_end_by_itself() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("core.log");
        let command = logged_core_command("tidy", &log);
        let core = CoreProcess::start_with(command, quick_restarts(20)).unwrap();
        core.call("core.hello", json!({})).await.unwrap();
        core.stop_after_update().await;
        assert_eq!(std::fs::read_to_string(log).unwrap(), "ended");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn dropping_the_process_manager_stops_the_core_for_good() {
        let dir = tempfile::tempdir().unwrap();
        let starts = dir.path().join("starts.log");
        let command = logged_core_command("serve", &starts);
        let core = CoreProcess::start_with(command, quick_restarts(50)).unwrap();
        core.call("core.hello", json!({})).await.unwrap();
        let pid = core.child_id_for_test().unwrap();
        assert!(process_is_running(pid));

        drop(core);

        let gone = tokio::time::timeout(Duration::from_secs(5), async {
            while process_is_running(pid) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        assert!(
            gone.is_ok(),
            "the core is still running after its manager was dropped"
        );

        tokio::time::sleep(Duration::from_millis(600)).await;
        let started = std::fs::read_to_string(&starts).unwrap().lines().count();
        assert_eq!(started, 1, "the core was started again after the drop");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn every_core_runs_inside_the_job() {
        let core = CoreProcess::start_with(fake_core_command("serve"), quick_restarts(50)).unwrap();
        let mut notifications = core.subscribe();
        core.call("core.hello", json!({})).await.unwrap();
        let first = core.child_id_for_test().unwrap();
        assert!(process_is_in_job(first, &core.shared.job));

        core.kill_child_for_test();
        wait_for(&mut notifications, CORE_RESTARTED, Duration::from_secs(10)).await;
        let second = core.child_id_for_test().unwrap();
        assert_ne!(second, first);
        assert!(process_is_in_job(second, &core.shared.job));
    }

    #[test]
    fn fake_app_entry() {
        use std::io::Write;

        if std::env::var_os(FAKE_APP).is_none() {
            return;
        }
        let core = CoreProcess::start(fake_core_command("stubborn")).unwrap();
        let hello = tauri::async_runtime::block_on(core.call("core.hello", json!({}))).unwrap();
        assert_eq!(hello["protocol"], 1);
        println!();
        println!("CORE_PID {}", core.child_id_for_test().unwrap());
        std::io::stdout().flush().unwrap();
        let _ = std::io::stdin().lock().lines().next();
        std::process::exit(0);
    }

    #[cfg(windows)]
    #[test]
    fn the_core_dies_with_the_app_even_if_the_app_crashes() {
        let mut app = Command::new(std::env::current_exe().unwrap())
            .args([
                "core_process::tests::fake_app_entry",
                "--exact",
                "--nocapture",
                "--test-threads=1",
            ])
            .env(FAKE_APP, "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let output = BufReader::new(app.stdout.take().unwrap());
        let (reported, core_pid) = mpsc::channel();
        thread::spawn(move || {
            for line in output.lines().map_while(Result::ok) {
                if let Some(pid) = line.strip_prefix("CORE_PID ") {
                    let _ = reported.send(pid.trim().parse::<u32>().unwrap());
                    return;
                }
            }
        });
        let core_pid = core_pid
            .recv_timeout(Duration::from_secs(10))
            .expect("the app should report the process id of its core");
        assert!(process_is_running(core_pid));

        app.kill().unwrap();
        app.wait().unwrap();

        let deadline = Instant::now() + Duration::from_secs(5);
        while process_is_running(core_pid) {
            assert!(Instant::now() < deadline, "the core outlived the app");
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[tokio::test]
    #[ignore = "needs the real core: core/.venv and `python -m raphael_core`"]
    async fn restarts_after_the_core_dies() {
        let data_dir = tempfile::tempdir().unwrap();
        let mut command = resolve_core_command().unwrap();
        command.env.push((
            "RAPHAEL_DATA_DIR".to_owned(),
            data_dir.path().display().to_string(),
        ));
        let core = CoreProcess::start(command).unwrap();
        let mut notifications = core.subscribe();

        let hello = core.call("core.hello", json!({})).await.unwrap();
        assert_eq!(hello["protocol"], 1);

        core.kill_child_for_test();
        wait_for(&mut notifications, CORE_RESTARTED, Duration::from_secs(5)).await;

        let hello = core.call("core.hello", json!({})).await.unwrap();
        assert_eq!(hello["protocol"], 1);
    }
}

#[cfg(all(test, windows))]
mod job_tests {
    use super::job::Job;
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::IsProcessInJob;
    use windows::core::BOOL;

    fn sleeper() -> Child {
        Command::new("cmd")
            .args(["/c", "ping", "-n", "60", "127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap()
    }

    #[test]
    fn a_process_in_the_job_dies_when_the_job_closes() {
        let job = Job::new().unwrap();
        let mut child = sleeper();
        job.add(&child).unwrap();

        let mut in_job = BOOL(0);
        unsafe {
            IsProcessInJob(
                HANDLE(child.as_raw_handle()),
                Some(job.handle()),
                &mut in_job,
            )
            .unwrap();
        }
        assert!(in_job.as_bool(), "the child should be in the job");
        assert!(
            child.try_wait().unwrap().is_none(),
            "it runs while the job is open"
        );

        drop(job);

        let deadline = Instant::now() + Duration::from_secs(5);
        while child.try_wait().unwrap().is_none() {
            assert!(Instant::now() < deadline, "the child outlived its job");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}
