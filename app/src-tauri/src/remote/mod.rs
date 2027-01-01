mod allow;
mod devices;
pub mod events;
mod pairing;
mod picture;
mod requests;
mod stores;
#[cfg(test)]
mod tests;

use crate::{
    commands::{self, MainEvent},
    core_process::{CORE_READY, CORE_RESTARTED, CoreApi, CoreProcess},
    schedule_awake,
};
use devices::{Connections, Device, Document};
use pairing::Pairing;
use raphael_link::{Connection, Endpoint, Error, Gate, Pair, Request, Result, SecretKey};
use serde_json::{Value, json};
use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use stores::Stores;
use tauri::{AppHandle, Manager, Webview};
use tokio::sync::Mutex;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct PhoneNews {
    pub closed: bool,
}

#[derive(Default)]
struct State {
    document: Option<Document>,
    endpoint: Option<Endpoint>,
    connections: Connections,
    pairing: Pairing,
    generation: u64,
}

impl State {
    fn cancel(&mut self) {
        self.generation += 1;
        self.pairing = Pairing::default();
    }

    async fn stop(&mut self) {
        self.cancel();
        self.connections.stop();
        if let Some(endpoint) = self.endpoint.take() {
            if self.document.as_ref().is_some_and(|doc| doc.awake) {
                let _ = schedule_awake::phone(false);
            }
            endpoint.close().await;
        }
    }

    fn view(&self) -> Result<Value> {
        let document = self.document.as_ref().ok_or(Error::Offline)?;
        let mut view = json!({"enabled":self.endpoint.is_some(),"awake":document.awake,"phones":document.phones});
        for (phone, device) in view["phones"]
            .as_array_mut()
            .into_iter()
            .flatten()
            .zip(&document.phones)
        {
            phone["online"] = json!(self.connections.online(&device.key));
        }
        self.pairing.show(&mut view)?;
        Ok(view)
    }
}

pub struct Remote<C = CoreProcess> {
    desk: Option<crate::dictation::DeskHandle>,
    core: Arc<C>,
    state: Arc<Mutex<State>>,
    stores: Arc<Stores>,
}

impl<C: CoreApi> Remote<C> {
    async fn load(self: &Arc<Self>, state: &mut State) -> Result<()> {
        if state.document.is_none() {
            let value = self
                .core
                .call("remote.read", json!({}))
                .await
                .map_err(|_| Error::Offline)?;
            let doc = serde_json::from_value::<Option<Document>>(value)
                .map_err(|_| Error::Invalid)?
                .unwrap_or_default();
            state.document = Some(doc);
        }
        Ok(())
    }

    async fn enable(self: &Arc<Self>, state: &mut State, doc: &Document) -> Result<()> {
        if state.endpoint.is_some() {
            return Ok(());
        }
        let endpoint =
            raphael_link::bind(SecretKey::from_bytes(&doc.secret), true, cfg!(test)).await?;
        if doc.awake && schedule_awake::phone(true).is_err() {
            endpoint.close().await;
            return Err(Error::Offline);
        }
        tokio::spawn(raphael_link::serve(
            endpoint.clone(),
            self.clone(),
            events::bus(),
        ));
        state.endpoint = Some(endpoint);
        Ok(())
    }

    async fn ready(self: &Arc<Self>) -> Result<()> {
        let mut state = self.state.lock().await;
        self.load(&mut state).await?;
        if let Some(doc) = state.document.clone()
            && doc.enabled
        {
            self.enable(&mut state, &doc).await?;
        }
        Ok(())
    }

    async fn control(self: &Arc<Self>, action: &str, key: &str) -> Result<Value> {
        let mut state = self.state.lock().await;
        self.load(&mut state).await?;
        let mut doc = state.document.clone().ok_or(Error::Offline)?;
        match action {
            "status" => return state.view(),
            "cancel" => {
                state.cancel();
                return state.view();
            }
            "enable" | "disable" => {
                doc.enabled = action == "enable";
                if doc.enabled {
                    self.enable(&mut state, &doc).await?;
                } else {
                    state.stop().await;
                }
            }
            "remove" => {
                if state
                    .pairing
                    .pending
                    .as_ref()
                    .is_some_and(|pending| pending.peer.remote_id().to_string() == key)
                {
                    state.cancel();
                }
                state.connections.remove(key);
                doc.phones.retain(|phone| phone.key != key);
            }
            "awake" | "sleep" if state.endpoint.is_some() => {
                doc.awake = action == "awake";
                schedule_awake::phone(doc.awake).map_err(|_| Error::Offline)?;
            }
            "pair" => {
                let endpoint = state.endpoint.as_ref().ok_or(Error::Offline)?;
                let address = endpoint.addr();
                state.cancel();
                state.pairing = Pairing::issue(address, now());
                let generation = state.generation;
                let weak = Arc::downgrade(self);
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(180)).await;
                    if let Some(remote) = weak.upgrade() {
                        let mut state = remote.state.lock().await;
                        if state.generation == generation {
                            state.cancel();
                            changed();
                        }
                    }
                });
                return state.view();
            }
            "allow" | "deny" => {
                let pending = state
                    .pairing
                    .pending
                    .as_ref()
                    .filter(|p| p.peer.remote_id().to_string() == key)
                    .ok_or(Error::Invalid)?;
                if action == "allow" {
                    doc.phones.retain(|p| p.key != key);
                    doc.phones.push(Device {
                        key: key.into(),
                        name: pending.name.clone(),
                        paired: now(),
                        seen: now(),
                    });
                    self.save(&doc).await?;
                    state.document = Some(doc);
                }
                if let Some(pending) = state.pairing.pending.take() {
                    let _ = pending.answer.send(action == "allow");
                }
                state.cancel();
                return state.view();
            }
            _ => return Err(Error::Invalid),
        }
        if let Err(error) = self.save(&doc).await {
            if matches!(action, "enable" | "disable" | "remove") {
                state.stop().await;
                if let Some(previous) = state.document.as_mut() {
                    previous.enabled = false;
                }
            } else if let Some(previous) = state.document.as_ref() {
                let _ = schedule_awake::phone(previous.awake);
            }
            return Err(error);
        }
        state.document = Some(doc);
        state.view()
    }
}

impl<C> Remote<C> {
    async fn leave(&self) {
        let _ = tokio::time::timeout(Duration::from_secs(3), async {
            self.state.lock().await.stop().await
        })
        .await;
    }
}

fn changed() {
    commands::tell_main_window(MainEvent::PhoneChanged(PhoneNews { closed: false }))
}

impl<C: CoreApi> Gate for Remote<C> {
    async fn authorize(&self, peer: &Connection, pair: Option<Pair>) -> Result<()> {
        let key = peer.remote_id().to_string();
        let mut state = self.state.lock().await;
        if state.endpoint.is_none() {
            return Err(Error::Unauthorized);
        }
        let paired = state
            .document
            .as_ref()
            .is_some_and(|doc| doc.phones.iter().any(|p| p.key == key));
        if !paired {
            let pair = pair.ok_or(Error::Unauthorized)?;
            let wait = state.pairing.present(peer, pair, now())?;
            changed();
            drop(state);
            if !wait.await.unwrap_or(false) {
                return Err(Error::Unauthorized);
            }
            state = self.state.lock().await;
        }
        if state.endpoint.is_none() || peer.close_reason().is_some() {
            return Err(Error::Unauthorized);
        }
        state
            .document
            .as_mut()
            .and_then(|doc| doc.phones.iter_mut().find(|p| p.key == key))
            .ok_or(Error::Unauthorized)?
            .seen = now();
        state.connections.attach(peer);
        self.store_seen();
        let connection = peer.clone();
        let core = self.core.clone();
        let shared = self.state.clone();
        tokio::spawn(async move {
            connection.closed().await;
            let params = json!({"peer":key, "connection":connection.stable_id(),
                "method":"link.closed","params":{}});
            tokio::join!(
                async {
                    let _ = core.call("remote.call", params).await;
                },
                async {
                    shared.lock().await.connections.forget(&connection);
                    changed();
                }
            );
        });
        changed();
        Ok(())
    }

    async fn request(&self, peer: &Connection, request: Request) -> Result<Value> {
        allow::check(&request)?;
        let state = self.state.lock().await;
        if !state.connections.current(peer) {
            return Err(Error::Unauthorized);
        }
        requests::dispatch(self, peer, request, state).await
    }
}

fn starts(note: &str) -> bool {
    matches!(note, CORE_READY | CORE_RESTARTED | "keychain.asked_again")
}

pub fn start(app: &AppHandle) {
    let Some(core) = app.try_state::<Arc<CoreProcess>>() else {
        return;
    };
    let mut notifications = core.subscribe_page();
    let remote = Arc::new(Remote {
        core: core.inner().clone(),
        desk: app
            .try_state::<crate::dictation::DeskHandle>()
            .map(|d| d.inner().clone()),
        state: Arc::default(),
        stores: Arc::default(),
    });
    app.manage(remote.clone());
    tauri::async_runtime::spawn(async move {
        loop {
            match notifications.recv().await {
                Ok(note) => {
                    if starts(&note.method) && remote.ready().await.is_err() {
                        log::warn!("phone endpoint unavailable");
                    }
                    events::core(&note.method, &note.params);
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    events::core(CORE_READY, &Value::Null)
                }
                Err(_) => break,
            }
        }
    });
}

pub fn quit(app: &AppHandle) {
    if let Some(remote) = app.try_state::<Arc<Remote>>() {
        tauri::async_runtime::block_on(remote.leave());
    }
}

pub fn window_closed(app: &AppHandle) {
    if let Some(remote) = app.try_state::<Arc<Remote>>() {
        let remote = remote.inner().clone();
        tauri::async_runtime::spawn(async move {
            remote.state.lock().await.cancel();
            commands::tell_main_window(MainEvent::PhoneChanged(PhoneNews { closed: true }));
        });
    }
}

#[tauri::command]
pub async fn phone_control(
    webview: Webview,
    action: String,
    key: String,
) -> std::result::Result<Value, String> {
    commands::require_main(&webview)?;
    if action == "allow" && !webview.window().is_focused().unwrap_or(false) {
        return Err("window not focused".into());
    }
    let remote = webview
        .try_state::<Arc<Remote>>()
        .ok_or("offline")?
        .inner()
        .clone();
    remote
        .control(&action, &key)
        .await
        .map_err(|e| format!("{e:?}"))
}
