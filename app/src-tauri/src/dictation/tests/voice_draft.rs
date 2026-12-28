use super::*;

pub(super) fn composed(text: &str) -> VoiceExtra {
    VoiceExtra {
        text: text.to_owned(),
        attachments: vec![json!({"name": "photo.png", "mime": "image/png", "data": "AQID"})],
        quote: Some(json!({"text": "Selected passage", "author": "You"})),
    }
}

#[tokio::test]
async fn a_page_draft_receives_the_transcript_without_a_voice_turn() {
    let c = agent(answer("", "Done"));
    let (start, received) = destination(1, Some((3, 42, false)));
    run(&c, start, 0).await;
    run(&c, HotkeyEvent::Composer(ComposerEdge::Keep(1)), 900).await;
    assert_eq!(
        received.lock().unwrap().last().unwrap(),
        &json!("幫我複製這句話")
    );
    assert_eq!(c.core().count("agent.ask"), 0);
    assert_eq!(voice_stage(&c), None);
}

fn composer(id: u32) -> (HotkeyEvent, Arc<Mutex<Vec<Value>>>) {
    destination(id, None)
}

pub(super) fn member_box(member: u64, conversation: u64, quick: bool) -> HotkeyEvent {
    destination(1, Some((member, conversation, quick))).0
}

pub(super) fn destination(
    id: u32,
    target: Option<(u64, u64, bool)>,
) -> (HotkeyEvent, Arc<Mutex<Vec<Value>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let channel = tauri::ipc::Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(json) = body {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str(&json).unwrap());
        }
        Ok(())
    });
    (
        HotkeyEvent::Composer(ComposerEdge::Start(VoiceBox::new(id, channel, target))),
        seen,
    )
}

fn draft_only(mode: DictationMode, core: FakeCore) -> Ctl {
    controller_in(mode, core, FakePaster::pasting("editor")).with_phase_report(Arc::new(
        |_, _, _| panic!("a draft reached the main window"),
    ))
}

#[tokio::test]
async fn composer_voice_uses_the_shell_and_returns_only_to_the_pressing_box_in_both_modes() {
    for mode in BOTH_MODES {
        let (c, media) = pausing(draft_only(
            mode,
            FakeCore::with("dictation.stop", transcript("  Draft words  ")),
        ));
        let (start, received) = composer(11);
        run(&c, start, 0).await;
        c.on_level(0.5);
        assert_eq!(media.seen(), ["pause"]);
        let beginning = c.core().call_params("dictation.start");
        assert_eq!(beginning["purpose"], "agent");
        assert_eq!(c.phase(), Phase::Recording);
        assert!(c.overlay().events().is_empty());
        assert!(!c.voice_composed(0, 1, composed("Wrong")));
        let (other, ignored) = composer(12);
        run(&c, other, 50).await;
        run(&c, HotkeyEvent::Composer(ComposerEdge::Up(12)), 100).await;
        run(&c, HotkeyEvent::Composer(ComposerEdge::Cancel(12)), 200).await;
        let (private, rejected) = destination(13, Some((3, 42, false)));
        run(&c, private, 250).await;
        assert_eq!(*rejected.lock().unwrap(), [json!({"phase":"cancelled"})]);
        run(&c, AgentUp, 300).await;
        assert_eq!(*ignored.lock().unwrap(), [json!({"phase":"cancelled"})]);
        assert_eq!(c.phase(), Phase::Recording);
        assert_eq!(c.core().count("dictation.start"), 1);
        run(&c, HotkeyEvent::Composer(ComposerEdge::Up(11)), 900).await;
        if mode == DictationMode::Toggle {
            assert_eq!(c.phase(), Phase::Recording);
            run(&c, HotkeyEvent::Composer(ComposerEdge::Down(11)), 1500).await;
            run(&c, HotkeyEvent::Composer(ComposerEdge::Up(11)), 1600).await;
        }
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert_eq!(media.seen(), ["pause", "resume"]);
        assert_eq!(
            c.core().call_params("dictation.stop"),
            json!({"session_id":beginning["session_id"]})
        );
        assert_eq!(
            *received.lock().unwrap(),
            [
                json!({"phase":"listening"}),
                json!({"level":0.5}),
                json!({"phase":"processing"}),
                json!("Draft words"),
            ]
        );
        assert_eq!(c.core().count("agent.ask"), 0);
        assert!(c.paster().delivered().is_empty());
        assert!(c.overlay().events().is_empty());
    }
}

#[tokio::test]
async fn composer_cancellation_during_recognition_discards_late_words_and_releases_the_recorder() {
    let (core, gate) = FakeCore::with("dictation.stop", transcript("late")).gated("dictation.stop");
    let c = draft_only(DictationMode::Hold, core);
    let (start, received) = composer(8);
    run(&c, start, 0).await;
    let ending = c
        .on_hotkey(HotkeyEvent::Composer(ComposerEdge::Up(8)), 1000)
        .unwrap();
    settle().await;
    assert_eq!(c.phase(), Phase::Processing);
    assert!(c.cancels_immediately());
    assert_eq!(c.cancel().last(), Some(false));
    run(&c, Cancel, 1100).await;
    gate.notify_one();
    ending.await.unwrap();
    assert_eq!(
        *received.lock().unwrap(),
        [
            json!({"phase":"listening"}),
            json!({"phase":"processing"}),
            json!({"phase":"cancelled"}),
        ]
    );
    let (next, delivered) = composer(9);
    run(&c, next, 2000).await;
    run(&c, HotkeyEvent::Composer(ComposerEdge::Cancel(8)), 2100).await;
    assert_eq!(c.phase(), Phase::Recording);
    run(&c, HotkeyEvent::Composer(ComposerEdge::Cancel(9)), 2200).await;
    assert_eq!(
        delivered.lock().unwrap().last(),
        Some(&json!({"phase":"cancelled"}))
    );
    assert_eq!(c.core().count("agent.ask"), 0);
    assert_eq!(c.phase(), Phase::Idle);
}

#[tokio::test]
async fn composer_failures_and_core_restarts_never_turn_a_draft_into_an_ask() {
    for method in ["dictation.start", "dictation.stop"] {
        let c = draft_only(
            DictationMode::Hold,
            FakeCore::failing(method, RpcError::new(NO_MICROPHONE, "missing")),
        );
        let (start, received) = composer(1);
        run(&c, start, 0).await;
        run(&c, HotkeyEvent::Composer(ComposerEdge::Up(1)), 900).await;
        assert_eq!(
            received.lock().unwrap().last(),
            Some(&json!({"phase":"failed"}))
        );
        assert!(
            received
                .lock()
                .unwrap()
                .contains(&json!({"notice":notices::NO_MIC.zh}))
        );
        assert!(c.overlay().events().is_empty());
        assert_eq!(c.phase(), Phase::Idle);
        assert_eq!(c.core().count("agent.ask"), 0);
    }
    let c = draft_only(DictationMode::Hold, FakeCore::default());
    let (start, received) = composer(1);
    run(&c, start, 0).await;
    c.on_core_restarted();
    assert_eq!(
        received.lock().unwrap().last(),
        Some(&json!({"phase":"failed"}))
    );
    assert_eq!(c.phase(), Phase::Idle);
}

#[tokio::test]
async fn a_composer_press_cannot_take_a_recording_from_main_or_global_dictation() {
    for first in [AgentDown, DictationDown] {
        let c = agent(answer("", "Main"));
        run(&c, first, 0).await;
        let (start, received) = composer(3);
        run(&c, start, 30).await;
        run(&c, HotkeyEvent::Composer(ComposerEdge::Up(3)), 80).await;
        assert_eq!(*received.lock().unwrap(), [json!({"phase":"cancelled"})]);
        assert_eq!(c.core().count("dictation.start"), 1);
        assert_eq!(c.phase(), Phase::Recording);
        run(&c, Cancel, 125).await;
    }
}

#[tokio::test]
async fn a_quiet_composer_returns_no_words_and_microphone_refusal_uses_the_shell_notice() {
    let c = draft_only(
        DictationMode::Hold,
        FakeCore::with("dictation.stop", transcript("   ")),
    );
    let (start, received) = composer(1);
    run(&c, start, 0).await;
    run(&c, HotkeyEvent::Composer(ComposerEdge::Up(1)), 900).await;
    assert_eq!(received.lock().unwrap().last(), Some(&json!("")));
    assert_eq!(c.core().count("agent.ask"), 0);
    assert_eq!(c.phase(), Phase::Idle);

    let c = draft_only(DictationMode::Toggle, FakeCore::default())
        .with_microphone_gate(Arc::new(|| Some(MIC_DENIED)));
    let (start, received) = composer(2);
    run(&c, start, 0).await;
    assert_eq!(
        *received.lock().unwrap(),
        [json!({"notice":MIC_DENIED.zh}), json!({"phase":"failed"})]
    );
    assert!(c.overlay().events().is_empty());
    assert_eq!(c.core().count("dictation.start"), 0);
    assert_eq!(c.phase(), Phase::Idle);
}

#[tokio::test]
async fn a_composer_auto_stop_shows_only_its_own_progress_and_completes_the_overlay() {
    let (core, gate) =
        FakeCore::with("dictation.stop", transcript("Finished")).gated("dictation.stop");
    let c = draft_only(DictationMode::Toggle, core);
    let (start, received) = composer(1);
    run(&c, start, 0).await;
    run(&c, HotkeyEvent::Composer(ComposerEdge::Up(1)), 200).await;
    let id = session_of(&c);
    run(
        &c,
        HotkeyEvent::Composer(ComposerEdge::Visible(1, false)),
        300,
    )
    .await;
    let stop = c.on_silence(&json!({"session_id": id}), 3000).unwrap();
    settle().await;
    c.on_progress(&progress_params("another", "transcribing", 2, 3));
    c.on_progress(&progress_params(&id, "transcribing", 1, 3));
    gate.notify_one();
    stop.await.unwrap();
    assert_eq!(
        c.overlay().timeline(),
        [
            "show:listening",
            "mode:thinking",
            "progress:transcribing:1/3:4.5",
            "hide"
        ]
    );
    assert_eq!(*c.overlay().completions.lock().unwrap(), 1);
    assert_eq!(received.lock().unwrap().last(), Some(&json!("Finished")));
    assert_eq!(c.core().count("agent.ask"), 0);
    assert_eq!(c.phase(), Phase::Idle);
}

#[tokio::test]
async fn the_round_stop_keeps_the_words_while_send_keeps_the_named_conversation() {
    for keep in [true, false] {
        let core = FakeCore::with("dictation.stop", transcript("Voice"));
        core.script("agent.ask", Ok(answer("", "Done")));
        let c = draft_only(DictationMode::Toggle, core);
        let (start, received) = destination(2, Some((3, 42, false)));
        run(&c, start, 0).await;
        run(&c, HotkeyEvent::Composer(ComposerEdge::Up(2)), 10).await;
        run(&c, HotkeyEvent::Composer(ComposerEdge::Keep(3)), 200).await;
        assert_eq!(c.phase(), Phase::Recording);
        if keep {
            run(&c, HotkeyEvent::Composer(ComposerEdge::Keep(2)), 800).await;
            assert_eq!(c.core().count("agent.ask"), 0);
            assert_eq!(received.lock().unwrap().last().unwrap(), &json!("Voice"));
        } else {
            assert!(c.voice_composed(3, 42, composed("First")));
            run(&c, HotkeyEvent::Composer(ComposerEdge::Down(2)), 800).await;
            let sent = c.core().call_params("agent.ask");
            assert_eq!(sent["member_id"], 3);
            assert_eq!(sent["conversation_id"], 42);
            assert_eq!(sent["text"], "First Voice");
            assert_eq!(sent["quote"]["text"], "Selected passage");
            assert_eq!(
                received.lock().unwrap().last().unwrap(),
                &json!({"phase":"pasted"})
            );
        }
        assert!(c.overlay().events().is_empty());
    }
}

#[tokio::test]
async fn only_the_visible_recording_surface_gets_levels_and_progress() {
    for address in [None, Some((3, 42, false))] {
        let (core, gate) =
            FakeCore::with("dictation.stop", transcript("Voice")).gated("dictation.stop");
        let c = draft_only(DictationMode::Toggle, core);
        let (start, received) = destination(4, address);
        run(&c, start, 0).await;
        let id = session_of(&c);
        c.on_level(0.5);
        c.on_sound(&json!({"session_id":id, "heard":false}));
        assert!(
            received
                .lock()
                .unwrap()
                .iter()
                .all(|event| event.get("notice").is_none())
        );
        assert!(c.overlay().events().is_empty());
        run(
            &c,
            HotkeyEvent::Composer(ComposerEdge::Visible(6, false)),
            300,
        )
        .await;
        run(
            &c,
            HotkeyEvent::Composer(ComposerEdge::Visible(4, false)),
            310,
        )
        .await;
        run(
            &c,
            HotkeyEvent::Composer(ComposerEdge::Visible(4, false)),
            320,
        )
        .await;
        c.on_level(0.25);
        run(
            &c,
            HotkeyEvent::Composer(ComposerEdge::Visible(4, true)),
            500,
        )
        .await;
        c.on_level(0.75);
        let turn = c
            .on_hotkey(HotkeyEvent::Composer(ComposerEdge::Keep(4)), 900)
            .unwrap();
        settle().await;
        c.on_progress(&progress_params(&id, "transcribing", 1, 3));
        assert_eq!(
            c.overlay().timeline(),
            ["show:listening", "level:0.25", "hide"]
        );
        run(
            &c,
            HotkeyEvent::Composer(ComposerEdge::Visible(4, false)),
            910,
        )
        .await;
        run(
            &c,
            HotkeyEvent::Composer(ComposerEdge::Visible(4, true)),
            950,
        )
        .await;
        gate.notify_one();
        turn.await.unwrap();
        assert_eq!(
            c.overlay().timeline(),
            [
                "show:listening",
                "level:0.25",
                "hide",
                "show:thinking",
                "hide"
            ]
        );
        let events = received.lock().unwrap();
        assert_eq!(
            events
                .iter()
                .filter_map(|v| v["level"].as_f64())
                .collect::<Vec<_>>(),
            vec![0.5, 0.75]
        );
        assert_eq!(events.last(), Some(&json!("Voice")));
    }
}

#[tokio::test]
async fn the_overlay_follows_a_suspended_window_even_without_a_visibility_message() {
    let (c, front) = with_front(draft_only(DictationMode::Toggle, FakeCore::default()), true);
    let (start, received) = composer(8);
    run(&c, start, 0).await;
    set_front(&front, false);
    c.on_level(0.5);
    c.on_level(0.25);
    set_front(&front, true);
    c.on_level(0.75);
    assert_eq!(
        c.overlay().timeline(),
        ["show:listening", "level:0.5", "level:0.25", "hide"]
    );
    assert_eq!(
        *received.lock().unwrap(),
        [json!({"phase":"listening"}), json!({"level":0.75})]
    );
    run(&c, Cancel, 600).await;
}

#[test]
fn a_composer_without_a_core_gets_its_notice_before_the_failure() {
    let (HotkeyEvent::Composer(start), received) = composer(8) else {
        unreachable!()
    };
    start.unavailable(CORE_DOWN.zh);
    assert_eq!(
        *received.lock().unwrap(),
        [json!({"notice":CORE_DOWN.zh}), json!({"phase":"failed"})]
    );
}

#[tokio::test]
async fn silence_says_nothing_in_a_visible_box_and_is_said_by_the_emblem_out_of_sight() {
    for inside in [true, false] {
        let silent = json!({"text": "", "silent": true});
        let c = draft_only(
            DictationMode::Toggle,
            FakeCore::with("dictation.stop", silent),
        );
        let (start, received) = destination(4, Some((3, 42, false)));
        run(&c, start, 0).await;
        if !inside {
            run(
                &c,
                HotkeyEvent::Composer(ComposerEdge::Visible(4, false)),
                100,
            )
            .await;
        }
        run(&c, HotkeyEvent::Composer(ComposerEdge::Keep(4)), 900).await;
        assert_eq!(
            received.lock().unwrap().last().unwrap(),
            &json!({"phase":"failed"})
        );
        assert!(
            received
                .lock()
                .unwrap()
                .iter()
                .all(|event| event.get("notice").is_none())
        );
        let said = c.overlay().events().contains(&notice(notices::NO_SOUND.zh));
        assert_eq!(said, !inside);
    }
}
