use crate::{
    core_process::{CoreApi, CoreProcess, startup_database_refusal},
    device_settings::DeviceStore,
};
use semver::Version;
use serde::Serialize;
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};
use tokio::sync::Mutex;

const UPDATE_TIMEOUT: Duration = Duration::from_secs(120);
const DOWNLOAD_STALL: Duration = Duration::from_secs(60);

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
#[derive(Default)]
struct Pending {
    view: View,
    update: Option<Update>,
    bytes: Option<Vec<u8>>,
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

fn error_kind(error: &tauri_plugin_updater::Error) -> &'static str {
    use tauri_plugin_updater::Error;
    match error {
        Error::MissingSignedVersion | Error::SignedVersionMismatch { .. } => "version",
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) => "verification",
        _ => "feed",
    }
}

async fn auto(app: &AppHandle) -> bool {
    match app.try_state::<DeviceStore>() {
        Some(store) => store.get().await.auto_update,
        None => false,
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

enum Prepare {
    Check { download: bool },
    Install,
}

fn newer_version(found: &str, ready: &str) -> bool {
    match (Version::parse(found), Version::parse(ready)) {
        (Ok(found), Ok(ready)) => found.cmp_precedence(&ready).is_gt(),
        _ => false,
    }
}

async fn prepare_update(
    state: &Updates,
    action: Prepare,
    build: impl FnOnce() -> Result<Updater, &'static str>,
) -> Result<bool, String> {
    let (ready, found) = {
        let mut pending = state.pending.lock().await;
        if matches!(pending.view.state, "waiting" | "installing") {
            return Ok(false);
        }
        let ready = pending.bytes.is_some();
        let found = if !ready && matches!(action, Prepare::Install) {
            pending.update.clone()
        } else {
            None
        };
        if !ready && found.is_none() {
            pending.view.state = "checking";
        }
        (ready, found)
    };
    let candidate = match found {
        Some(update) => Ok(Some(update)),
        None => match build() {
            Ok(updater) => updater.check().await.map_err(|error| error_kind(&error)),
            Err(error) => Err(error),
        },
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
    let download = !matches!(action, Prepare::Check { download: false });
    if ready {
        if !download
            || !pending
                .update
                .as_ref()
                .is_some_and(|current| newer_version(&update.version, &current.version))
        {
            return Ok(true);
        }
    } else {
        pending.view = View::for_update(&update, if download { "downloading" } else { "found" });
        pending.update = Some(update.clone());
        if !download {
            return Ok(false);
        }
    }
    drop(pending);

    let bytes = match download_while_moving(&update, DOWNLOAD_STALL).await {
        Ok(bytes) => bytes,
        Err(_) if ready => return Ok(true),
        Err(error) => return Err(error.into()),
    };
    *state.pending.lock().await = Pending {
        view: View::for_update(&update, "ready"),
        update: Some(update),
        bytes: Some(bytes),
    };
    Ok(true)
}

async fn download_while_moving(update: &Update, stall: Duration) -> Result<Vec<u8>, &'static str> {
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
        .call_within("members.list", json!({}), Duration::from_secs(2))
        .await
    {
        Ok(value) => members_idle(&value),
        Err(error) => startup_database_refusal(&error),
    }
}

#[derive(Debug, PartialEq)]
enum InstallDecision {
    None,
    Wait,
    Install,
}

fn install_decision(waiting: bool, pressed: bool, ready: bool, idle: bool) -> InstallDecision {
    match (waiting, pressed, ready, idle) {
        (false, false, _, _) | (_, _, false, _) => InstallDecision::None,
        (_, _, true, true) => InstallDecision::Install,
        _ => InstallDecision::Wait,
    }
}

async fn install(app: &AppHandle, state: &Updates) -> Result<(), String> {
    let mut pending = state.pending.lock().await;
    let Some(update) = pending.update.as_ref() else {
        return Err("unavailable".into());
    };
    let Some(bytes) = pending.bytes.as_ref() else {
        return Err("unavailable".into());
    };
    update.verify(bytes).map_err(|error| error_kind(&error))?;
    let store = app.state::<DeviceStore>();
    let mut settings = store.lock().await;
    settings.update_receipt = update.version.clone();
    settings.save(store.path()).map_err(|_| "storage")?;
    if let Err(error) = update.install(bytes) {
        settings.update_receipt.clear();
        let _ = settings.save(store.path());
        return Err(error_kind(&error).into());
    }
    pending.view.state = "installing";
    drop(settings);
    drop(pending);
    app.request_restart();
    Ok(())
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
        (pending.view.state == "waiting", pending.bytes.is_some())
    };
    let idle = if (waiting || pressed) && ready {
        match app.try_state::<Arc<CoreProcess>>() {
            Some(core) => safe_to_install(&core).await,
            None => false,
        }
    } else {
        false
    };
    let mut pending = state.pending.lock().await;
    let waiting = pending.view.state == "waiting";
    let decision = install_decision(waiting, pressed, ready, idle);
    match decision {
        InstallDecision::Install => {
            pending.view.state = "installing";
            drop(pending);
            install(app, state).await
        }
        InstallDecision::Wait => {
            pending.view.state = "waiting";
            Ok(())
        }
        InstallDecision::None => Ok(()),
    }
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
        if let Some(store) = app.try_state::<DeviceStore>() {
            let mut settings = store.lock().await;
            if settings.update_receipt == app.package_info().version.to_string() {
                let version = std::mem::take(&mut settings.update_receipt);
                if settings.save(store.path()).is_ok() {
                    view.installed = version;
                } else {
                    settings.update_receipt = version;
                }
            }
        }
        return view;
    }
    let _operation = state.operation.lock().await;
    let result = async {
        match action {
            "check" => {
                let download = auto(app).await;
                prepare_update(&state, Prepare::Check { download }, || build_updater(app)).await?;
            }
            "install" => {
                if prepare_update(&state, Prepare::Install, || build_updater(app)).await? {
                    consider_install(app, &state, true).await?;
                }
            }
            _ => unreachable!("validated update action"),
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

pub fn start(app: &AppHandle) {
    if crate::native_journey() {
        return;
    }
    let background = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_check = None;
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            if !auto(&background).await {
                last_check = None;
                continue;
            }
            if last_check
                .is_none_or(|time: std::time::Instant| time.elapsed() >= Duration::from_secs(3600))
            {
                operate(&background, "check").await;
                last_check = Some(std::time::Instant::now());
            }
        }
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let state = app.state::<Updates>();
            if let Ok(_operation) = state.operation.try_lock() {
                let waiting = state.pending.lock().await.view.state == "waiting";
                if !waiting {
                    continue;
                }
                let result = consider_install(&app, &state, false).await;
                record_error(&state, result).await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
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

    struct SignedArtifacts {
        directory: tempfile::TempDir,
        key: PathBuf,
        cli: PathBuf,
    }

    impl SignedArtifacts {
        fn new() -> Self {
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

        fn sign(&self, version: &str, bytes: &[u8]) -> String {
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

        fn updater(&self, address: SocketAddr, target: &str) -> Updater {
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
                .endpoints(vec![
                    format!("http://{address}/latest.json").parse().unwrap(),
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

    const AUTOMATIC_CHECK: Prepare = Prepare::Check { download: true };

    async fn prepare_from(
        state: &Updates,
        action: Prepare,
        artifacts: &SignedArtifacts,
        address: SocketAddr,
    ) -> bool {
        let _operation = state.operation.lock().await;
        prepare_update(state, action, || {
            Ok(artifacts.updater(address, "windows-x86_64"))
        })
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

    async fn assert_update(state: &Updates, status: &str, version: &str, bytes: &[u8]) {
        let pending = state.pending.lock().await;
        assert_eq!(pending.view.state, status);
        assert_eq!(pending.view.version, version);
        assert_eq!(pending.view.notes, format!("Notes for {version}"));
        assert!(pending.view.error.is_empty());
        let update = pending.update.as_ref().unwrap();
        assert_eq!(update.version, version);
        assert_eq!(pending.bytes.as_deref(), Some(bytes));
        update.verify(pending.bytes.as_deref().unwrap()).unwrap();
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

    fn trickle(body: &'static [u8], pause: Duration, stop_at: Option<usize>) -> SocketAddr {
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
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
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
            trickle(READY_BYTES, Duration::from_millis(150), None)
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
            trickle(READY_BYTES, Duration::ZERO, Some(4))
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
    fn download_and_idle_members_are_not_consent() {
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
