use super::*;

#[tokio::test]
async fn nothing_shows_that_it_listens_before_the_microphone_is_open() {
    for (press, sign) in [
        (HotkeyEvent::DictationDown, "show:listening"),
        (HotkeyEvent::AgentDown, "greet"),
    ] {
        let told = Arc::new(Mutex::new(Vec::new()));
        let sink = told.clone();
        let (c, gate) = with_gated_start_in(DictationMode::Toggle, FakeCore::default());
        let c = c.with_phase_report(Arc::new(move |phase, _, _| {
            sink.lock().unwrap().push(phase);
        }));
        let starting = c.on_hotkey(press, 0).expect("the start runs in a task");
        settle().await;
        assert!(c.overlay().events().is_empty());
        assert!(told.lock().unwrap().is_empty());

        gate.notify_one();
        starting.await.unwrap();
        assert_eq!(c.overlay().events(), vec![sign]);
        assert_eq!(*told.lock().unwrap(), [DictationPhase::Listening]);
    }
}

#[tokio::test]
async fn a_message_box_listens_only_once_the_microphone_is_open() {
    let (c, gate) = with_gated_start_in(DictationMode::Toggle, FakeCore::default());
    let (start, received) = voice_draft::recording(1, None);
    let starting = c.on_hotkey(start, 0).expect("the start runs in a task");
    settle().await;
    assert!(received.lock().unwrap().is_empty());

    gate.notify_one();
    starting.await.unwrap();
    assert_eq!(*received.lock().unwrap(), [json!({"phase": "listening"})]);
    assert!(c.overlay().events().is_empty());
}

#[tokio::test]
async fn a_question_let_go_before_the_microphone_is_open_shows_the_work_and_no_greeting() {
    let (core, gate) = agent_core(answer("", "Done")).gated("dictation.start");
    let c = controller_in(DictationMode::Hold, core, FakePaster::pasting("editor"));
    let starting = c
        .on_hotkey(HotkeyEvent::AgentDown, 0)
        .expect("the start runs in a task");
    let ending = c
        .on_hotkey(HotkeyEvent::AgentUp, 900)
        .expect("the stop runs in a task");
    settle().await;
    assert!(c.overlay().events().is_empty());

    gate.notify_one();
    starting.await.unwrap();
    ending.await.unwrap();
    assert_eq!(c.overlay().events()[0], "show:thinking");
    assert!(!c.overlay().events().contains(&"greet".to_owned()));
    assert_eq!(c.core().count("agent.ask"), 1);
}
