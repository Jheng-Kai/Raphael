use super::*;
use crate::updates::ready_install;

#[tokio::test]
async fn a_gap_and_its_post_paste_notice_use_the_dictation_language() {
    for (language, text, expected) in [
        (
            "zh-TW",
            "前文（這段沒有聽清楚）後文",
            "《否。部分語音無法辨識，文字已標示缺漏。》",
        ),
        (
            "ja",
            "前文（この部分は聞き取れませんでした）後文",
            "《否。一部の音声を認識できませんでした。欠落箇所を表示しました。》",
        ),
        (
            "en",
            "Before (this part was not heard) after",
            "《Negative. Some speech could not be transcribed. Gaps are marked in the text.》",
        ),
    ] {
        let (core, gate) = FakeCore::with(
            "dictation.stop",
            json!({
                "text": text, "incomplete": true, "ui_language": language,
            }),
        )
        .gated("dictation.stop");
        let (paster, paste_entered, paste_release) = FakePaster::pasting("notepad.exe").gated();
        let c = controller(core, paster);
        c.language().set(language);
        run(&c, HotkeyEvent::DictationDown, 0).await;
        assert_eq!(
            c.core().call_params("dictation.start")["ui_language"],
            language
        );
        let task = c.on_hotkey(HotkeyEvent::DictationUp, 900).unwrap();
        settle().await;
        assert_eq!(c.core().count("dictation.stop"), 1);
        assert!(c.paster().delivered().is_empty());
        assert!(!c.overlay().events().contains(&notice(expected)));
        c.language().set(if language == "en" { "ja" } else { "en" });
        gate.notify_one();
        paste_entered.notified().await;
        assert!(!c.overlay().events().contains(&notice(expected)));
        paste_release.send(()).unwrap();
        task.await.unwrap();
        assert_eq!(c.paster().delivered(), vec![text]);
        ends_with_notice(&c, expected);
    }
}

async fn update_during_paste(cancel: bool) {
    let (paster, entered, release) = FakePaster::pasting("notepad.exe").gated();
    let c = controller(
        FakeCore::with("dictation.stop", stop_result("a note", None)),
        paster,
    );
    let mut install = ready_install(DeskHandle(Arc::new(c.clone())));
    run(&c, HotkeyEvent::DictationDown, 0).await;
    let task = c.on_hotkey(HotkeyEvent::DictationUp, 900).unwrap();
    entered.notified().await;
    assert_eq!(c.core().count("dictation.stop"), 1);
    if cancel {
        run(&c, HotkeyEvent::Cancel, 1000).await;
        assert_eq!(c.phase(), Phase::Idle);
    }
    let pressed = install(true);
    let polled = install(false);
    release.send(()).unwrap();
    task.await.unwrap();
    assert!(!pressed && !polled, "the paste was still running");
    assert!(
        install(false),
        "the next poll installs without another press"
    );
}

#[tokio::test]
async fn an_update_waits_for_the_native_paste_then_installs_on_the_next_poll() {
    update_during_paste(false).await;
}

#[tokio::test]
async fn cancelling_after_the_native_paste_starts_keeps_the_update_waiting() {
    update_during_paste(true).await;
}

#[derive(Default)]
struct ReadSignal(Mutex<Option<std::sync::mpsc::Receiver<()>>>);

impl AfterPaste for ReadSignal {
    fn dictation_started(&self) {}

    fn pasted(&self, _: &str, _: &Target) {
        unreachable!()
    }

    fn pasted_with_receipt(&self, _: &str, _: &Target, receipt: crate::paste::PasteReceipt) {
        *lock(&self.0) = receipt.read;
    }
}

struct RestoringPaster(Mutex<Option<std::sync::mpsc::Receiver<()>>>);

impl Paster for RestoringPaster {
    fn foreground(&self) -> Option<Target> {
        Some(FakePaster::target("notepad.exe"))
    }

    fn copy_selection(&self, _: Option<&Target>) -> Selection {
        unreachable!()
    }

    fn deliver(&self, _: &str, _: Option<&Target>) -> PasteOutcome {
        unreachable!()
    }

    fn deliver_with_receipt(&self, _: &str, _: Option<&Target>) -> PasteDelivery {
        let mut receipt = crate::paste::PasteReceipt::new();
        receipt.read = lock(&self.0).take();
        PasteDelivery {
            outcome: PasteOutcome::Pasted,
            receipt: Some(receipt),
        }
    }
}

#[tokio::test]
async fn an_update_waits_for_the_clipboard_to_be_restored_after_the_paste_shortcut() {
    let (restore, read) = std::sync::mpsc::channel();
    let signal = Arc::new(ReadSignal::default());
    let mode = ModeCell::default();
    mode.set(DictationMode::Hold);
    let c = DictationController::new(
        Arc::new(FakeCore::with(
            "dictation.stop",
            stop_result("a note", None),
        )),
        Arc::new(FakeOverlay::default()),
        Arc::new(RestoringPaster(Mutex::new(Some(read)))),
        Arc::new(FakeCancel::default()),
        mode,
    )
    .with_after_paste(signal.clone());
    let mut install = ready_install(DeskHandle(Arc::new(c.clone())));
    c.on_hotkey(HotkeyEvent::DictationDown, 0)
        .unwrap()
        .await
        .unwrap();
    c.on_hotkey(HotkeyEvent::DictationUp, 900)
        .unwrap()
        .await
        .unwrap();
    assert_eq!(c.phase(), Phase::Idle);
    assert!(
        !install(true),
        "the destination can still be reading the clipboard"
    );
    let read = lock(&signal.0).take().unwrap();
    assert_eq!(read.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty));
    drop(restore);
    assert_eq!(
        read.recv_timeout(Duration::from_secs(2)),
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
    );
    assert!(install(false));
}

#[tokio::test]
async fn an_update_waits_from_the_record_key_until_the_dictation_finishes() {
    let (core, reply) =
        FakeCore::with("dictation.stop", stop_result("a note", None)).gated("dictation.stop");
    let c = controller(core, FakePaster::pasting("notepad.exe"));
    let mut install = ready_install(DeskHandle(Arc::new(c.clone())));
    let starting = c.on_hotkey(HotkeyEvent::DictationDown, 0).unwrap();
    assert_eq!(c.core().count("dictation.start"), 0);
    assert!(!install(true), "the recording has not reached the core yet");
    starting.await.unwrap();
    assert!(!install(false));
    let stopping = c.on_hotkey(HotkeyEvent::DictationUp, 900).unwrap();
    settle().await;
    assert_eq!(c.core().count("dictation.stop"), 1);
    assert!(!install(false));
    reply.notify_one();
    stopping.await.unwrap();
    assert!(install(false));
}
