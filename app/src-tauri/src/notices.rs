//! Raphael's notices: the short reports the overlay shows as subtitles when a dictation could not
//! go the usual way, the word list after learning from the user's corrections, the line that says it
//! wrote down what it was told to remember, its greeting when a question to it begins, and the
//! announcements beside the emblem while it thinks about it. Each one is wrapped in 《》 and starts
//! with its prefix: 告 (report) or 否 (refusal) in Chinese and Japanese, 了 for the learned words and
//! for a memory, and `Notice.`, `Negative.` or `Understood.` in English.
//!
//! They are written in its manner: calm, exact and brief. A report states what happened and what
//! was done about it, a refusal states why, and neither apologises, jokes or exclaims. No notice
//! calls the person by a title (主人, マスター, Master): the greeting stands by without one.
//!
//! A notice exists in every interface language, and the overlay is sent only the one for the
//! language the person chose ([`Notice::text`]): never a Chinese and a Japanese line side by side.

use std::sync::{Arc, Mutex};

use crate::rpc::lock;
#[path = "notice_words.rs"]
mod notice_words;

/// The interface language of the device settings that Raphael's notices and answers follow.
pub const DEFAULT_LANGUAGE: &str = "zh-TW";

/// The interface language (`ui_language` of the device settings), one of fifteen supported locales. The
/// device settings write it (at start, and when the person changes it) and the controller reads it
/// each time it has something to say. Clones share the value.
#[derive(Clone, Debug)]
pub struct LanguageCell(Arc<Mutex<String>>);

impl Default for LanguageCell {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(DEFAULT_LANGUAGE.to_owned())))
    }
}

impl LanguageCell {
    pub fn get(&self) -> String {
        lock(&self.0).clone()
    }

    pub fn set(&self, language: &str) {
        language.clone_into(&mut lock(&self.0));
    }
}

/// Source notice copy, extended by the fixed catalog for the additional interface locales.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Notice {
    pub zh: &'static str,
    pub en: &'static str,
    pub ja: &'static str,
}

impl Notice {
    /// Every supported locale has fixed copy; unknown locales use English.
    pub fn text(&self, language: &str) -> &'static str {
        match language {
            "zh-TW" => self.zh,
            "en" => self.en,
            "ja" => self.ja,
            _ => notice_words::text(self.en, language).unwrap_or(self.en),
        }
    }
}

/// The target window runs elevated, so the text was only copied.
pub const ELEVATED: Notice = Notice {
    zh: "《告。此視窗權限較高，無法貼上。文字已複製，請按 Ctrl+V。》",
    en: "《Notice. This window has higher privileges and refuses the paste. The text is copied. Press Ctrl+V.》",
    ja: "《告。権限の高いウィンドウには貼り付けできません。コピー済みです。Ctrl+V で貼り付けてください。》",
};

/// Focus moved to another window after the key was released, so the text was only copied.
pub const FOCUS_CHANGED: Notice = if cfg!(target_os = "macos") {
    FOCUS_CHANGED_MAC
} else {
    FOCUS_CHANGED_WINDOWS
};
const FOCUS_CHANGED_WINDOWS: Notice = Notice {
    zh: "《告。偵測到視窗切換。文字已複製，請按 Ctrl+V。》",
    en: "《Notice. The focus moved to another window. The text is copied. Press Ctrl+V.》",
    ja: "《告。ウィンドウの切り替えを検知しました。コピー済みです。Ctrl+V で貼り付けてください。》",
};
/// The same on macOS, where pasting is Command+V.
const FOCUS_CHANGED_MAC: Notice = Notice {
    zh: "《告。偵測到視窗切換。文字已複製，請按 ⌘V。》",
    en: "《Notice. The focus moved to another window. The text is copied. Press Command+V.》",
    ja: "《告。ウィンドウの切り替えを検知しました。コピー済みです。⌘V で貼り付けてください。》",
};

/// macOS has not given Raphael Accessibility (a rebuilt or updated app is another app to it), so the
/// text was only copied: a posted ⌘V would have been dropped unseen. macOS only.
pub const NO_PASTE_PERMISSION: Notice = Notice {
    zh: "《告。拉斐爾沒有「輔助使用」權限，無法貼上。文字已複製，請按 ⌘V。》",
    en: "《Notice. Raphael has no Accessibility permission and cannot paste. The text is copied. Press Command+V.》",
    ja: "《告。アクセシビリティの許可がないため貼り付けできません。コピー済みです。⌘V で貼り付けてください。》",
};

/// The same for the tidy key, which cannot read the selection without Accessibility. macOS only.
pub const NO_TIDY_PERMISSION: Notice = Notice {
    zh: "《否。拉斐爾沒有「輔助使用」權限，無法讀取選取的文字。》",
    en: "《Negative. Raphael has no Accessibility permission and cannot read the selected text.》",
    ja: "《否。アクセシビリティの許可がないため、選択したテキストを読み取れません。》",
};

/// The monthly limit is reached: the raw text is pasted without cleanup.
pub const BUDGET: Notice = Notice {
    zh: "《告。本月額度已用盡。聽寫暫不整理，直接貼上原文。》",
    en: "《Notice. This month's budget is exhausted. Dictation is pasted without cleanup.》",
    ja: "《告。今月の予算が上限に達しました。整形を省略して貼り付けます。》",
};

/// OpenRouter could not be reached: the raw text is pasted.
pub const OFFLINE: Notice = Notice {
    zh: "《告。無法連線至 OpenRouter。改為貼上未整理的原文。》",
    en: "《Notice. OpenRouter is unreachable. The text is pasted without cleanup.》",
    ja: "《告。OpenRouter に接続できません。整形前のテキストを貼り付けます。》",
};

/// Cleanup failed for any other reason: the words are not lost, and the owner is told every time.
pub const NOT_CLEANED: Notice = Notice {
    zh: "《告。這次沒有整理成功，已貼上原文。》",
    en: "《Notice. Cleanup did not finish this time. The text is pasted as you said it.》",
    ja: "《告。今回は整形できませんでした。話した内容をそのまま貼り付けます。》",
};

/// No OpenRouter key is stored: the raw text is pasted.
pub const NO_KEY: Notice = Notice {
    zh: "《告。未設定 OpenRouter 金鑰。改為貼上未整理的原文。》",
    en: "《Notice. No OpenRouter key is set. The text is pasted without cleanup.》",
    ja: "《告。OpenRouter のキーが未設定です。整形前のテキストを貼り付けます。》",
};

/// The tidy key was pressed and the copy brought nothing new: no text is selected. Nothing was
/// pasted and the clipboard is as it was.
pub const NOTHING_SELECTED: Notice = Notice {
    zh: "《告。未選取任何文字。》",
    en: "《Notice. No text is selected.》",
    ja: "《告。選択されたテキストがありません。》",
};

/// The tidy key could not tidy the selected text (no model, no connection, a reply that is no
/// tidying, or a window that cannot be copied from or pasted into). The selection stays as it
/// was: the text is never replaced by anything that was not tidied.
pub const TIDY_FAILED: Notice = Notice {
    zh: "《否。這次沒有整理成功，原文未更動。》",
    en: "《Negative. Tidying did not finish this time. The text is unchanged.》",
    ja: "《否。今回は整えられませんでした。テキストはそのままです。》",
};

pub const TIDY_MODEL: Notice = Notice {
    zh: "《否。請到「模型」選擇文字整理模型。》",
    en: "《Negative. Choose a text tidying model in Models.》",
    ja: "《否。「モデル」で文章整理モデルを選んでください。》",
};

pub const TIDY_CONNECTION: Notice = Notice {
    zh: "《否。請到「模型」重新連線文字整理使用的模型。》",
    en: "《Negative. Reconnect the model selected for text tidying in Models.》",
    ja: "《否。「モデル」で文章整理に選んだモデルに再接続してください。》",
};

pub const TIDY_TIMEOUT: Notice = Notice {
    zh: "《否。文字整理逾時，請再試一次。》",
    en: "《Negative. Text tidying timed out. Try again.》",
    ja: "《否。文章整理がタイムアウトしました。もう一度お試しください。》",
};

pub const TIDY_LIMIT: Notice = Notice {
    zh: "《否。文字整理模型的用量已用完，原文未更動。請等用量重設，或到「模型」換一個模型。》",
    en: "《Negative. The text tidying model's usage is used up. The text is unchanged. Wait for it to reset or choose another model in Models.》",
    ja: "《否。文章整理モデルの利用枠を使い切りました。テキストはそのままです。リセットを待つか、「モデル」で別のモデルを選んでください。》",
};

pub const TIDY_COPIED: Notice = Notice {
    zh: "《告。已複製整理好的文字，請貼到需要的位置。》",
    en: "《Notice. Tidied text copied. Paste it where you want it.》",
    ja: "《告。整理した文章をコピーしました。必要な場所に貼り付けてください。》",
};

/// The core found no microphone to record from.
pub const NO_MIC: Notice = Notice {
    zh: "《否。未偵測到麥克風。請接上裝置，再到「設定 › 聽寫與快捷鍵 › 麥克風」選擇。》",
    en: "《Negative. No microphone is available. Connect one and select it in Settings > Dictation & shortcuts > Microphone.》",
    ja: "《否。マイクを検出できません。接続し、「設定 › 音声入力とショートカット › マイク」で選んでください。》",
};

/// The microphone is there but delivered no sound (muted, or a wireless headset asleep), and
/// nothing came of the recording (`silent` in the result of `dictation.stop`).
pub const NO_SOUND: Notice = if cfg!(target_os = "macos") {
    NO_SOUND_MAC
} else {
    NO_SOUND_WINDOWS
};
const NO_SOUND_WINDOWS: Notice = Notice {
    zh: "《否。未收到聲音。請取消麥克風靜音，並在 Windows 的麥克風隱私設定允許桌面應用程式。》",
    en: "《Negative. No sound was received. Unmute the microphone and allow desktop apps in Windows microphone privacy settings.》",
    ja: "《否。音声を受信できません。ミュートを解除し、Windows のマイク設定でデスクトップアプリを許可してください。》",
};
/// The same on macOS, whose privacy switch is per app.
const NO_SOUND_MAC: Notice = Notice {
    zh: "《否。未收到聲音。請取消麥克風靜音，並在「系統設定 › 隱私權與安全性 › 麥克風」允許拉斐爾。》",
    en: "《Negative. No sound was received. Unmute the microphone and allow Raphael in System Settings > Privacy & Security > Microphone.》",
    ja: "《否。音声を受信できません。ミュートを解除し、「システム設定 › プライバシーとセキュリティ › マイク」でラファエルを許可してください。》",
};

/// Said beside the listening emblem while a recording goes on, when its microphone has given no sound for its first
/// second (`dictation.sound`, `heard` false: muted, or a headset asleep). It goes once sound arrives.
pub const MIC_QUIET: Notice = Notice {
    zh: "《告。未收到聲音。麥克風可能已靜音。》",
    en: "《Notice. No sound yet. The microphone may be muted.》",
    ja: "《告。音声が届いていません。マイクがミュートかもしれません。》",
};

/// macOS has refused this app the microphone (or a profile restricts it): nothing was recorded.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const MIC_DENIED: Notice = Notice {
    zh: "《否。麥克風未獲允許。請到「系統設定 › 隱私權與安全性 › 麥克風」允許拉斐爾。》",
    en: "《Negative. The microphone is not allowed. Allow Raphael in System Settings > Privacy & Security > Microphone.》",
    ja: "《否。マイクが許可されていません。「システム設定 › プライバシーとセキュリティ › マイク」でラファエルを許可してください。》",
};

/// macOS is asking for the microphone for the first time: nothing is recorded meanwhile, and the
/// next press records once it is allowed.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const MIC_ASKED: Notice = Notice {
    zh: "《否。尚未取得麥克風權限。請在 macOS 的詢問中允許拉斐爾，再按一次快捷鍵。》",
    en: "《Negative. The microphone is not allowed yet. Allow Raphael when macOS asks, then press the key again.》",
    ja: "《否。マイクの許可がまだありません。macOS の確認でラファエルを許可し、もう一度キーを押してください。》",
};

/// The cloud speech model's credentials are missing.
pub const CLOUD_STT_MISSING: Notice = Notice {
    zh: "《否。雲端語音辨識尚未連接。請到「設定 › 模型」設定 OpenRouter 金鑰，或到「設定 › 聽寫與快捷鍵」下載本機模型。》",
    en: "《Negative. Cloud recognition is not connected. Set the OpenRouter key in Settings > Models, or download a local model in Settings > Dictation & shortcuts.》",
    ja: "《否。クラウド認識は未接続です。「設定 › モデル」で OpenRouter キーを設定するか、「設定 › 音声入力とショートカット」でモデルをダウンロードしてください。》",
};

/// The selected local speech model has not been downloaded.
pub const LOCAL_MODEL_MISSING: Notice = Notice {
    zh: "《否。尚未下載本機語音模型。請到「設定 › 聽寫與快捷鍵」下載後再錄音。》",
    en: "《Negative. The local speech model is not downloaded. Download it in Settings > Dictation & shortcuts before recording.》",
    ja: "《否。ローカル音声モデルがありません。「設定 › 音声入力とショートカット」でダウンロードしてから録音してください。》",
};

/// The core cannot dictate yet: the speech model is not ready (`NOT_CONFIGURED`).
pub const NOT_READY: Notice = Notice {
    zh: "《否。語音辨識尚未就緒。請到「設定 › 聽寫與快捷鍵」下載本機模型；使用雲端辨識時，請在「設定 › 模型」確認連線。》",
    en: "《Negative. Speech recognition is not ready. Download a local model in Settings > Dictation & shortcuts; for cloud recognition check the connection in Settings > Models.》",
    ja: "《否。音声認識の準備ができていません。「設定 › 音声入力とショートカット」でモデルをダウンロードし、クラウド認識の場合は「設定 › モデル」で接続を確認してください。》",
};

/// The cloud could not transcribe the speech and no local model is left to take over
/// (`NO_LOCAL_MODEL`).
pub const NO_LOCAL_MODEL: Notice = Notice {
    zh: "《否。雲端辨識失敗，且沒有本機模型。請到「設定 › 聽寫與快捷鍵」下載後再試。》",
    en: "《Negative. Cloud transcription failed and there is no local model. Download one in Settings > Dictation & shortcuts, then try again.》",
    ja: "《否。クラウド認識に失敗し、ローカルモデルもありません。「設定 › 音声入力とショートカット」でダウンロードして再試行してください。》",
};

/// Some segments still failed after the final retry; the pasted text marks each gap.
pub const INCOMPLETE: Notice = Notice {
    zh: "《否。部分語音無法辨識，文字已標示缺漏。》",
    en: "《Negative. Some speech could not be transcribed. Gaps are marked in the text.》",
    ja: "《否。一部の音声を認識できませんでした。欠落箇所を表示しました。》",
};

/// The core is not running, so nothing can be dictated.
pub const CORE_DOWN: Notice = Notice {
    zh: "《否。核心未在運作。請重新啟動拉斐爾。》",
    en: "《Negative. The core is not running. Restart Raphael.》",
    ja: "《否。コアが動作していません。ラファエルを再起動してください。》",
};

/// The supervisor recovered the core; the interrupted work must be requested again.
pub const CORE_RECOVERED: Notice = Notice {
    zh: "《告。服務剛才意外中斷，已重新啟動。請重新提出剛才的請求。》",
    en: "《Notice. The service stopped unexpectedly and has restarted. Please repeat your last request.》",
    ja: "《告。サービスが予期せず停止しましたが、再起動しました。直前のリクエストをもう一度送ってください。》",
};

/// The agent could not answer a question (it did not reply in time, or its reply cannot be shown).
/// The core's own refusals (no key, over budget, offline) arrive as answers and are shown as such.
pub const ASK_FAILED: Notice = Notice {
    zh: "《否。目前無法回答。》",
    en: "《Negative. No answer can be given at this time.》",
    ja: "《否。現在は回答できません。》",
};

/// Raphael wrote down what it was told to remember, in the same turn as its answer, which said
/// something else (`"notice": "remembered"` in the reply of `agent.ask`). It follows the answer.
pub const REMEMBERED: Notice = Notice {
    zh: "《了。已記下。》",
    en: "《Understood. Noted.》",
    ja: "《了。記憶しました。》",
};

/// A question to Raphael has begun: its greeting beside the emblem while it listens. A dictation
/// shows the emblem alone, so the two are never mistaken for each other. It stands by for an
/// order, as a report rather than a question (問 is for what takes a yes or a no), with no title
/// for the person (R-RAPHAEL-07).
pub const GREETING: Notice = Notice {
    zh: "《告。請下達指示。》",
    en: "《Notice. Standing by.》",
    ja: "《告。ご指示をどうぞ。》",
};

/// Words learned from the user's corrections after a paste, in one notice, in `language`:
/// 《了。「手機」、「Wordnote」已加入詞典。》, `《Understood. “Wordnote” added to the dictionary.》`
/// or 《了。「手機」を辞書に追加しました。》.
pub fn learned(words: &[String], language: &str) -> String {
    let quoted = |open: &str, close: &str, separator: &str| {
        words
            .iter()
            .map(|word| format!("{open}{word}{close}"))
            .collect::<Vec<_>>()
            .join(separator)
    };
    if let Some(template) = notice_words::learned(language) {
        let (open, close) = match language {
            "de" => ("„", "“"),
            "fr" => ("« ", " »"),
            "es" | "it" | "ru" => ("«", "»"),
            "ko" => ("‘", "’"),
            _ => ("“", "”"),
        };
        return template.replace("{words}", &quoted(open, close, ", "));
    }
    match language {
        "en" => format!(
            "《Understood. {} added to the dictionary.》",
            quoted("\u{201c}", "\u{201d}", ", ")
        ),
        "ja" => format!("《了。{}を辞書に追加しました。》", quoted("「", "」", "、")),
        "zh-TW" => format!("《了。{}已加入詞典。》", quoted("「", "」", "、")),
        _ => learned(words, "en"),
    }
}

/// The notice for the `fallback_reason` of a `dictation.stop` result, if it gets one. Nothing was
/// said (`"empty"`) needs none, and incomplete speech has a notice of its own.
pub fn notice_for_fallback(reason: Option<&str>) -> Option<Notice> {
    match reason? {
        "budget" => Some(BUDGET),
        "no_key" => Some(NO_KEY),
        "error:network" | "error:timeout" | "error:server" => Some(OFFLINE),
        "empty" | "incomplete_stt" => None,
        _ => Some(NOT_CLEANED),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every notice, with the Windows and the macOS wording of those that differ.
    const ALL: [Notice; 29] = [
        NOTHING_SELECTED,
        MIC_DENIED,
        MIC_ASKED,
        NO_PASTE_PERMISSION,
        NO_TIDY_PERMISSION,
        TIDY_FAILED,
        TIDY_COPIED,
        TIDY_MODEL,
        TIDY_CONNECTION,
        TIDY_TIMEOUT,
        TIDY_LIMIT,
        NOT_CLEANED,
        CORE_RECOVERED,
        ELEVATED,
        FOCUS_CHANGED_WINDOWS,
        FOCUS_CHANGED_MAC,
        BUDGET,
        OFFLINE,
        NO_KEY,
        NO_MIC,
        NO_SOUND_WINDOWS,
        NO_SOUND_MAC,
        MIC_QUIET,
        NOT_READY,
        NO_LOCAL_MODEL,
        INCOMPLETE,
        CORE_DOWN,
        ASK_FAILED,
        GREETING,
    ];

    #[test]
    fn fallback_reasons_map_to_notices() {
        assert_eq!(notice_for_fallback(Some("budget")).unwrap().zh, BUDGET.zh);
        assert_eq!(notice_for_fallback(Some("suspicious")), Some(NOT_CLEANED));
        assert_eq!(notice_for_fallback(Some("timeout")), Some(NOT_CLEANED));
        assert!(notice_for_fallback(Some("empty")).is_none());
        assert!(notice_for_fallback(None).is_none());
    }

    #[test]
    fn every_fallback_reason_has_its_notice() {
        assert_eq!(notice_for_fallback(Some("no_key")), Some(NO_KEY));
        for reason in ["error:network", "error:timeout", "error:server"] {
            assert_eq!(notice_for_fallback(Some(reason)), Some(OFFLINE), "{reason}");
        }
        for reason in ["timeout", "error:other", ""] {
            assert_eq!(
                notice_for_fallback(Some(reason)),
                Some(NOT_CLEANED),
                "{reason}"
            );
        }
    }

    #[test]
    fn the_learned_notice_names_every_word_once_in_each_language() {
        let one = ["手機".to_owned()];
        assert_eq!(learned(&one, "zh-TW"), "《了。「手機」已加入詞典。》");
        assert_eq!(
            learned(&one, "ja"),
            "《了。「手機」を辞書に追加しました。》"
        );
        assert_eq!(
            learned(&one, "en"),
            "《Understood. \u{201c}手機\u{201d} added to the dictionary.》"
        );
        let two = ["手機".to_owned(), "Wordnote".to_owned()];
        assert_eq!(
            learned(&two, "zh-TW"),
            "《了。「手機」、「Wordnote」已加入詞典。》"
        );
        assert_eq!(
            learned(&two, "ja"),
            "《了。「手機」、「Wordnote」を辞書に追加しました。》"
        );
        assert_eq!(
            learned(&two, "en"),
            "《Understood. \u{201c}手機\u{201d}, \u{201c}Wordnote\u{201d} added to the dictionary.》"
        );
    }

    #[test]
    fn the_learned_notice_in_an_unknown_language_is_english() {
        let words = ["手機".to_owned()];
        for language in ["", "unknown", "EN"] {
            assert_eq!(learned(&words, language), learned(&words, "en"));
        }
    }

    #[test]
    fn a_notice_is_sent_in_one_language_only() {
        for notice in ALL {
            assert_eq!(notice.text("zh-TW"), notice.zh);
            assert_eq!(notice.text("en"), notice.en);
            assert_eq!(notice.text("ja"), notice.ja);
            // A language nobody chose uses English, never a pair.
            for other in ["", "unknown", "EN", "zh"] {
                assert_eq!(notice.text(other), notice.en, "{other:?}");
            }
        }
    }

    #[test]
    fn every_new_locale_has_translated_native_notices_and_learned_words() {
        for language in [
            "zh-CN", "ko", "es", "fr", "de", "pt-BR", "it", "ru", "vi", "th", "id", "tr",
        ] {
            for notice in ALL
                .iter()
                .chain([&CLOUD_STT_MISSING, &LOCAL_MODEL_MISSING, &REMEMBERED])
            {
                let text = notice.text(language);
                assert_ne!(text, notice.en, "{language}: {}", notice.en);
                assert!(
                    text.starts_with('《') && text.ends_with('》'),
                    "{language}: {text}"
                );
                assert!(!text.contains(['!', '！', '?', '？']), "{language}: {text}");
            }
            let words = ["Test".to_owned(), "Example".to_owned()];
            let text = learned(&words, language);
            assert!(
                text.contains("Test") && text.contains("Example"),
                "{language}: {text}"
            );
            assert_ne!(text, learned(&words, "en"), "{language}");
        }
    }

    fn has_kana(text: &str) -> bool {
        text.chars().any(|c| ('\u{3040}'..='\u{30ff}').contains(&c))
    }

    /// The room beside the largest emblem that one line of the caption may take at 14 px, in px.
    /// The window is 540 px wide and leaves about 300 beside an emblem of 194; this keeps a margin
    /// for the estimate below. overlay-style.test.ts checks that overlay.css leaves at least this.
    const CAPTION_ROOM_PX: usize = 280;

    /// About how wide `line` is at 14 px: a Chinese or Japanese character (the brackets and the
    /// ellipsis among them) fills a square, the rest is about half as wide.
    fn width_at_14px(line: &str) -> usize {
        line.chars()
            .map(|c| if c.is_ascii() { 8 } else { 14 })
            .sum()
    }

    /// Titles no notice calls the person by: the greeting stands by without one (R-RAPHAEL-07).
    const TITLES: [&str; 5] = ["主人", "主子", "ご主人", "マスター", "Master"];

    #[test]
    fn notices_are_raphael_lines() {
        for notice in ALL {
            for line in [notice.zh, notice.ja] {
                assert!(
                    line.starts_with("《告。") || line.starts_with("《否。"),
                    "{line}"
                );
                assert!(line.ends_with('》'), "{line}");
            }
            assert!(
                notice.en.starts_with("《Notice. ") || notice.en.starts_with("《Negative. "),
                "{}",
                notice.en
            );
            assert!(notice.en.ends_with('》'), "{}", notice.en);
            // The same kind of report in every language: 告 is Notice, 否 is Negative.
            let report = notice.zh.starts_with("《告。");
            assert_eq!(notice.ja.starts_with("《告。"), report, "{}", notice.ja);
            assert_eq!(notice.en.starts_with("《Notice. "), report, "{}", notice.en);
        }
    }

    #[test]
    fn each_language_stays_in_its_own_script() {
        for notice in ALL {
            assert!(!has_kana(notice.zh), "{}", notice.zh);
            assert!(has_kana(notice.ja), "{}", notice.ja);
            // English has the 《》 of the style and nothing else outside ASCII.
            assert!(
                notice
                    .en
                    .chars()
                    .all(|c| c.is_ascii() || c == '《' || c == '》'),
                "{}",
                notice.en
            );
        }
    }

    #[test]
    fn raphael_never_exclaims_and_never_asks_in_a_notice() {
        // A report or a refusal states; only 問 asks, and none of these is one.
        for notice in ALL {
            for line in [notice.zh, notice.en, notice.ja] {
                assert!(!line.contains(['!', '！', '?', '？']), "{line}");
            }
        }
    }

    #[test]
    fn no_notice_calls_the_person_by_a_title_in_any_language() {
        for notice in ALL {
            let mut lines = vec![notice.zh, notice.en, notice.ja];
            lines.extend(
                [
                    "zh-CN", "ko", "es", "fr", "de", "pt-BR", "it", "ru", "vi", "th", "id", "tr",
                ]
                .iter()
                .filter_map(|language| notice_words::text(notice.en, language)),
            );
            for line in lines {
                assert!(!TITLES.iter().any(|title| line.contains(title)), "{line}");
            }
        }
        assert_eq!(GREETING.zh, "《告。請下達指示。》");
    }

    #[test]
    fn the_greeting_is_one_line_beside_the_largest_emblem() {
        for line in [GREETING.zh, GREETING.en, GREETING.ja] {
            let width = width_at_14px(line);
            assert!(width <= CAPTION_ROOM_PX, "{line}: about {width} px");
        }
    }

    #[test]
    fn the_memory_notice_is_an_acknowledgement_in_each_language_on_one_line() {
        assert_eq!(REMEMBERED.text("zh-TW"), "《了。已記下。》");
        assert_eq!(REMEMBERED.text("en"), "《Understood. Noted.》");
        assert_eq!(REMEMBERED.text("ja"), "《了。記憶しました。》");
        assert_eq!(REMEMBERED.text("fr"), "《Compris. Noté.》");
        assert_eq!(REMEMBERED.text("unknown"), REMEMBERED.en);
        assert!(!has_kana(REMEMBERED.zh) && has_kana(REMEMBERED.ja));
        for line in [REMEMBERED.zh, REMEMBERED.en, REMEMBERED.ja] {
            assert!(
                line.ends_with('》') && !line.contains(['!', '！', '?', '？']),
                "{line}"
            );
            assert!(width_at_14px(line) <= CAPTION_ROOM_PX, "{line}");
            assert!(!TITLES.iter().any(|word| line.contains(word)), "{line}");
        }
    }

    #[test]
    fn the_language_cell_starts_in_chinese_like_the_settings() {
        assert_eq!(LanguageCell::default().get(), "zh-TW");
        assert_eq!(
            LanguageCell::default().get(),
            crate::device_settings::DeviceSettings::default().ui_language
        );
    }

    #[test]
    fn the_language_cell_is_shared_between_clones() {
        let cell = LanguageCell::default();
        let other = cell.clone();
        other.set("ja");
        assert_eq!(cell.get(), "ja");
        cell.set("en");
        assert_eq!(other.get(), "en");
    }
}
