use super::*;

async fn refused(mode: DictationMode, notice: Notice) {
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = seen.clone();
    let c = controller_in(
        mode,
        FakeCore::default(),
        FakePaster::pasting("notepad.exe"),
    )
    .with_microphone_gate(Arc::new(move || Some(notice)))
    .with_phase_report(Arc::new(move |phase, agent, _member| {
        sink.lock().unwrap().push((phase, agent));
    }));
    run(&c, HotkeyEvent::DictationDown, 0).await;
    run(&c, HotkeyEvent::DictationUp, 900).await;
    assert_eq!(c.core().count("dictation.start"), 0);
    assert_eq!(c.core().count("dictation.stop"), 0);
    assert!(
        !c.overlay()
            .events()
            .iter()
            .any(|event| event == "show:listening")
    );
    ends_with_notice(&c, notice.zh);
    assert_eq!(c.phase(), Phase::Idle);
    assert_eq!(*seen.lock().unwrap(), [(DictationPhase::Failed, false)]);
}

#[tokio::test]
async fn a_microphone_the_app_may_not_use_is_said_at_once_and_nothing_is_recorded() {
    for mode in BOTH_MODES {
        refused(mode, MIC_DENIED).await;
    }
}

#[tokio::test]
async fn a_microphone_macos_has_not_decided_yet_is_asked_and_the_press_shows_no_listening() {
    for mode in BOTH_MODES {
        refused(mode, MIC_ASKED).await;
    }
}

#[tokio::test]
async fn the_first_press_after_the_microphone_was_allowed_records_in_both_modes_and_for_a_question()
{
    for mode in BOTH_MODES {
        for (down, up) in [
            (HotkeyEvent::DictationDown, HotkeyEvent::DictationUp),
            (HotkeyEvent::AgentDown, HotkeyEvent::AgentUp),
        ] {
            let allowed = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let gate = allowed.clone();
            let c = controller_in(
                mode,
                FakeCore::default(),
                FakePaster::pasting("notepad.exe"),
            )
            .with_microphone_gate(Arc::new(move || {
                (!gate.load(std::sync::atomic::Ordering::SeqCst)).then_some(MIC_ASKED)
            }));
            run(&c, down.clone(), 0).await;
            run(&c, up, 900).await;
            assert_eq!(c.core().count("dictation.start"), 0);
            allowed.store(true, std::sync::atomic::Ordering::SeqCst);
            run(&c, down.clone(), 5_000).await;
            assert_eq!(c.core().count("dictation.start"), 1, "{mode:?} {down:?}");
            assert_eq!(c.phase(), Phase::Recording);
        }
    }
}
