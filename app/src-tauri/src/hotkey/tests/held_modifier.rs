use super::*;

#[test]
fn the_hook_reports_only_the_spoken_question_in_either_release_order() {
    let fake = FakeBackend::default();
    let (mut w, mut rx) = worker(&fake, &Bindings::default());
    w.sync().unwrap();

    for released in [
        ["AltRight", "AltRight+Space"],
        ["AltRight+Space", "AltRight"],
    ] {
        fake.press("AltRight");
        fake.press("AltRight+Space");
        for binding in released {
            fake.release(binding);
        }
        w.pump();
        assert_eq!(
            drain(&mut rx),
            vec![HotkeyEvent::AgentDown, HotkeyEvent::AgentUp],
        );
    }
}

#[test]
fn the_window_reports_only_the_spoken_question_in_either_release_order() {
    use WindowHotkey::{AgentDown, AgentUp, DictationBlur, DictationPrefixDown, DictationPrefixUp};

    let fake = FakeBackend::default();
    let (mut w, mut rx) = worker(&fake, &Bindings::default());
    for released in [[AgentUp, DictationPrefixUp], [DictationPrefixUp, AgentUp]] {
        for kind in [DictationPrefixDown, AgentDown].into_iter().chain(released) {
            w.handle(Command::WindowHotkey(kind));
        }
        assert_eq!(
            drain(&mut rx),
            vec![HotkeyEvent::AgentDown, HotkeyEvent::AgentUp]
        );
    }
    w.handle(Command::WindowHotkey(DictationPrefixDown));
    assert!(drain(&mut rx).is_empty());
    w.handle(Command::WindowHotkey(DictationPrefixUp));
    assert_eq!(
        drain(&mut rx),
        vec![HotkeyEvent::DictationDown, HotkeyEvent::DictationUp]
    );

    w.handle(Command::WindowHotkey(DictationPrefixDown));
    w.handle(Command::WindowHotkey(DictationBlur));
    assert!(drain(&mut rx).is_empty());
}

fn tap() -> Vec<HotkeyEvent> {
    vec![HotkeyEvent::DictationDown, HotkeyEvent::DictationUp]
}

#[test]
fn a_modifier_held_for_another_key_is_no_tap_of_it_whatever_key_asks_raphael() {
    for agent in [&["AltRight+Space"][..], &["F9"]] {
        let fake = FakeBackend::default();
        let bindings = bindings_with_agent(&["AltRight"], &["AltRight+V"], agent);
        let (mut w, mut rx) = worker(&fake, &bindings);
        w.sync().unwrap();

        fake.press("AltRight");
        fake.interrupt("AltRight");
        fake.release("AltRight");
        w.pump();
        assert!(drain(&mut rx).is_empty(), "{agent:?}");
        for kind in [
            WindowHotkey::DictationPrefixDown,
            WindowHotkey::DictationPrefixUsed,
            WindowHotkey::DictationPrefixUp,
        ] {
            w.handle(Command::WindowHotkey(kind));
        }
        assert!(drain(&mut rx).is_empty(), "{agent:?}");

        fake.press("AltRight");
        fake.release("AltRight");
        w.pump();
        assert_eq!(drain(&mut rx), tap(), "{agent:?}");
    }
}

#[test]
fn a_dictation_that_lasts_while_its_key_is_held_goes_on_through_another_key() {
    let fake = FakeBackend::default();
    let (mut w, mut rx) = worker(&fake, &Bindings::default());
    w.mode.set(DictationMode::Hold);
    w.sync().unwrap();

    fake.press("AltRight");
    fake.interrupt("AltRight");
    w.handle(Command::WindowHotkey(WindowHotkey::DictationPrefixUsed));
    assert_eq!(drain(&mut rx), vec![HotkeyEvent::DictationDown]);
    fake.release("AltRight");
    w.pump();
    assert_eq!(drain(&mut rx), vec![HotkeyEvent::DictationUp]);
}

#[test]
fn a_paused_composer_press_returns_its_channel_and_leaves_the_global_keys_alone() {
    use crate::dictation::{ComposerEdge, VoiceBox};
    use tauri::ipc::{Channel, InvokeResponseBody};

    let fake = FakeBackend::default();
    let (mut w, mut rx) = worker(&fake, &Bindings::default());
    w.sync().unwrap();
    pause(&mut w, true);
    let (sent, seen) = std::sync::mpsc::channel();
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(json) = body {
            sent.send(json).unwrap();
        }
        Ok(())
    });
    let start = ComposerEdge::Start(VoiceBox::new(9, channel, None));
    w.handle(Command::ChatVoice(start));
    assert_eq!(seen.try_recv().unwrap(), r#"{"phase":"cancelled"}"#);
    assert!(drain(&mut rx).is_empty());
    pause(&mut w, false);
    let up = ComposerEdge::Up(9);
    w.handle(Command::ChatVoice(up.clone()));
    fake.press("AltRight+Space");
    fake.release("AltRight+Space");
    w.pump();
    assert_eq!(
        drain(&mut rx),
        [
            HotkeyEvent::Composer(up),
            HotkeyEvent::AgentDown,
            HotkeyEvent::AgentUp
        ]
    );
}
