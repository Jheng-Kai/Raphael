use serde_json::Value;
use tauri::AppHandle;
use tokio::sync::broadcast::error::RecvError;

use crate::core_process::{CORE_DOWN, CORE_RESTARTED};
use crate::rpc::{Notification, Notifications};
use crate::tray;

pub const WORKER_CHANGED: &str = "worker.changed";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    Running(bool),
    Nothing,
}

pub fn parse_running(params: &Value) -> Option<bool> {
    params.get("running")?.as_bool()
}

pub fn effect_of(notification: &Notification) -> Effect {
    match notification.method.as_str() {
        WORKER_CHANGED => {
            parse_running(&notification.params).map_or(Effect::Nothing, Effect::Running)
        }
        CORE_RESTARTED | CORE_DOWN => Effect::Running(false),
        _ => Effect::Nothing,
    }
}

pub fn spawn(app: &AppHandle, mut notifications: Notifications) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            match notifications.recv().await {
                Ok(notification) => match effect_of(&notification) {
                    Effect::Running(running) => tray::set_background_running(&app, running),
                    Effect::Nothing => {}
                },
                Err(RecvError::Lagged(missed)) => {
                    log::warn!("background: missed {missed} notifications from the core");
                }
                Err(RecvError::Closed) => break,
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn notification(method: &str, params: Value) -> Notification {
        Notification {
            method: method.to_owned(),
            params,
        }
    }

    #[test]
    fn whether_a_task_runs_is_a_boolean_or_nothing() {
        assert_eq!(parse_running(&json!({"running": true})), Some(true));
        assert_eq!(parse_running(&json!({"running": false})), Some(false));
        for params in [json!({}), json!({"running": 1}), json!({"running": "yes"})] {
            assert_eq!(parse_running(&params), None, "{params}");
        }
    }

    #[test]
    fn the_tray_alone_follows_the_background_and_nothing_of_it_is_said() {
        assert_eq!(
            effect_of(&notification(WORKER_CHANGED, json!({"running": true}))),
            Effect::Running(true)
        );
        assert_eq!(
            effect_of(&notification(WORKER_CHANGED, json!({"state": "queued"}))),
            Effect::Nothing
        );
        for method in [
            "worker.report",
            "background.question",
            "audio.level",
            "agent.something",
        ] {
            let params = json!({"notify": true, "state": "waiting", "prefix": "告", "text": "x"});
            assert_eq!(effect_of(&notification(method, params)), Effect::Nothing);
        }
    }

    #[test]
    fn a_core_that_restarts_or_goes_down_has_no_task_under_way() {
        for method in [CORE_RESTARTED, CORE_DOWN] {
            assert_eq!(
                effect_of(&notification(method, json!({}))),
                Effect::Running(false)
            );
        }
    }
}
