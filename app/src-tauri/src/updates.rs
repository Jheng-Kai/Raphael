use crate::{
    core_process::{CoreApi, CoreProcess, PACKAGED_CORE, startup_database_refusal},
    device_settings::DeviceStore,
    update_files::Parts,
};
use semver::Version;
use serde::Serialize;
use serde_json::{Value, json};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};
use tokio::sync::Mutex;

const UPDATE_TIMEOUT: Duration = Duration::from_secs(120);
pub(crate) const DOWNLOAD_STALL: Duration = Duration::from_secs(60);
const CHECK_EVERY: Duration = Duration::from_secs(300);
const FIRST_CHECK: Duration = Duration::from_secs(60);
const IDLE_POLL: Duration = Duration::from_secs(2);

#[derive(Clone, Serialize)]
pub struct View {
    state: &'static str,
    version: String,
    notes: String,
    error: String,
    installed: String,
}
impl Default for View {
    fn default() -> Self {
        Self {
            state: "idle",
            version: String::new(),
            notes: String::new(),
            error: String::new(),
            installed: String::new(),
        }
    }
}
impl View {
    fn for_update(update: &Update, state: &'static str) -> Self {
        Self {
            state,
            version: update.version.clone(),
            notes: update.body.clone().unwrap_or_default(),
            ..Default::default()
        }
    }
}
#[derive(Clone)]
enum Package {
    Installer(Arc<Vec<u8>>),
    Files(Arc<Parts>),
}
#[derive(Default)]
struct Pending {
    view: View,
    update: Option<Update>,
    package: Option<Package>,
}
impl Pending {
    fn cancel(&mut self) {
        if self.view.state == "waiting" {
            self.view.state = "ready";
        }
    }
}
#[derive(Default)]
pub(crate) struct Updates {
    pending: Mutex<Pending>,
    operation: Mutex<()>,
}

enum Prepare {
    Check,
    Install,
}

impl Updates {
    async fn begin(&self, action: Prepare) -> Option<tokio::sync::MutexGuard<'_, ()>> {
        if let Ok(operation) = self.operation.try_lock() {
            return Some(operation);
        }
        if matches!(action, Prepare::Install) {
            drop(self.operation.lock().await);
        }
        None
    }
}

fn error_kind(error: &tauri_plugin_updater::Error) -> &'static str {
    use tauri_plugin_updater::Error;
    match error {
        Error::MissingSignedVersion | Error::SignedVersionMismatch { .. } => "version",
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) => "verification",
        _ => "feed",
    }
}

fn build_updater(app: &AppHandle) -> Result<Updater, &'static str> {
    let key = option_env!("RAPHAEL_UPDATER_PUBLIC_KEY")
        .filter(|key| !key.trim().is_empty())
        .ok_or("not_configured")?;
    app.updater_builder()
        .pubkey(key)
        .timeout(UPDATE_TIMEOUT)
        .build()
        .map_err(|_| "not_configured")
}

fn newer_version(found: &str, ready: &str) -> bool {
    match (Version::parse(found), Version::parse(ready)) {
        (Ok(found), Ok(ready)) => found.cmp_precedence(&ready).is_gt(),
        _ => false,
    }
}

fn home() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let home = tauri_plugin_updater::extract_path_from_executable(&exe).ok()?;
    let core = if cfg!(target_os = "macos") {
        "Contents/Resources/core"
    } else {
        "core"
    };
    home.join(core)
        .join(PACKAGED_CORE)
        .is_file()
        .then_some(home)
}

async fn prepare_update(
    state: &Updates,
    build: impl FnOnce() -> Result<Updater, &'static str>,
    home: Option<PathBuf>,
) -> Result<bool, String> {
    let ready = {
        let mut pending = state.pending.lock().await;
        if matches!(pending.view.state, "waiting" | "installing") {
            return Ok(false);
        }
        let ready = pending.package.is_some();
        if !ready {
            pending.view = View {
                state: "checking",
                ..Default::default()
            };
        }
        ready
    };
    let candidate = match build() {
        Ok(updater) => updater.check().await.map_err(|error| error_kind(&error)),
        Err(error) => Err(error),
    };
    let mut pending = state.pending.lock().await;
    let update = match candidate {
        Ok(Some(update)) => update,
        _ if ready => return Ok(true),
        Ok(None) => {
            *pending = Pending::default();
            return Ok(false);
        }
        Err(error) => return Err(error.into()),
    };
    if ready {
        if !pending
            .update
            .as_ref()
            .is_some_and(|current| newer_version(&update.version, &current.version))
        {
            return Ok(true);
        }
    } else {
        pending.view = View::for_update(&update, "downloading");
    }
    drop(pending);

    let parts = match home {
        Some(home) => Parts::prepare(&update, home).await,
        None => None,
    };
    let package = match parts {
        Some(parts) => Package::Files(Arc::new(parts)),
        None => match download_while_moving(&update, DOWNLOAD_STALL).await {
            Ok(bytes) => Package::Installer(Arc::new(bytes)),
            Err(_) if ready => return Ok(true),
            Err(error) => return Err(error.into()),
        },
    };
    *state.pending.lock().await = Pending {
        view: View::for_update(&update, "ready"),
        update: Some(update),
        package: Some(package),
    };
    Ok(true)
}

pub(crate) async fn download_while_moving(
    update: &Update,
    stall: Duration,
) -> Result<Vec<u8>, &'static str> {
    let mut update = update.clone();
    update.timeout = None;
    let moved = Arc::new(tokio::sync::Notify::new());
    let progress = Arc::clone(&moved);
    let download = update.download(move |_, _| progress.notify_one(), || {});
    tokio::pin!(download);
    loop {
        tokio::select! {
            result = &mut download => return result.map_err(|error| error_kind(&error)),
            moving = tokio::time::timeout(stall, moved.notified()) => {
                if moving.is_err() {
                    return Err("feed");
                }
            }
        }
    }
}

fn members_idle(value: &Value) -> bool {
    value
        .get("members")
        .and_then(Value::as_array)
        .is_some_and(|members| {
            !members.is_empty()
                && members.iter().all(|member| {
                    matches!(
                        member.get("activity").and_then(Value::as_str),
                        Some("idle" | "sleeping")
                    ) && member.get("waiting").and_then(Value::as_bool) == Some(false)
                })
        })
}

pub(crate) async fn safe_to_install(core: &CoreProcess) -> bool {
    match core
        .call_within("members.reserve_update", json!({}), Duration::from_secs(2))
        .await
    {
        Ok(value) if value["reserved"] == false => false,
        Ok(value) if value["reserved"] == true && members_idle(&value) => true,
        Err(error) if startup_database_refusal(&error) => true,
        _ => {
            release_members(core).await;
            false
        }
    }
}

async fn release_members(core: &CoreProcess) {
    let _ = core
        .call("members.reserve_update", json!({"release": true}))
        .await;
}

#[derive(Debug, PartialEq)]
enum InstallDecision {
    None,
    Wait,
    Install,
}

fn asks_to_install(action: &Prepare) -> bool {
    matches!(action, Prepare::Install)
}

fn install_decision(waiting: bool, pressed: bool, ready: bool, idle: bool) -> InstallDecision {
    match (waiting, pressed, ready, idle) {
        (false, false, _, _) | (_, _, false, _) => InstallDecision::None,
        (_, _, true, true) => InstallDecision::Install,
        _ => InstallDecision::Wait,
    }
}

async fn apply_ready(
    state: &Updates,
    store: &DeviceStore,
    apply: impl FnOnce(&Update, &Package) -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    let (update, package) = {
        let pending = state.pending.lock().await;
        (
            pending.update.clone().ok_or("unavailable")?,
            pending.package.clone().ok_or("unavailable")?,
        )
    };
    if let Package::Installer(bytes) = &package {
        update.verify(bytes).map_err(|error| error_kind(&error))?;
    }
    let previous = {
        let mut settings = store.lock().await;
        let previous = std::mem::replace(&mut settings.update_receipt, update.version.clone());
        if settings.save(store.path()).is_err() {
            settings.update_receipt = previous;
            return Err("storage".into());
        }
        previous
    };
    let result = tokio::task::spawn_blocking(move || apply(&update, &package))
        .await
        .unwrap_or_else(|_| Err("install".into()));
    if result.is_err() {
        let mut settings = store.lock().await;
        settings.update_receipt = previous;
        let _ = settings.save(store.path());
    }
    result
}

fn put_in_place(update: &Update, package: &Package) -> Result<(), String> {
    match package {
        Package::Installer(bytes) => update
            .install(bytes.as_slice())
            .map_err(|error| error_kind(&error).into()),
        Package::Files(parts) => parts.put_in_place(&update.version).map_err(|error| {
            log::warn!("the changed files could not be put in place: {error}");
            "install".into()
        }),
    }
}

async fn install(
    state: &Updates,
    store: &DeviceStore,
    apply: impl Fn(&Update, &Package) -> Result<(), String> + Copy + Send + 'static,
) -> Result<(), String> {
    let placed = apply_ready(state, store, apply).await;
    let whole = {
        let pending = state.pending.lock().await;
        match (&pending.update, &pending.package) {
            (Some(update), Some(Package::Files(_))) if placed.is_err() => update.clone(),
            _ => return placed,
        }
    };
    let bytes = download_while_moving(&whole, DOWNLOAD_STALL).await?;
    state.pending.lock().await.package = Some(Package::Installer(Arc::new(bytes)));
    apply_ready(state, store, apply).await
}

async fn consider_install(app: &AppHandle, state: &Updates, pressed: bool) -> Result<(), String> {
    let (waiting, ready) = {
        let mut pending = state.pending.lock().await;
        if pending.view.state == "installing" {
            return Ok(());
        }
        if pressed {
            pending.view.error.clear();
        }
        (pending.view.state == "waiting", pending.package.is_some())
    };
    let core = app.try_state::<Arc<CoreProcess>>();
    let restart = match &core {
        Some(core) if (waiting || pressed) && ready => Some(core.hold_restart().await),
        _ => None,
    };
    let idle = match (&core, &restart) {
        (Some(core), Some(_)) => safe_to_install(core).await,
        _ => false,
    };
    let mut pending = state.pending.lock().await;
    let waiting = pending.view.state == "waiting";
    let decision = install_decision(waiting, pressed, ready, idle);
    let result = match decision {
        InstallDecision::Install => {
            pending.view.state = "installing";
            drop(pending);
            install(state, &app.state::<DeviceStore>(), put_in_place).await
        }
        InstallDecision::Wait => {
            pending.view.state = "waiting";
            return Ok(());
        }
        InstallDecision::None => {
            drop(pending);
            Ok(())
        }
    };
    if idle && let Some(core) = &core {
        if decision == InstallDecision::Install && result.is_ok() {
            core.stop_after_update().await;
            app.request_restart();
        } else {
            release_members(core).await;
        }
    }
    result
}

async fn record_error(state: &Updates, result: Result<(), String>) {
    if let Err(error) = result {
        let mut pending = state.pending.lock().await;
        pending.view.state = "error";
        pending.view.error = error;
    }
}

async fn operate(app: &AppHandle, action: &str) -> View {
    let state = app.state::<Updates>();
    if action == "status" {
        return state.pending.lock().await.view.clone();
    }
    if action == "cancel" {
        let mut pending = state.pending.lock().await;
        pending.cancel();
        return pending.view.clone();
    }
    if action == "receipt" {
        let mut view = state.pending.lock().await.view.clone();
        if let Some(store) = app.try_state::<DeviceStore>()
            && let Some(version) = store
                .take_update_receipt(&app.package_info().version.to_string())
                .await
        {
            view.installed = version;
        }
        return view;
    }
    let action = if action == "check" {
        Prepare::Check
    } else {
        Prepare::Install
    };
    let pressed = asks_to_install(&action);
    let Some(_operation) = state.begin(action).await else {
        return state.pending.lock().await.view.clone();
    };
    let result = async {
        if prepare_update(&state, || build_updater(app), home()).await? && pressed {
            consider_install(app, &state, true).await?;
        }
        Ok(())
    }
    .await;
    record_error(&state, result).await;
    state.pending.lock().await.view.clone()
}

#[tauri::command]
pub async fn update_control(
    app: AppHandle,
    webview: Webview,
    action: String,
) -> Result<View, String> {
    if webview.label() != "main"
        || !matches!(
            action.as_str(),
            "status" | "receipt" | "check" | "install" | "cancel"
        )
    {
        return Err("not allowed".into());
    }
    Ok(operate(&app, &action).await)
}

async fn scheduled_checks<F: Future<Output = ()>>(
    first: Duration,
    every: Duration,
    mut check: impl FnMut() -> F,
) {
    let mut ticks = tokio::time::interval_at(tokio::time::Instant::now() + first, every);
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        ticks.tick().await;
        let running = check();
        tokio::pin!(running);
        loop {
            tokio::select! {
                biased;
                () = &mut running => break,
                _ = ticks.tick() => {}
            }
        }
    }
}

pub fn start(app: &AppHandle) {
    if crate::native_journey() {
        return;
    }
    let background = app.clone();
    tauri::async_runtime::spawn(async move {
        scheduled_checks(FIRST_CHECK, CHECK_EVERY, || async {
            operate(&background, "check").await;
        })
        .await;
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        scheduled_checks(IDLE_POLL, IDLE_POLL, || async {
            let state = app.state::<Updates>();
            let waiting = state.pending.lock().await.view.state == "waiting";
            if waiting && let Ok(_operation) = state.operation.try_lock() {
                let result = consider_install(&app, &state, false).await;
                record_error(&state, result).await;
            }
        })
        .await;
    });
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    use std::{
        io::{BufRead, BufReader, Write},
        net::{SocketAddr, TcpListener, TcpStream},
        path::{Path, PathBuf},
        process::Command,
        sync::Mutex as StdMutex,
        thread::{self, JoinHandle},
    };

    const FEED_TIMEOUT: Duration = Duration::from_secs(10);
    const READY_BYTES: &[u8] = b"synthetic installer; never executed";
    const NEW_BYTES: &[u8] = b"new synthetic installer; never executed";

    pub(crate) struct SignedArtifacts {
        directory: tempfile::TempDir,
        key: PathBuf,
        cli: PathBuf,
    }

    impl SignedArtifacts {
        pub(crate) fn new() -> Self {
            let directory = tempfile::tempdir().unwrap();
            let key = directory.path().join("test.key");
            let cli = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../node_modules/@tauri-apps/cli/tauri.js");
            assert!(
                Command::new("node")
                    .arg(&cli)
                    .args(["signer", "generate", "--ci", "-p", "", "-w"])
                    .arg(&key)
                    .output()
                    .unwrap()
                    .status
                    .success()
            );
            Self {
                directory,
                key,
                cli,
            }
        }

        pub(crate) fn sign(&self, version: &str, bytes: &[u8]) -> String {
            let payload = self.directory.path().join(format!("{version}.exe"));
            std::fs::write(&payload, bytes).unwrap();
            assert!(
                Command::new("node")
                    .arg(&self.cli)
                    .args(["signer", "sign", "--app-version", version, "-p", "", "-f"])
                    .arg(&self.key)
                    .arg(&payload)
                    .output()
                    .unwrap()
                    .status
                    .success()
            );
            std::fs::read_to_string(payload.with_extension("exe.sig"))
                .unwrap()
                .trim()
                .to_owned()
        }

        pub(crate) fn updater(&self, address: SocketAddr, target: &str) -> Updater {
            self.feed(address, target, None)
        }

        fn feed(
            &self,
            address: SocketAddr,
            target: &str,
            root: Option<reqwest::Certificate>,
        ) -> Updater {
            let scheme = if root.is_some() { "https" } else { "http" };
            let public = std::fs::read_to_string(self.key.with_extension("key.pub")).unwrap();
            let mut context = tauri::test::mock_context(tauri::test::noop_assets());
            context.package_info_mut().version = Version::new(2, 0, 0);
            context.config_mut().plugins.0.insert(
                "updater".into(),
                json!({"pubkey":"","requireSignedVersion":true}),
            );
            let app = tauri::test::mock_builder()
                .plugin(tauri_plugin_updater::Builder::new().build())
                .build(context)
                .unwrap();
            app.updater_builder()
                .pubkey(public.trim())
                .no_proxy()
                .target(target)
                .configure_client(move |client| match root.clone() {
                    Some(cert) => client.tls_certs_only([cert]),
                    None => client,
                })
                .endpoints(vec![
                    format!("{scheme}://{address}/latest.json").parse().unwrap(),
                ])
                .unwrap()
                .timeout(FEED_TIMEOUT)
                .build()
                .unwrap()
        }
    }

    struct FakeFeed {
        address: SocketAddr,
        requests: Arc<StdMutex<Vec<String>>>,
        server: Option<JoinHandle<()>>,
    }

    impl FakeFeed {
        fn serve(
            version: &str,
            signature: &str,
            mut payload: impl FnMut(&str) -> &'static [u8] + Send + 'static,
        ) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let entry = |platform: &str| json!({"url": format!("http://{address}/{platform}"), "signature": signature});
            let manifest = json!({
                "version": version, "notes": format!("Notes for {version}"), "platforms": {
                    "windows-x86_64": entry("windows-x86_64"),
                    "darwin-aarch64": entry("darwin-aarch64"),
                },
            })
            .to_string();
            let requests = Arc::new(StdMutex::new(Vec::new()));
            let observed = Arc::clone(&requests);
            let server = thread::spawn(move || {
                for connection in listener.incoming() {
                    let mut socket = connection.unwrap();
                    socket.set_read_timeout(Some(FEED_TIMEOUT)).unwrap();
                    let mut reader = BufReader::new(&socket);
                    let mut request = String::new();
                    if reader.read_line(&mut request).unwrap() == 0 {
                        break;
                    }
                    let path = request.split_ascii_whitespace().nth(1).unwrap();
                    let mut header = String::new();
                    while reader.read_line(&mut header).unwrap() != 0 && header != "\r\n" {
                        header.clear();
                    }
                    observed.lock().unwrap().push(path.to_owned());
                    let bytes = if path == "/latest.json" {
                        manifest.as_bytes()
                    } else {
                        payload(path)
                    };
                    write!(
                        socket,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        bytes.len()
                    )
                    .unwrap();
                    socket.write_all(bytes).unwrap();
                }
            });
            Self {
                address,
                requests,
                server: Some(server),
            }
        }

        fn assert_requests(&self, expected: &[&str]) {
            assert_eq!(*self.requests.lock().unwrap(), expected);
        }
    }

    impl Drop for FakeFeed {
        fn drop(&mut self) {
            drop(TcpStream::connect(self.address));
            if let Err(error) = self.server.take().unwrap().join()
                && !thread::panicking()
            {
                std::panic::resume_unwind(error);
            }
        }
    }

    #[tokio::test]
    async fn phone_and_updates_share_the_https_provider() {
        let endpoint = raphael_link::bind(raphael_link::SecretKey::generate(), true, true)
            .await
            .unwrap();
        let signed = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
        let cert = signed.cert.der().clone();
        let root = reqwest::Certificate::from_der(&cert).unwrap();
        let key = rustls::pki_types::PrivatePkcs8KeyDer::from(signed.signing_key.serialize_der());
        let config = Arc::new(
            rustls::ServerConfig::builder()
                .with_no_client_auth()
                .with_single_cert(vec![cert], key.into())
                .unwrap(),
        );
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            for _ in 0..2 {
                let (socket, _) = listener.accept().unwrap();
                socket.set_read_timeout(Some(FEED_TIMEOUT)).unwrap();
                let tls = rustls::ServerConnection::new(config.clone()).unwrap();
                let mut stream = rustls::StreamOwned::new(tls, socket);
                let mut reader = BufReader::new(&mut stream);
                let mut line = String::new();
                while reader.read_line(&mut line).unwrap() > 0 && line != "\r\n" {
                    line.clear();
                }
                stream
                    .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                    .unwrap();
                stream.conn.send_close_notify();
                stream.flush().unwrap();
            }
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .tls_certs_only([root.clone()])
            .timeout(FEED_TIMEOUT)
            .build()
            .unwrap();
        assert_eq!(
            client
                .get(format!("https://{address}/"))
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        let updater = SignedArtifacts::new().feed(address, "windows-x86_64", Some(root));
        assert!(updater.check().await.unwrap().is_none());
        server.join().unwrap();
        endpoint.close().await;
    }

    #[tokio::test]
    async fn fake_feed_refuses_tampering_unsigned_bytes_and_replayed_versions() {
        let artifacts = SignedArtifacts::new();
        let signature = artifacts.sign("2.0.1", READY_BYTES);
        for (target, case) in [
            ("windows-x86_64", "valid"),
            ("darwin-aarch64", "valid"),
            ("darwin-aarch64", "tampered"),
            ("windows-x86_64", "unsigned"),
            ("darwin-aarch64", "replay"),
            ("windows-x86_64", "old"),
        ] {
            let version = match case {
                "old" => "0.0.1",
                "replay" => "9.9.9",
                _ => "2.0.1",
            };
            let signature = if case == "unsigned" { "" } else { &signature };
            let feed = FakeFeed::serve(version, signature, move |_| {
                if case == "tampered" {
                    b"changed installer"
                } else {
                    READY_BYTES
                }
            });
            let updater = artifacts.updater(feed.address, target);
            let update = updater.check().await.unwrap();
            if case == "old" {
                assert!(update.is_none());
                feed.assert_requests(&["/latest.json"]);
            } else {
                let result = update.unwrap().download(|_, _| {}, || {}).await;
                assert_eq!(result.is_ok(), case == "valid", "{case}");
                if let Err(error) = result {
                    assert_eq!(
                        error_kind(&error),
                        if case == "replay" {
                            "version"
                        } else {
                            "verification"
                        },
                        "{case}: refusals must come from signature validation"
                    );
                }
                feed.assert_requests(&["/latest.json", &format!("/{target}")]);
            }
        }
    }

    const AUTOMATIC_CHECK: Prepare = Prepare::Check;

    #[tokio::test(start_paused = true)]
    async fn concurrent_install_requests_share_the_operation_already_running() {
        let state = Updates::default();
        let running = state.begin(Prepare::Install).await.unwrap();
        let second = state.begin(Prepare::Install);
        tokio::pin!(second);
        assert!(tokio::time::timeout(IDLE_POLL, &mut second).await.is_err());
        drop(running);
        assert!(second.await.is_none());
        assert!(state.begin(Prepare::Install).await.is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn a_scheduled_check_skips_an_operation_in_progress() {
        let state = Updates::default();
        let _install = state.begin(Prepare::Install).await.unwrap();
        assert!(
            tokio::time::timeout(Duration::from_secs(1), state.begin(Prepare::Check))
                .await
                .expect("a check must not queue behind an installation")
                .is_none()
        );
    }

    #[tokio::test(start_paused = true)]
    async fn checks_follow_the_startup_clock_and_skip_ticks_spent_downloading() {
        let start = tokio::time::Instant::now();
        let (send, mut receive) = tokio::sync::mpsc::unbounded_channel();
        let timer = tokio::spawn(async move {
            let mut durations = [80, 650, 0].into_iter();
            scheduled_checks(FIRST_CHECK, CHECK_EVERY, || {
                send.send(start.elapsed().as_secs()).unwrap();
                tokio::time::sleep(Duration::from_secs(durations.next().unwrap()))
            })
            .await;
        });
        for due in [60, 360, 1260] {
            assert_eq!(receive.recv().await, Some(due));
        }
        timer.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn waiting_polls_every_two_seconds_including_time_spent_reading_activity() {
        let start = tokio::time::Instant::now();
        let (send, mut receive) = tokio::sync::mpsc::unbounded_channel();
        let timer = tokio::spawn(async move {
            scheduled_checks(IDLE_POLL, IDLE_POLL, || {
                send.send(start.elapsed()).unwrap();
                tokio::time::sleep(Duration::from_millis(800))
            })
            .await;
        });
        for due in [2, 4, 6] {
            assert_eq!(receive.recv().await, Some(Duration::from_secs(due)));
        }
        timer.abort();
    }

    #[tokio::test]
    async fn retry_after_a_failed_download_reads_the_corrected_feed() {
        let state = Updates::default();
        let artifacts = SignedArtifacts::new();
        let bad = FakeFeed::serve("2.0.1", &artifacts.sign("2.0.1", READY_BYTES), |_| {
            NEW_BYTES
        });
        let failure = prepare_update(
            &state,
            || Ok(artifacts.updater(bad.address, "windows-x86_64")),
            None,
        )
        .await;
        assert_eq!(failure, Err("verification".into()));
        record_error(&state, failure.map(|_| ())).await;
        let fixed = FakeFeed::serve("2.0.2", &artifacts.sign("2.0.2", NEW_BYTES), |_| NEW_BYTES);
        assert!(prepare_from(&state, Prepare::Install, &artifacts, fixed.address).await);
        assert_update(&state, "ready", "2.0.2", NEW_BYTES).await;
        bad.assert_requests(&["/latest.json", "/windows-x86_64"]);
    }

    async fn prepare_from(
        state: &Updates,
        action: Prepare,
        artifacts: &SignedArtifacts,
        address: SocketAddr,
    ) -> bool {
        let Some(_operation) = state.begin(action).await else {
            return false;
        };
        prepare_update(
            state,
            || Ok(artifacts.updater(address, "windows-x86_64")),
            None,
        )
        .await
        .unwrap()
    }

    async fn ready_download() -> (Updates, SignedArtifacts, FakeFeed) {
        let state = Updates::default();
        let artifacts = SignedArtifacts::new();
        let feed = FakeFeed::serve("2.0.1", &artifacts.sign("2.0.1", READY_BYTES), |_| {
            READY_BYTES
        });
        assert!(prepare_from(&state, AUTOMATIC_CHECK, &artifacts, feed.address).await);
        assert_update(&state, "ready", "2.0.1", READY_BYTES).await;
        (state, artifacts, feed)
    }

    #[tokio::test]
    async fn installer_keeps_status_and_device_settings_available_and_rolls_back_on_failure() {
        let (state, artifacts, _feed) = ready_download().await;
        state.pending.lock().await.view.state = "installing";
        let state = Arc::new(state);
        let store = Arc::new(DeviceStore::new(
            artifacts.directory.path().join("device.json"),
            Default::default(),
        ));
        let (during, settings) = (Arc::clone(&state), Arc::clone(&store));
        let result = apply_ready(&state, &store, move |_, _| {
            assert_eq!(during.pending.try_lock().unwrap().view.state, "installing");
            assert_eq!(settings.try_get().unwrap().update_receipt, "2.0.1");
            Err("failed".into())
        })
        .await;
        assert_eq!(result, Err("failed".into()));
        assert!(store.get().await.update_receipt.is_empty());
        assert_eq!(installer(&*state.pending.lock().await), Some(READY_BYTES));
    }

    #[tokio::test]
    async fn files_that_cannot_be_put_in_place_install_the_whole_update_instead() {
        let (state, artifacts, feed) = ready_download().await;
        let store = DeviceStore::new(
            artifacts.directory.path().join("device.json"),
            Default::default(),
        );
        state.pending.lock().await.package = Some(Package::Files(Arc::default()));
        let result = install(&state, &store, |update, package| match package {
            Package::Files(_) => Err("install".into()),
            Package::Installer(bytes) => update.verify(bytes).map_err(|_| "unverified".into()),
        })
        .await;
        assert_eq!(result, Ok(()));
        assert_eq!(store.get().await.update_receipt, "2.0.1");
        assert_eq!(installer(&*state.pending.lock().await), Some(READY_BYTES));
        feed.assert_requests(&["/latest.json", "/windows-x86_64", "/windows-x86_64"]);
    }

    #[tokio::test]
    async fn a_failed_receipt_write_never_publishes_an_install_to_other_settings_writers() {
        let (state, artifacts, _feed) = ready_download().await;
        let store = DeviceStore::new(artifacts.directory.path().to_owned(), Default::default());
        let result = apply_ready(&state, &store, |_, _| panic!("receipt write failed")).await;
        assert_eq!(result, Err("storage".into()));
        assert!(store.get().await.update_receipt.is_empty());
    }

    fn installer(pending: &Pending) -> Option<&[u8]> {
        match pending.package.as_ref()? {
            Package::Installer(bytes) => Some(bytes),
            Package::Files(_) => None,
        }
    }

    async fn assert_update(state: &Updates, status: &str, version: &str, bytes: &[u8]) {
        let pending = state.pending.lock().await;
        assert_eq!(pending.view.state, status);
        assert_eq!(pending.view.version, version);
        assert_eq!(pending.view.notes, format!("Notes for {version}"));
        assert!(pending.view.error.is_empty());
        let update = pending.update.as_ref().unwrap();
        assert_eq!(update.version, version);
        assert_eq!(installer(&pending), Some(bytes));
        update.verify(bytes).unwrap();
    }

    #[tokio::test]
    async fn background_replaces_ready_update_only_after_new_download_verifies() {
        let (state, artifacts, _old_feed) = ready_download().await;
        let (started, downloading) = tokio::sync::oneshot::channel();
        let (finish, release) = std::sync::mpsc::channel();
        let mut started = Some(started);
        let feed = FakeFeed::serve("2.0.2", &artifacts.sign("2.0.2", NEW_BYTES), move |_| {
            started.take().unwrap().send(()).unwrap();
            release.recv_timeout(FEED_TIMEOUT).unwrap();
            NEW_BYTES
        });
        let (ready, ()) = tokio::join!(
            prepare_from(&state, AUTOMATIC_CHECK, &artifacts, feed.address),
            async {
                tokio::time::timeout(FEED_TIMEOUT, downloading)
                    .await
                    .unwrap()
                    .unwrap();
                assert_update(&state, "ready", "2.0.1", READY_BYTES).await;
                finish.send(()).unwrap();
            },
        );
        assert!(ready);
        assert_update(&state, "ready", "2.0.2", NEW_BYTES).await;
        feed.assert_requests(&["/latest.json", "/windows-x86_64"]);
    }

    fn trickle(
        status: &'static str,
        body: &'static [u8],
        pause: Duration,
        stop_at: Option<usize>,
    ) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap() != 0 && line != "\r\n" {
                line.clear();
            }
            write!(
                socket,
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            )
            .unwrap();
            for (index, piece) in body.chunks(4).enumerate() {
                if stop_at == Some(index) {
                    thread::sleep(FEED_TIMEOUT);
                    return;
                }
                socket.write_all(piece).unwrap();
                socket.flush().unwrap();
                thread::sleep(pause);
            }
        });
        address
    }

    #[tokio::test]
    async fn a_missing_manifest_or_package_never_replaces_verified_bytes() {
        let (state, artifacts, feed) = ready_download().await;
        let missing = || trickle("404 Not Found", b"", Duration::ZERO, None);
        let absent = Updates::default();
        assert_eq!(
            prepare_update(
                &absent,
                || Ok(artifacts.updater(missing(), "windows-x86_64")),
                None
            )
            .await,
            Err("feed".into())
        );
        assert!(absent.pending.lock().await.package.is_none());
        assert!(prepare_from(&state, AUTOMATIC_CHECK, &artifacts, missing()).await);
        let mut update = artifacts
            .updater(feed.address, "windows-x86_64")
            .check()
            .await
            .unwrap()
            .unwrap();
        update.download_url = format!("http://{}/missing", missing()).parse().unwrap();
        assert_eq!(
            download_while_moving(&update, DOWNLOAD_STALL).await,
            Err("feed")
        );
        assert_update(&state, "ready", "2.0.1", READY_BYTES).await;
    }

    #[tokio::test]
    async fn a_download_runs_as_long_as_its_bytes_keep_coming_and_fails_once_they_stop() {
        let artifacts = SignedArtifacts::new();
        let feed = FakeFeed::serve("2.0.1", &artifacts.sign("2.0.1", READY_BYTES), |_| {
            READY_BYTES
        });
        let mut update = artifacts
            .updater(feed.address, "windows-x86_64")
            .check()
            .await
            .unwrap()
            .unwrap();
        update.timeout = Some(Duration::from_millis(400));
        let stall = Duration::from_secs(1);

        update.download_url = format!(
            "http://{}/slow",
            trickle("200 OK", READY_BYTES, Duration::from_millis(150), None)
        )
        .parse()
        .unwrap();
        let started = std::time::Instant::now();
        assert_eq!(
            download_while_moving(&update, stall).await.unwrap(),
            READY_BYTES
        );
        assert!(started.elapsed() > Duration::from_secs(1));

        update.download_url = format!(
            "http://{}/stalled",
            trickle("200 OK", READY_BYTES, Duration::ZERO, Some(4))
        )
        .parse()
        .unwrap();
        let started = std::time::Instant::now();
        assert_eq!(download_while_moving(&update, stall).await, Err("feed"));
        assert!(started.elapsed() < FEED_TIMEOUT / 2);
    }

    #[tokio::test]
    async fn background_rechecks_without_downloading_same_or_older_versions() {
        let (state, artifacts, feed) = ready_download().await;
        assert!(prepare_from(&state, AUTOMATIC_CHECK, &artifacts, feed.address).await);
        feed.assert_requests(&["/latest.json", "/windows-x86_64", "/latest.json"]);

        let old_feed = FakeFeed::serve("2.0.0", "", |_| READY_BYTES);
        assert!(prepare_from(&state, AUTOMATIC_CHECK, &artifacts, old_feed.address).await);
        old_feed.assert_requests(&["/latest.json"]);
        assert_update(&state, "ready", "2.0.1", READY_BYTES).await;
    }

    #[tokio::test]
    async fn failed_new_download_preserves_the_verified_ready_update() {
        let (state, artifacts, _old_feed) = ready_download().await;
        let feed = FakeFeed::serve("2.0.2", &artifacts.sign("2.0.2", NEW_BYTES), |_| {
            b"tampered"
        });
        for action in [AUTOMATIC_CHECK, Prepare::Install] {
            assert!(prepare_from(&state, action, &artifacts, feed.address).await);
            assert_update(&state, "ready", "2.0.1", READY_BYTES).await;
        }
        feed.assert_requests(&[
            "/latest.json",
            "/windows-x86_64",
            "/latest.json",
            "/windows-x86_64",
        ]);
    }

    #[tokio::test]
    async fn pressing_prepares_the_newest_download_for_installation() {
        let (state, artifacts, _old_feed) = ready_download().await;
        let feed = FakeFeed::serve("2.0.2", &artifacts.sign("2.0.2", NEW_BYTES), |_| NEW_BYTES);
        let ready = prepare_from(&state, Prepare::Install, &artifacts, feed.address).await;
        assert_update(&state, "ready", "2.0.2", NEW_BYTES).await;
        assert_eq!(
            install_decision(false, true, ready, true),
            InstallDecision::Install
        );
        feed.assert_requests(&["/latest.json", "/windows-x86_64"]);
    }

    #[tokio::test]
    async fn pressing_with_an_unreachable_feed_uses_the_ready_download() {
        let (state, artifacts, feed) = ready_download().await;
        let address = feed.address;
        drop(feed);
        assert!(
            artifacts
                .updater(address, "windows-x86_64")
                .check()
                .await
                .is_err()
        );

        let ready = prepare_from(&state, Prepare::Install, &artifacts, address).await;
        assert_update(&state, "ready", "2.0.1", READY_BYTES).await;
        assert_eq!(
            install_decision(false, true, ready, true),
            InstallDecision::Install
        );
    }

    #[tokio::test]
    async fn waiting_and_installing_skip_the_feed_and_keep_the_selected_update() {
        let (state, artifacts, _old_feed) = ready_download().await;
        let feed = FakeFeed::serve("2.0.2", &artifacts.sign("2.0.2", NEW_BYTES), |_| NEW_BYTES);
        for status in ["waiting", "installing"] {
            state.pending.lock().await.view.state = status;
            for action in [AUTOMATIC_CHECK, Prepare::Install] {
                assert!(!prepare_from(&state, action, &artifacts, feed.address).await);
                assert_update(&state, status, "2.0.1", READY_BYTES).await;
            }
        }
        feed.assert_requests(&[]);
    }

    #[test]
    fn newer_update_uses_semver_precedence() {
        assert!(newer_version("2.0.10", "2.0.2"));
        assert!(newer_version("2.0.2-rc.10", "2.0.2-rc.2"));
        assert!(newer_version("2.0.2", "2.0.2-rc.10"));
        assert!(!newer_version("2.0.1", "2.0.2"));
        assert!(!newer_version("2.0.2-rc.10", "2.0.2"));
        assert!(!newer_version("2.0.2+later", "2.0.2"));
    }

    #[test]
    fn only_a_press_installs_and_a_scheduled_check_only_downloads() {
        assert!(asks_to_install(&Prepare::Install));
        assert!(!asks_to_install(&Prepare::Check));
    }

    #[test]
    fn a_ready_download_alone_is_not_an_install_request() {
        assert_eq!(
            install_decision(false, false, true, true),
            InstallDecision::None
        );
    }

    #[test]
    fn pressing_installs_when_idle_or_waits_until_members_finish() {
        assert_eq!(
            install_decision(false, true, true, true),
            InstallDecision::Install
        );
        assert_eq!(
            install_decision(false, true, true, false),
            InstallDecision::Wait
        );
        assert_eq!(
            install_decision(true, false, true, false),
            InstallDecision::Wait
        );
        assert_eq!(
            install_decision(true, false, true, true),
            InstallDecision::Install
        );
        assert_eq!(
            install_decision(false, true, false, true),
            InstallDecision::None
        );
    }

    #[test]
    fn cancelling_clears_consent_before_a_later_idle_poll() {
        let mut pending = Pending::default();
        pending.view.state = "waiting";
        pending.cancel();
        assert_eq!(pending.view.state, "ready");
        assert_eq!(
            install_decision(pending.view.state == "waiting", false, true, true),
            InstallDecision::None
        );
    }

    #[test]
    fn only_a_complete_idle_roster_allows_installation() {
        assert!(members_idle(
            &json!({"members":[{"activity":"idle","waiting":false}]})
        ));
        for state in ["working", "thinking", "blocked", "waiting"] {
            assert!(!members_idle(
                &json!({"members":[{"activity":state,"waiting":false}]})
            ));
        }
        assert!(!members_idle(
            &json!({"members":[{"activity":"idle","waiting":true}]})
        ));
        assert!(!members_idle(&json!({"members":[]})));
        assert!(!members_idle(&json!({})));
    }
}
