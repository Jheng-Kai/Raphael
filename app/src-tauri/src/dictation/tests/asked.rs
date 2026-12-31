use super::*;

fn pushed(session: &str, id: &str, timeout_ms: u64) -> Notification {
    let mut params = question(id, timeout_ms);
    params["session_id"] = json!(session);
    params["member_id"] = json!(3);
    params["conversation_id"] = json!(42);
    Notification {
        method: "agent.asked".into(),
        params,
    }
}

fn silent() -> Value {
    json!({"status": "done", "prefix": "", "text": "", "silent": true})
}

type Heard = Arc<Mutex<Vec<QuestionNews>>>;

fn listening(core: FakeCore) -> (Ctl, Heard) {
    let heard: Heard = Arc::new(Mutex::new(Vec::new()));
    let sink = heard.clone();
    let c = controller(core, FakePaster::pasting("chrome.exe"))
        .with_question_report(Arc::new(move |news| sink.lock().unwrap().push(news)));
    (c, heard)
}

fn news(heard: &Heard) -> Vec<String> {
    heard
        .lock()
        .unwrap()
        .iter()
        .map(|news| match news {
            QuestionNews::Open(prompt) => format!(
                "open {} {:?} {:?}",
                prompt.id, prompt.member_id, prompt.conversation_id
            ),
            QuestionNews::Closed(id) => format!("closed {id}"),
        })
        .collect()
}

async fn hear(c: &Ctl, notification: Notification) {
    c.on_notification(&notification, 0);
    settle().await;
}

#[tokio::test]
async fn a_question_of_a_turn_nothing_waited_for_opens_and_its_answer_carries_the_turn_on() {
    let core = FakeCore::with("agent.confirm", question("c-2", 0));
    let (c, heard) = listening(core);
    hear(&c, pushed("setup-1", "c-1", 0)).await;
    assert_eq!(news(&heard), ["open c-1 Some(3) Some(42)"]);
    assert_eq!(
        c.open_question().map(|open| open.id),
        Some("c-1".to_owned())
    );
    assert!(c.overlay().events().is_empty(), "untimed: no overlay");
    c.core().script("agent.confirm", Ok(question("c-2", 0)));
    c.on_confirm("c-1", true);
    settle().await;
    assert_eq!(
        c.core().call_params("agent.confirm"),
        json!({"id": "c-1", "approved": true})
    );
    assert_eq!(
        news(&heard)[1..],
        ["closed c-1", "open c-2 Some(3) Some(42)"]
    );
    c.core().script("agent.confirm", Ok(silent()));
    c.on_confirm("c-2", false);
    settle().await;
    assert_eq!(c.agent_stage(), None);
    assert_eq!(c.open_question(), None);
    assert_eq!(c.core().count("agent.ask"), 0);
}

#[tokio::test]
async fn taking_back_the_message_closes_the_question_that_was_pushed() {
    let (c, heard) = listening(FakeCore::default());
    hear(&c, pushed("queued-1", "c-1", 0)).await;
    c.retract("queued-1".into(), 3, Some(7))
        .await
        .unwrap()
        .unwrap();
    settle().await;
    assert_eq!(news(&heard)[1..], ["closed c-1"]);
    assert_eq!(c.core().count("agent.confirm"), 0);
    assert_eq!(c.agent_stage(), None);
}

#[tokio::test]
async fn a_core_that_goes_away_closes_the_question_that_was_pushed() {
    for method in [CORE_RESTARTED, crate::core_process::CORE_DOWN] {
        let (c, heard) = listening(FakeCore::default());
        hear(&c, pushed("queued-1", "c-1", 0)).await;
        hear(
            &c,
            Notification {
                method: method.into(),
                params: json!({}),
            },
        )
        .await;
        assert_eq!(news(&heard)[1..], ["closed c-1"], "{method}");
        assert_eq!(c.core().count("agent.confirm"), 0);
        assert_eq!(c.agent_stage(), None);
    }
}

#[tokio::test]
async fn a_new_question_of_a_session_that_still_shows_one_replaces_it() {
    let core = agent_core(question("c-1", 0));
    core.script("agent.confirm", Ok(silent()));
    let (c, heard) = listening(core);
    let turn = c
        .ask_composed("Save it", Vec::new(), 3, Some("typed-1".into()), None, None)
        .unwrap();
    until_stage(&c, AgentStage::Asking).await;
    hear(&c, pushed("typed-1", "c-2", 0)).await;
    assert_eq!(
        news(&heard)[1..],
        ["closed c-1", "open c-2 Some(3) Some(42)"]
    );
    turn.await.unwrap();
    c.on_confirm("c-1", false);
    settle().await;
    assert_eq!(c.core().count("agent.confirm"), 0);
    assert_eq!(
        c.open_question().map(|open| open.id),
        Some("c-2".to_owned())
    );
    c.on_confirm("c-2", true);
    settle().await;
    assert_eq!(
        c.core().all_params("agent.confirm"),
        [json!({"id": "c-2", "approved": true})]
    );
}

#[tokio::test]
async fn the_late_reply_to_an_old_no_leaves_the_new_question_open() {
    let core = agent_core(question("c-1", 0));
    core.script("agent.confirm", Ok(silent()));
    let (core, gate) = core.gated("agent.confirm");
    let (c, heard) = listening(core);
    let turn = c
        .ask_composed("Save it", Vec::new(), 3, Some("typed-1".into()), None, None)
        .unwrap();
    until_stage(&c, AgentStage::Asking).await;
    c.on_confirm("c-1", false);
    settle().await;
    hear(&c, pushed("typed-1", "c-2", 0)).await;
    gate.notify_one();
    turn.await.unwrap();
    assert_eq!(
        c.open_question().map(|open| open.id),
        Some("c-2".to_owned())
    );
    assert_eq!(news(&heard).last().unwrap(), "open c-2 Some(3) Some(42)");
}

#[tokio::test]
async fn a_pushed_question_with_parts_missing_does_nothing() {
    let (c, heard) = listening(FakeCore::default());
    for key in [
        "session_id",
        "member_id",
        "conversation_id",
        "confirm",
        "status",
    ] {
        let mut notification = pushed("queued-1", "c-1", 0);
        notification.params.as_object_mut().unwrap().remove(key);
        hear(&c, notification).await;
    }
    let mut empty = pushed("", "c-1", 0);
    empty.params["member_id"] = json!("3");
    hear(&c, empty).await;
    assert!(news(&heard).is_empty());
    assert_eq!(c.agent_stage(), None);
    assert!(c.core().calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn phone_and_window_share_one_armed_answer() {
    let (c, heard) = listening(FakeCore::with("agent.confirm", silent()));
    let answer = |origin| Confirmation {
        origin,
        id: "race".into(),
        approved: true,
        always: false,
        typed: None,
        drafts: None,
        groups: None,
    };
    let mut notice = pushed("turn", "race", 0);
    notice.params["confirm"]["tier"] = json!("T3");
    notice.params["confirm"]["facts"] =
        json!({"area":"files","action":"read","target":"plans.txt"});
    notice.params["confirm"]["phone"] =
        json!({"id":"race","state":"pending","digest":"f".repeat(64)});
    hear(&c, notice).await;
    assert!(!c.accept_answer(answer(Origin::Phone)));
    assert!(!c.accept_answer(answer(Origin::Window)));
    tokio::time::sleep(Duration::from_millis(610)).await;
    std::thread::scope(|scope| {
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let race = |origin| {
            let start = barrier.clone();
            let controller = c.clone();
            scope.spawn(move || {
                start.wait();
                controller.accept_answer(answer(origin))
            })
        };
        let window = race(Origin::Window);
        let phone = race(Origin::Phone);
        assert_ne!(phone.join().unwrap(), window.join().unwrap());
    });
    settle().await;
    assert_eq!(news(&heard), ["open race Some(3) Some(42)", "closed race"]);
    assert_eq!(c.core().count("agent.confirm"), 1);
}

#[tokio::test]
async fn a_phone_finds_and_answers_each_of_two_open_questions() {
    let core = FakeCore::with("agent.confirm", silent());
    core.script("agent.confirm", Ok(silent()));
    let (c, _) = listening(core);
    for (turn, id) in [("one", "c-1"), ("two", "c-2")] {
        let mut notice = pushed(turn, id, 0);
        notice.params["confirm"]["facts"] =
            json!({"area":"files","action":"read","target":"plans.txt"});
        notice.params["confirm"]["phone"] =
            json!({"id":id,"state":"pending","digest":id.repeat(8)});
        hear(&c, notice).await;
    }
    let desk = DeskHandle(Arc::new(c.clone()));
    assert_eq!(crate::conversation::find(Some(&desk), "c-3"), None);
    for id in ["c-2", "c-1"] {
        let shown = crate::conversation::find(Some(&desk), id).unwrap();
        assert_eq!(shown.phone.unwrap()["digest"], id.repeat(8));
        let answer = Confirmation {
            origin: Origin::Phone,
            id: id.into(),
            approved: true,
            always: false,
            typed: None,
            drafts: None,
            groups: None,
        };
        crate::conversation::answer(Some(&desk), answer).unwrap();
        settle().await;
        assert_eq!(crate::conversation::find(Some(&desk), id), None);
    }
    assert_eq!(c.core().count("agent.confirm"), 2);
}

#[tokio::test]
async fn unclassified_questions_stay_at_the_computer() {
    let (c, _) = listening(FakeCore::with("agent.confirm", silent()));
    hear(&c, pushed("turn", "closed", 0)).await;
    assert!(!c.accept_answer(Confirmation {
        origin: Origin::Phone,
        id: "closed".into(),
        approved: true,
        always: false,
        typed: None,
        drafts: None,
        groups: None
    }));
    assert!(c.open_question().is_some());
    c.on_confirm("closed", false);
    settle().await;
}
