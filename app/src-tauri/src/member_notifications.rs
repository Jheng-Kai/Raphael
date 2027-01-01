use std::sync::Arc;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::{NotificationExt, PermissionState};
use tokio::sync::broadcast::error::RecvError;

use crate::{
    core_process::CoreProcess,
    notices::{LanguageCell, MEMBER_FINISHED, MEMBER_NEEDS_INPUT},
    rpc::{Notification, Notifications},
};

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct SidePlace {
    member_id: u64,
    conversation_id: u64,
    chat_id: String,
}

fn side_action(action: &str, data: &serde_json::Value) -> Option<crate::commands::MainEvent> {
    if action != "tap" {
        return None;
    }
    serde_json::from_value(data.clone())
        .ok()
        .map(crate::commands::MainEvent::OpenSideChat)
}

#[derive(Debug, PartialEq, Eq)]
struct MemberNotice {
    side: Option<SidePlace>,
    title: String,
    body: &'static str,
}

fn notice_from(event: &Notification, language: &str) -> Option<MemberNotice> {
    if event.method != "member.notice" || !event.params.get("notify")?.as_bool()? {
        return None;
    }
    event.params.get("member_id")?.as_u64()?;
    let name = event.params.get("name")?.as_str()?.trim();
    if name.is_empty() || name.chars().count() > 160 || name.chars().any(char::is_control) {
        return None;
    }
    let body = match event.params.get("kind")?.as_str()? {
        "finished" => MEMBER_FINISHED,
        "needs_input" => MEMBER_NEEDS_INPUT,
        _ => return None,
    }
    .text(language);
    Some(MemberNotice {
        side: serde_json::from_value(event.params.clone()).ok(),
        title: name.to_owned(),
        body,
    })
}

trait Notifier {
    fn permitted(&self) -> Result<bool, ()>;
    fn show(&self, notice: MemberNotice) -> Result<(), ()>;
}

struct DesktopNotifier(AppHandle);

impl Notifier for DesktopNotifier {
    fn permitted(&self) -> Result<bool, ()> {
        self.0
            .notification()
            .permission_state()
            .map(|state| state == PermissionState::Granted)
            .map_err(|_| ())
    }

    fn show(&self, notice: MemberNotice) -> Result<(), ()> {
        let mut builder = self
            .0
            .notification()
            .builder()
            .title(notice.title)
            .body(notice.body);
        if let Some(side) = notice.side {
            builder = builder.extra("side", side);
        }
        builder.show().map_err(|_| ())
    }
}

async fn listen<N: Notifier>(mut events: Notifications, notifier: N, language: LanguageCell) {
    loop {
        match events.recv().await {
            Ok(event) => {
                let Some(notice) = notice_from(&event, &language.get()) else {
                    continue;
                };
                match notifier.permitted() {
                    Ok(true) => {
                        if notifier.show(notice).is_err() {
                            log::warn!("could not deliver a member desktop notification");
                        }
                    }
                    Ok(false) => {}
                    Err(()) => log::warn!("could not check desktop notification permission"),
                }
            }
            Err(RecvError::Lagged(missed)) => {
                log::warn!("member notices: missed {missed} core events")
            }
            Err(RecvError::Closed) => break,
        }
    }
}

pub fn spawn(app: &AppHandle) {
    let Some(core) = app.try_state::<Arc<CoreProcess>>() else {
        return;
    };
    let opener = app.clone();
    if app
        .notification()
        .on_action(move |action| {
            if let Some(data) = action
                .notification()
                .and_then(|shown| shown.extra().get("side"))
                && let Some(event) = side_action(action.action_id(), data)
            {
                crate::show_main_window(&opener);
                crate::commands::tell_main_window(event);
            }
        })
        .is_err()
    {
        log::warn!("could not listen for notification presses");
    }
    let language = app
        .try_state::<LanguageCell>()
        .map(|cell| cell.inner().clone())
        .unwrap_or_default();
    tauri::async_runtime::spawn(listen(
        core.subscribe(),
        DesktopNotifier(app.clone()),
        language,
    ));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::{RpcClient, lock};
    use serde_json::json;
    use std::sync::{
        Mutex,
        atomic::{AtomicUsize, Ordering},
    };

    fn event(kind: &str) -> Notification {
        Notification {
            method: "member.notice".into(),
            params: json!({
                "member_id": 3, "name": "Ada", "kind": kind, "notify": true,
                "question": "private question", "answer": "private answer",
            }),
        }
    }

    struct FakeNotifier {
        permission: Result<bool, ()>,
        failures: bool,
        checked: Arc<AtomicUsize>,
        shown: Arc<Mutex<Vec<MemberNotice>>>,
    }

    impl Notifier for FakeNotifier {
        fn permitted(&self) -> Result<bool, ()> {
            self.checked.fetch_add(1, Ordering::SeqCst);
            self.permission
        }
        fn show(&self, notice: MemberNotice) -> Result<(), ()> {
            lock(&self.shown).push(notice);
            if self.failures { Err(()) } else { Ok(()) }
        }
    }

    #[test]
    fn raphael_uses_the_same_explicit_desktop_opt_in() {
        for kind in ["finished", "needs_input"] {
            let mut notice = event(kind);
            notice.params["member_id"] = json!(0);
            assert!(notice_from(&notice, "en").is_some());
            notice.params["notify"] = json!(false);
            assert!(notice_from(&notice, "en").is_none());
        }
    }

    #[test]
    fn only_explicit_opt_in_and_known_member_notices_are_accepted() {
        for kind in ["finished", "needs_input"] {
            assert!(notice_from(&event(kind), "en").is_some());
        }
        let valid = event("finished");
        for (field, value) in [
            ("notify", json!(false)),
            ("notify", json!(null)),
            ("notify", json!(1)),
            ("kind", json!("failed")),
            ("member_id", json!(-1)),
            ("name", json!("  ")),
            ("name", json!("Ada\nprivate")),
            ("name", json!("x".repeat(161))),
        ] {
            let mut invalid = valid.clone();
            invalid.params[field] = value;
            assert!(notice_from(&invalid, "en").is_none(), "{field}");
        }
        for field in ["notify", "kind", "member_id", "name"] {
            let mut invalid = valid.clone();
            invalid.params.as_object_mut().unwrap().remove(field);
            assert!(notice_from(&invalid, "en").is_none(), "{field}");
        }
        for method in [
            "agent.turn",
            "background.question",
            "members.changed",
            "member.notice.send",
        ] {
            let mut other = valid.clone();
            other.method = method.into();
            assert!(notice_from(&other, "en").is_none());
        }
    }

    #[test]
    fn a_side_notice_routes_a_tap_only_to_its_member_conversation_and_chat() {
        let mut input = event("needs_input");
        input.params["chat_id"] = json!("chat-one");
        input.params["conversation_id"] = json!(43);
        let notice = notice_from(&input, "en").unwrap();
        let place = serde_json::to_value(notice.side).unwrap();
        assert_eq!(
            place,
            json!({"chat_id":"chat-one","conversation_id":43,"member_id":3})
        );
        let open = side_action("tap", &place).unwrap();
        assert_eq!(
            serde_json::to_value(open).unwrap(),
            json!({"type":"OpenSideChat","chat_id":"chat-one","conversation_id":43,"member_id":3})
        );
        assert!(side_action("dismiss", &place).is_none());
        assert!(side_action("tap", &json!({"chat_id":"chat-one"})).is_none());
        assert!(
            notice_from(&event("needs_input"), "en")
                .unwrap()
                .side
                .is_none()
        );
    }

    #[test]
    fn notices_use_local_translations_and_never_include_task_contents() {
        for (language, finished, waiting) in [
            ("en", "Finished the task.", "Needs your reply."),
            ("ja", "作業が完了しました。", "返信を待っています。"),
            ("zh-TW", "工作已完成。", "需要你的回覆。"),
            ("zh-CN", "任务已完成。", "需要你回复。"),
            ("ko", "작업을 완료했습니다.", "답변을 기다리고 있습니다."),
            ("es", "Tarea completada.", "Espera tu respuesta."),
            ("fr", "Tâche terminée.", "En attente de votre réponse."),
            ("de", "Aufgabe erledigt.", "Wartet auf deine Antwort."),
            ("pt-BR", "Tarefa concluída.", "Aguardando sua resposta."),
            (
                "it",
                "Attività completata.",
                "In attesa della tua risposta.",
            ),
            ("ru", "Задача выполнена.", "Нужен ваш ответ."),
            ("vi", "Đã hoàn thành công việc.", "Đang chờ bạn trả lời."),
            ("th", "ทำงานเสร็จแล้ว", "กำลังรอคำตอบจากคุณ"),
            ("id", "Tugas selesai.", "Menunggu balasan Anda."),
            ("tr", "Görev tamamlandı.", "Yanıtınız bekleniyor."),
            ("unknown", "Finished the task.", "Needs your reply."),
        ] {
            for (kind, expected) in [("finished", finished), ("needs_input", waiting)] {
                assert_eq!(
                    notice_from(&event(kind), language),
                    Some(MemberNotice {
                        side: None,
                        title: "Ada".into(),
                        body: expected,
                    })
                );
            }
        }
    }

    #[tokio::test]
    async fn core_listener_delivers_both_kinds_without_a_window_or_page() {
        let sender = RpcClient::new();
        let receiver = sender.subscribe();
        let checked = Arc::new(AtomicUsize::new(0));
        let shown = Arc::new(Mutex::new(Vec::new()));
        sender.notify_local(event("finished"));
        sender.notify_local(event("needs_input"));
        let mut disabled = event("finished");
        disabled.params["notify"] = json!(false);
        sender.notify_local(disabled);
        let mut page_event = event("finished");
        page_event.method = "agent.turn".into();
        sender.notify_local(page_event);
        drop(sender);
        let language = LanguageCell::default();
        language.set("ja");
        listen(
            receiver,
            FakeNotifier {
                permission: Ok(true),
                failures: false,
                checked: checked.clone(),
                shown: shown.clone(),
            },
            language,
        )
        .await;
        assert_eq!(checked.load(Ordering::SeqCst), 2);
        assert_eq!(
            *lock(&shown),
            vec![
                MemberNotice {
                    side: None,
                    title: "Ada".into(),
                    body: "作業が完了しました。"
                },
                MemberNotice {
                    side: None,
                    title: "Ada".into(),
                    body: "返信を待っています。"
                },
            ]
        );
    }

    #[tokio::test]
    async fn denied_permissions_and_os_errors_do_not_stop_the_listener() {
        for permission in [Ok(false), Err(()), Ok(true)] {
            let sender = RpcClient::new();
            let receiver = sender.subscribe();
            let checked = Arc::new(AtomicUsize::new(0));
            let shown = Arc::new(Mutex::new(Vec::new()));
            sender.notify_local(event("finished"));
            sender.notify_local(event("needs_input"));
            drop(sender);
            listen(
                receiver,
                FakeNotifier {
                    permission,
                    failures: true,
                    checked: checked.clone(),
                    shown: shown.clone(),
                },
                LanguageCell::default(),
            )
            .await;
            assert_eq!(checked.load(Ordering::SeqCst), 2);
            assert_eq!(
                lock(&shown).len(),
                if permission == Ok(true) { 2 } else { 0 }
            );
        }
    }
}
