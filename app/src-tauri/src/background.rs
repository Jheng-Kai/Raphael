use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use tauri::AppHandle;
use tokio::sync::broadcast::error::RecvError;

use crate::core_process::{CORE_DOWN, CORE_RESTARTED, CoreApi, CoreProcess};
use crate::rpc::{Notification, Notifications, lock};
use crate::tray;

pub const WORKER_REPORT: &str = "worker.report";
pub const WORKER_CHANGED: &str = "worker.changed";
pub const BACKGROUND_QUESTION: &str = "background.question";

const RETRY: Duration = Duration::from_millis(500);
const GAP: Duration = Duration::from_millis(700);
pub const MAX_WAITING: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub prefix: String,
    pub text: String,
    pub notice: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    Say(Report),
    Running(bool),
    Nothing,
}

pub fn parse_report(params: &Value) -> Option<Report> {
    if !params.get("notify")?.as_bool()? {
        return None;
    }
    let prefix = params.get("prefix")?.as_str()?.trim();
    let text = params.get("text")?.as_str()?;
    (!prefix.is_empty()).then(|| Report {
        prefix: prefix.to_owned(),
        text: text.to_owned(),
        notice: false,
    })
}

pub fn parse_notice(params: &Value) -> Option<Report> {
    if !params.get("notify")?.as_bool()? || params.get("state")?.as_str()? != "waiting" {
        return None;
    }
    let notice = params.get("notice")?;
    let prefix = notice.get("prefix")?.as_str()?.trim();
    let text = notice.get("text")?.as_str()?;
    (!prefix.is_empty() && !text.trim().is_empty()).then(|| Report {
        prefix: prefix.to_owned(),
        text: text.to_owned(),
        notice: true,
    })
}

pub fn parse_running(params: &Value) -> Option<bool> {
    params.get("running")?.as_bool()
}

pub fn effect_of(notification: &Notification) -> Effect {
    match notification.method.as_str() {
        WORKER_REPORT => parse_report(&notification.params).map_or(Effect::Nothing, Effect::Say),
        BACKGROUND_QUESTION => {
            parse_notice(&notification.params).map_or(Effect::Nothing, Effect::Say)
        }
        WORKER_CHANGED => {
            parse_running(&notification.params).map_or(Effect::Nothing, Effect::Running)
        }
        CORE_RESTARTED | CORE_DOWN => Effect::Running(false),
        _ => Effect::Nothing,
    }
}

pub trait ReportStage {
    fn try_say(&self, prefix: &str, text: &str) -> Option<Duration>;

    fn try_notice(&self, prefix: &str, text: &str) -> Option<Duration> {
        self.try_say(prefix, text)
    }
}

#[derive(Clone, Default)]
pub struct Reports {
    queue: Arc<Mutex<VecDeque<Report>>>,
    draining: Arc<AtomicBool>,
}

impl Reports {
    #[cfg(test)]
    pub fn waiting(&self) -> usize {
        lock(&self.queue).len()
    }

    pub fn push<S>(&self, report: Report, stage: &Arc<S>)
    where
        S: ReportStage + Send + Sync + 'static,
    {
        {
            let mut queue = lock(&self.queue);
            if queue.len() >= MAX_WAITING {
                queue.pop_front();
            }
            queue.push_back(report);
        }
        if !self.draining.swap(true, Ordering::AcqRel) {
            let (queue, draining, stage) =
                (self.queue.clone(), self.draining.clone(), stage.clone());
            tokio::spawn(async move { drain(queue, draining, stage).await });
        }
    }
}

async fn drain<S: ReportStage>(
    queue: Arc<Mutex<VecDeque<Report>>>,
    draining: Arc<AtomicBool>,
    stage: Arc<S>,
) {
    let mut held: Option<Report> = None;
    loop {
        let next = held.take().or_else(|| lock(&queue).pop_front());
        let Some(report) = next else {
            draining.store(false, Ordering::Release);
            if lock(&queue).is_empty() || draining.swap(true, Ordering::AcqRel) {
                return;
            }
            continue;
        };
        let said = if report.notice {
            stage.try_notice(&report.prefix, &report.text)
        } else {
            stage.try_say(&report.prefix, &report.text)
        };
        match said {
            Some(stays) => tokio::time::sleep(stays + GAP).await,
            None => {
                held = Some(report);
                tokio::time::sleep(RETRY).await;
            }
        }
    }
}

pub fn announce_pending(core: Arc<CoreProcess>, mut notifications: Notifications) {
    tauri::async_runtime::spawn(async move {
        loop {
            if let Err(err) = core
                .call("worker.announce_pending", serde_json::json!({}))
                .await
            {
                log::warn!("background: could not ask for the interrupted reports: {err}");
            }
            loop {
                match notifications.recv().await {
                    Ok(notification) if restarts_the_core(&notification) => break,
                    Ok(_) | Err(RecvError::Lagged(_)) => {}
                    Err(RecvError::Closed) => return,
                }
            }
        }
    });
}

fn restarts_the_core(notification: &Notification) -> bool {
    notification.method == CORE_RESTARTED
}

pub fn spawn<S>(app: &AppHandle, stage: Arc<S>, mut notifications: Notifications)
where
    S: ReportStage + Send + Sync + 'static,
{
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let reports = Reports::default();
        loop {
            match notifications.recv().await {
                Ok(notification) => match effect_of(&notification) {
                    Effect::Say(report) => reports.push(report, &stage),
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
    use std::sync::atomic::AtomicUsize;

    fn notification(method: &str, params: Value) -> Notification {
        Notification {
            method: method.to_owned(),
            params,
        }
    }

    fn report(prefix: &str, text: &str) -> Report {
        Report {
            prefix: prefix.to_owned(),
            text: text.to_owned(),
            notice: false,
        }
    }

    fn notice(prefix: &str, text: &str) -> Report {
        Report {
            notice: true,
            ..report(prefix, text)
        }
    }

    #[test]
    fn only_a_restart_of_the_core_asks_for_the_interrupted_reports_again() {
        assert!(restarts_the_core(&notification(CORE_RESTARTED, json!({}))));
        for method in [CORE_DOWN, WORKER_REPORT, WORKER_CHANGED] {
            assert!(
                !restarts_the_core(&notification(method, json!({}))),
                "{method}"
            );
        }
    }

    #[test]
    fn only_opted_in_background_events_reach_the_overlay() {
        for notify in [Value::Null, json!(false), json!("true")] {
            assert!(
                parse_report(&json!({"notify": notify, "prefix": "Report", "text": "Done"}))
                    .is_none()
            );
            assert!(
                parse_notice(&json!({"notify": notify, "state": "waiting",
                "notice": {"prefix": "Notice", "text": "Needs input"}}))
                .is_none()
            );
        }
    }

    #[test]
    fn a_report_has_a_prefix_and_words() {
        let params = json!({"task_id": 3, "state": "done", "notify": true, "prefix": "告", "text": "三項待辦。"});
        assert_eq!(parse_report(&params), Some(report("告", "三項待辦。")));
        assert_eq!(
            parse_report(&json!({"notify": true, "prefix": "了", "text": ""})),
            Some(report("了", ""))
        );
    }

    #[test]
    fn a_report_that_cannot_be_said_is_nothing() {
        for params in [
            json!({}),
            json!({"text": "x"}),
            json!({"notify": true, "prefix": "告"}),
            json!({"notify": true, "prefix": "  ", "text": "x"}),
            json!({"notify": true, "prefix": 1, "text": "x"}),
            json!({"notify": true, "prefix": "告", "text": null}),
            json!("report"),
        ] {
            assert_eq!(parse_report(&params), None, "{params}");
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
    fn the_notifications_mean_what_they_say() {
        assert_eq!(
            effect_of(&notification(
                WORKER_REPORT,
                json!({"notify": true, "prefix": "告", "text": "完成。"})
            )),
            Effect::Say(report("告", "完成。"))
        );
        assert_eq!(
            effect_of(&notification(WORKER_CHANGED, json!({"running": true}))),
            Effect::Running(true)
        );
        assert_eq!(
            effect_of(&notification(WORKER_CHANGED, json!({"state": "queued"}))),
            Effect::Nothing
        );
        assert_eq!(
            effect_of(&notification(WORKER_REPORT, json!({"text": "no prefix"}))),
            Effect::Nothing
        );
        for method in ["audio.level", "dictation.progress", "agent.something"] {
            assert_eq!(effect_of(&notification(method, json!({}))), Effect::Nothing);
        }
    }

    #[test]
    fn a_question_of_the_background_is_told_once_when_it_opens() {
        let opened = json!({"task_id": 3, "question_id": "q", "member_id": 0, "state": "waiting", "notify": true,
                            "prefix": "問", "text": "是否讓「Notes」執行「note」？",
                            "notice": {"prefix": "告", "text": "有一件事等你處理。"}});
        assert_eq!(
            effect_of(&notification(BACKGROUND_QUESTION, opened)),
            Effect::Say(notice("告", "有一件事等你處理。"))
        );
        for ended in [
            json!({"task_id": 3, "question_id": "q", "state": "approved"}),
            json!({"task_id": 3, "question_id": "q", "state": "waiting"}),
            json!({"state": "waiting", "notify": true, "notice": {"prefix": "", "text": "x"}}),
            json!({"state": "waiting", "notify": true, "notice": {"prefix": "告", "text": " "}}),
        ] {
            assert_eq!(
                effect_of(&notification(BACKGROUND_QUESTION, ended.clone())),
                Effect::Nothing,
                "{ended}"
            );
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

    #[derive(Default)]
    struct FakeStage {
        busy: AtomicBool,
        said: Mutex<Vec<(String, String)>>,
        asked: AtomicUsize,
        page_in_front: AtomicBool,
    }

    impl FakeStage {
        fn said(&self) -> Vec<(String, String)> {
            lock(&self.said).clone()
        }
    }

    impl ReportStage for FakeStage {
        fn try_say(&self, prefix: &str, text: &str) -> Option<Duration> {
            self.asked.fetch_add(1, Ordering::SeqCst);
            if self.busy.load(Ordering::SeqCst) {
                return None;
            }
            lock(&self.said).push((prefix.to_owned(), text.to_owned()));
            Some(Duration::from_secs(3))
        }

        fn try_notice(&self, prefix: &str, text: &str) -> Option<Duration> {
            if self.page_in_front.load(Ordering::SeqCst) {
                return Some(Duration::ZERO);
            }
            self.try_say(prefix, text)
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_notice_is_said_like_a_report_unless_the_app_shows_the_question() {
        let stage = Arc::new(FakeStage::default());
        let reports = Reports::default();
        reports.push(notice("告", "有一件事等你處理。"), &stage);
        let_time_pass(1).await;
        assert_eq!(
            stage.said(),
            [("告".to_owned(), "有一件事等你處理。".to_owned())]
        );
        stage.page_in_front.store(true, Ordering::SeqCst);
        reports.push(notice("告", "進度官 等你處理。"), &stage);
        reports.push(report("告", "完成。"), &stage);
        let_time_pass(10).await;
        let said: Vec<_> = stage.said().into_iter().map(|(_, text)| text).collect();
        assert_eq!(said, ["有一件事等你處理。", "完成。"]);
    }

    async fn let_time_pass(seconds: u64) {
        tokio::time::sleep(Duration::from_secs(seconds)).await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_report_is_said_at_once_when_it_is_quiet() {
        let stage = Arc::new(FakeStage::default());
        let reports = Reports::default();
        reports.push(report("告", "完成。"), &stage);
        let_time_pass(1).await;
        assert_eq!(stage.said(), [("告".to_owned(), "完成。".to_owned())]);
        assert_eq!(reports.waiting(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn a_report_waits_while_the_person_dictates_or_asks_and_is_said_when_it_is_quiet() {
        let stage = Arc::new(FakeStage::default());
        stage.busy.store(true, Ordering::SeqCst);
        let reports = Reports::default();
        reports.push(report("告", "完成。"), &stage);
        let_time_pass(20).await;
        assert!(stage.said().is_empty(), "said over a recording");
        assert_eq!(reports.waiting(), 0);
        assert!(stage.asked.load(Ordering::SeqCst) > 1, "it keeps looking");
        stage.busy.store(false, Ordering::SeqCst);
        let_time_pass(1).await;
        assert_eq!(stage.said(), [("告".to_owned(), "完成。".to_owned())]);
        assert_eq!(reports.waiting(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn reports_are_said_one_at_a_time_in_the_order_they_came() {
        let stage = Arc::new(FakeStage::default());
        let reports = Reports::default();
        reports.push(report("告", "第一"), &stage);
        reports.push(report("告", "第二"), &stage);
        reports.push(report("否", "第三"), &stage);
        let_time_pass(1).await;
        assert_eq!(stage.said().len(), 1);
        let_time_pass(4).await;
        assert_eq!(stage.said().len(), 2);
        let_time_pass(4).await;
        let said: Vec<_> = stage.said().into_iter().map(|(_, text)| text).collect();
        assert_eq!(said, ["第一", "第二", "第三"]);
    }

    #[tokio::test(start_paused = true)]
    async fn when_too_many_wait_the_oldest_are_dropped() {
        let stage = Arc::new(FakeStage::default());
        stage.busy.store(true, Ordering::SeqCst);
        let reports = Reports::default();
        for n in 0..MAX_WAITING + 3 {
            reports.push(report("告", &format!("報告{n}")), &stage);
        }
        assert_eq!(reports.waiting(), MAX_WAITING);
        stage.busy.store(false, Ordering::SeqCst);
        let_time_pass(60).await;
        let said: Vec<_> = stage.said().into_iter().map(|(_, text)| text).collect();
        assert_eq!(said.len(), MAX_WAITING);
        assert_eq!(said[0], "報告3");
        assert_eq!(said.last().unwrap(), &format!("報告{}", MAX_WAITING + 2));
    }

    #[tokio::test(start_paused = true)]
    async fn a_report_that_is_waiting_to_be_said_is_not_pushed_out_by_the_ones_that_follow() {
        let stage = Arc::new(FakeStage::default());
        stage.busy.store(true, Ordering::SeqCst);
        let reports = Reports::default();
        reports.push(report("告", "最早"), &stage);
        let_time_pass(2).await;
        for n in 0..MAX_WAITING + 2 {
            reports.push(report("告", &format!("後來{n}")), &stage);
        }
        stage.busy.store(false, Ordering::SeqCst);
        let_time_pass(120).await;
        let said: Vec<_> = stage.said().into_iter().map(|(_, text)| text).collect();
        assert_eq!(said[0], "最早", "{said:?}");
        assert_eq!(said.len(), 1 + MAX_WAITING);
    }

    #[tokio::test(start_paused = true)]
    async fn a_report_that_comes_after_the_queue_ran_dry_is_said_too() {
        let stage = Arc::new(FakeStage::default());
        let reports = Reports::default();
        reports.push(report("告", "一"), &stage);
        let_time_pass(30).await;
        reports.push(report("告", "二"), &stage);
        let_time_pass(1).await;
        let said: Vec<_> = stage.said().into_iter().map(|(_, text)| text).collect();
        assert_eq!(said, ["一", "二"]);
    }
}
