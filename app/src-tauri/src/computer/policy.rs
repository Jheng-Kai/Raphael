use super::Failure;
use super::keys::{Chord, Key};

const REFUSED: &[&str] = &[
    "cmd.exe",
    "powershell.exe",
    "powershell_ise.exe",
    "pwsh.exe",
    "windowsterminal.exe",
    "wt.exe",
    "openconsole.exe",
    "conhost.exe",
    "wsl.exe",
    "wslhost.exe",
    "bash.exe",
    "mintty.exe",
    "alacritty.exe",
    "wezterm-gui.exe",
    "regedit.exe",
    "taskmgr.exe",
    "mmc.exe",
    "msiexec.exe",
    "useraccountcontrolsettings.exe",
    "systemsettingsadminflows.exe",
    "consent.exe",
    "credentialuibroker.exe",
    "logonui.exe",
    "lockapp.exe",
    "securityhealthsystray.exe",
    "sechealthui.exe",
    "keepass.exe",
    "keepassxc.exe",
    "1password.exe",
    "bitwarden.exe",
    "dashlane.exe",
    "lastpass.exe",
    "enpass.exe",
    "nordpass.exe",
    "roboform.exe",
    "proton pass.exe",
    "com.apple.terminal",
    "com.googlecode.iterm2",
    "com.github.wez.wezterm",
    "org.alacritty",
    "net.kovidgoyal.kitty",
    "dev.warp.warp-stable",
    "com.mitchellh.ghostty",
    "co.zeit.hyper",
    "com.apple.systempreferences",
    "com.apple.activitymonitor",
    "com.apple.diskutility",
    "com.apple.installer",
    "com.apple.scripteditor2",
    "com.apple.automator",
    "com.apple.keychainaccess",
    "com.apple.securityagent",
    "com.apple.loginwindow",
    "com.apple.coreservices.uiagent",
    "com.apple.passwords",
    "com.1password.1password",
    "com.agilebits.onepassword7",
    "com.bitwarden.desktop",
    "org.keepassxc.keepassxc",
    "com.dashlane.dashlane",
    "com.lastpass.lastpassmacdesktop",
    "in.sinew.enpass-desktop",
    "com.nordsec.nordpass",
    "com.siber.roboform",
    "me.proton.pass.electron",
];

const SHELL_CLASSES: &[&str] = &[
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Progman",
    "WorkerW",
    "NotifyIconOverflowWindow",
    "Windows.UI.Core.CoreWindow",
    "XamlExplorerHostIslandWindow",
    "TopLevelWindowForOverflowXamlIsland",
    "MultitaskingViewFrame",
    "ForegroundStaging",
    "Shell_InputSwitchTopLevelWindow",
];

const HANDOFF_EN: &[&str] = &[
    "sign in",
    "signin",
    "log in",
    "login",
    "log on",
    "logon",
    "card number",
    "credit card",
    "debit card",
    "cvv",
    "cvc",
    "security code",
    "expiry",
    "expiration",
    "pay",
    "pay now",
    "payment",
    "checkout",
    "check out",
    "one-time code",
    "verification code",
    "otp",
    "2fa",
    "passcode",
    "password",
    "passwd",
];
const HANDOFF_CJK: &[&str] = &[
    "登入",
    "登錄",
    "登录",
    "ログイン",
    "サインイン",
    "卡號",
    "信用卡",
    "金融卡",
    "安全碼",
    "有效期限",
    "カード番号",
    "セキュリティコード",
    "有効期限",
    "付款",
    "支付",
    "結帳",
    "结账",
    "支払",
    "決済",
    "お支払い",
    "驗證碼",
    "验证码",
    "認証コード",
    "確認コード",
    "密碼",
    "パスワード",
];

const CONFIRM_EN: &[&str] = &[
    "send",
    "send now",
    "submit",
    "post",
    "publish",
    "share",
    "tweet",
    "reply all",
    "forward",
    "delete",
    "remove",
    "erase",
    "discard",
    "uninstall",
    "empty recycle bin",
    "permanently",
    "buy",
    "buy now",
    "purchase",
    "order",
    "place order",
    "subscribe",
    "confirm",
    "sign",
    "transfer",
    "accept",
    "approve",
    "invite",
    "upload",
];
const CONFIRM_CJK: &[&str] = &[
    "傳送",
    "發送",
    "送出",
    "寄出",
    "提交",
    "發布",
    "發佈",
    "发布",
    "公開",
    "分享",
    "轉寄",
    "回覆全部",
    "刪除",
    "删除",
    "移除",
    "永久",
    "解除安裝",
    "清空資源回收筒",
    "購買",
    "购买",
    "下單",
    "訂購",
    "訂閱",
    "確認",
    "簽署",
    "轉帳",
    "上傳",
    "接受",
    "核准",
    "邀請",
    "送信",
    "投稿",
    "公開する",
    "削除",
    "アンインストール",
    "購入",
    "注文",
    "購読",
    "確定",
    "送金",
    "アップロード",
    "承認",
    "招待",
    "共有",
    "転送",
    "全員に返信",
];
const MESSAGE_EN: &[&str] = &[
    "message", "chat", "reply", "comment", "post", "tweet", "compose", "write a",
];
const MESSAGE_CJK: &[&str] = &[
    "訊息",
    "消息",
    "聊天",
    "回覆",
    "留言",
    "貼文",
    "メッセージ",
    "チャット",
    "返信",
    "コメント",
];
const CLOSE_EN: &[&str] = &["close", "exit", "quit"];
const CLOSE_CJK: &[&str] = &["關閉", "关闭", "閉じる"];

fn normal(text: &str) -> String {
    let folded: String = text
        .chars()
        .map(|c| match c {
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
            '\u{3000}' => ' ',
            _ => c,
        })
        .flat_map(char::to_lowercase)
        .collect();
    folded
        .split(|c: char| c.is_whitespace() || c == '_' || c == '-')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn word_at(text: &str, word: &str) -> Option<usize> {
    let alnum = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
    text.match_indices(word).map(|(at, _)| at).find(|&at| {
        !alnum(text[..at].chars().next_back()) && !alnum(text[at + word.len()..].chars().next())
    })
}

fn has_word(text: &str, word: &str) -> bool {
    word_at(text, word).is_some()
}

fn without_word(text: &str, word: &str) -> String {
    let mut kept = text.to_owned();
    while let Some(at) = word_at(&kept, word) {
        kept.replace_range(at..at + word.len(), " ");
    }
    kept
}

pub fn is_handoff_name(name: &str) -> bool {
    names(name, HANDOFF_EN, HANDOFF_CJK)
}

pub fn is_confirm_name(name: &str) -> bool {
    names(
        &without_word(&normal(name), "sign in"),
        CONFIRM_EN,
        CONFIRM_CJK,
    )
}

pub fn is_message_name(name: &str) -> bool {
    names(name, MESSAGE_EN, MESSAGE_CJK)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Closer<'a> {
    pub name: &'a str,
    pub automation_id: &'a str,
    pub in_title_bar: bool,
}

pub fn closes(element: Closer<'_>) -> bool {
    names(element.name, CLOSE_EN, CLOSE_CJK)
        || element.automation_id.eq_ignore_ascii_case("close")
        || element.in_title_bar
}

fn names(name: &str, english: &[&str], cjk: &[&str]) -> bool {
    let text = normal(name);
    english.iter().any(|word| has_word(&text, &normal(word)))
        || cjk.iter().any(|word| text.contains(word))
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Reach {
    pub password: bool,
    pub handoff: bool,
    pub on_target: bool,
    pub edits_text: bool,
    pub sends: bool,
    pub message_box: bool,
    pub closes: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Press {
    Keys(Chord),
    Text { line_breaks: bool },
}

pub fn may_reach(reach: Reach, press: Press, confirmed: bool) -> Result<(), Failure> {
    if reach.password {
        return Err(Failure::Password);
    }
    if !reach.on_target {
        return Err(Failure::Focus);
    }
    let moving_away = matches!(press, Press::Keys(chord) if chord.moves_away());
    if reach.handoff && !moving_away {
        return Err(Failure::Handoff);
    }
    if reach.closes && matches!(press, Press::Keys(chord) if chord.presses()) {
        return Err(Failure::Closes);
    }
    if confirmed {
        return Ok(());
    }
    let asks = match press {
        Press::Keys(chord) => {
            chord.always_asks()
                || (chord.presses() && reach.sends)
                || (chord.key == Key::Enter && reach.message_box)
                || (chord.deletes_items() && !reach.edits_text)
        }
        Press::Text { line_breaks } => line_breaks,
    };
    if asks {
        Err(Failure::Unconfirmed)
    } else {
        Ok(())
    }
}

pub fn may_click(element: Closer<'_>, confirmed: bool) -> Result<(), Failure> {
    if closes(element) {
        return Err(Failure::Closes);
    }
    if !confirmed && is_confirm_name(element.name) {
        return Err(Failure::Unconfirmed);
    }
    Ok(())
}

#[cfg_attr(not(windows), allow(dead_code))]
pub fn exe_of(path: &str) -> String {
    path.rsplit(['\\', '/'])
        .next()
        .unwrap_or_default()
        .trim()
        .to_lowercase()
}

pub fn is_refused(exe: &str) -> bool {
    REFUSED.contains(&exe)
}

pub fn is_shell_class(class: &str) -> bool {
    SHELL_CLASSES.contains(&class)
}

pub fn fallback_name(exe: &str) -> String {
    exe.strip_suffix(".exe").unwrap_or(exe).to_owned()
}

pub fn clean(text: &str, limit: usize) -> String {
    let one_line: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let mut words = one_line.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.chars().count() > limit {
        words = words
            .chars()
            .take(limit.saturating_sub(1))
            .collect::<String>()
            + "…";
    }
    words
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_app_is_known_by_its_executables_file_name_in_lower_case() {
        assert_eq!(
            exe_of(r"C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE"),
            "excel.exe"
        );
        assert_eq!(exe_of("calc.exe"), "calc.exe");
        assert_eq!(exe_of(""), "");
        assert_eq!(fallback_name("calculatorapp.exe"), "calculatorapp");
    }

    #[test]
    fn terminals_password_managers_and_the_systems_windows_are_refused() {
        for exe in [
            "cmd.exe",
            "powershell.exe",
            "windowsterminal.exe",
            "regedit.exe",
            "1password.exe",
            "keepassxc.exe",
            "consent.exe",
            "credentialuibroker.exe",
        ] {
            assert!(is_refused(exe), "{exe}");
        }
        for exe in [
            "excel.exe",
            "calculatorapp.exe",
            "explorer.exe",
            "chrome.exe",
            "notepad.exe",
        ] {
            assert!(!is_refused(exe), "{exe}");
        }
    }

    #[test]
    fn macos_terminals_password_managers_and_system_settings_are_refused_by_bundle_id() {
        for id in [
            "com.apple.terminal",
            "com.googlecode.iterm2",
            "com.apple.systempreferences",
            "com.apple.activitymonitor",
            "com.apple.keychainaccess",
            "com.apple.passwords",
            "com.1password.1password",
            "com.agilebits.onepassword7",
            "com.bitwarden.desktop",
            "com.apple.securityagent",
        ] {
            assert!(is_refused(id), "{id}");
        }
        for id in [
            "com.apple.textedit",
            "com.apple.finder",
            "com.google.chrome",
            "com.apple.safari",
            "com.microsoft.excel",
        ] {
            assert!(!is_refused(id), "{id}");
        }
        for exe in REFUSED {
            assert_eq!(*exe, exe.to_lowercase(), "{exe}");
        }
    }

    #[test]
    fn the_shells_windows_are_not_apps() {
        assert!(is_shell_class("Shell_TrayWnd") && is_shell_class("Progman"));
        assert!(!is_shell_class("CabinetWClass") && !is_shell_class("ApplicationFrameWindow"));
    }

    #[test]
    fn a_sign_in_a_payment_or_a_code_is_the_owners_by_its_name() {
        for name in [
            "Sign in",
            "SIGN_IN",
            "Ｓｉｇｎ ｉｎ",
            "Log-in",
            "Pay now",
            "Card number",
            "CVV",
            "One-time code",
            "one time code",
            "Enter your password",
            "2FA",
            "登入",
            "ログイン",
            "卡號",
            "驗證碼",
            "お支払い",
        ] {
            assert!(is_handoff_name(name), "{name}");
        }
        for name in [
            "Search",
            "Paypal",
            "Postcode",
            "Repay later",
            "Display",
            "Sender",
            "Message",
            "七",
            "",
        ] {
            assert!(!is_handoff_name(name), "{name}");
        }
    }

    #[test]
    fn a_sign_in_control_is_no_signature_to_ask_about() {
        for name in ["Sign in", "SIGN_IN", "Sign-in", "Sign in with Google"] {
            assert!(!is_confirm_name(name), "{name}");
        }
        for name in [
            "Sign",
            "Adopt and Sign",
            "Sign in to sign the form",
            "Sign input",
        ] {
            assert!(is_confirm_name(name), "{name}");
        }
    }

    fn keys(text: &str) -> Press {
        Press::Keys(crate::computer::keys::parse_chord(text).unwrap())
    }

    const ON_TARGET: Reach = Reach {
        password: false,
        handoff: false,
        on_target: true,
        edits_text: false,
        sends: false,
        message_box: false,
        closes: false,
    };
    const TEXT: Press = Press::Text { line_breaks: false };

    #[test]
    fn enter_or_space_on_a_live_send_button_or_in_a_message_box_needs_a_yes() {
        let send = Reach {
            sends: true,
            ..ON_TARGET
        };
        let message_box = Reach {
            message_box: true,
            edits_text: true,
            ..ON_TARGET
        };
        for text in ["Enter", "Space", "Shift+Enter", "Shift+Space", "Alt+Enter"] {
            assert_eq!(
                may_reach(send, keys(text), false),
                Err(Failure::Unconfirmed),
                "{text}"
            );
            assert_eq!(may_reach(send, keys(text), true), Ok(()));
        }
        for text in ["Enter", "Shift+Enter"] {
            assert_eq!(
                may_reach(message_box, keys(text), false),
                Err(Failure::Unconfirmed),
                "{text}"
            );
            assert_eq!(may_reach(message_box, keys(text), true), Ok(()));
        }
        assert_eq!(may_reach(message_box, keys("Space"), false), Ok(()));
        assert_eq!(may_reach(send, keys("Tab"), false), Ok(()));
        assert_eq!(may_reach(send, keys("Ctrl+C"), false), Ok(()));
        let lines = Press::Text { line_breaks: true };
        for reach in [ON_TARGET, message_box] {
            assert_eq!(may_reach(reach, lines, false), Err(Failure::Unconfirmed));
            assert_eq!(may_reach(reach, lines, true), Ok(()));
            assert_eq!(may_reach(reach, TEXT, false), Ok(()));
        }
    }

    #[test]
    fn the_chords_that_send_or_delete_for_good_need_a_yes_wherever_they_go() {
        let text_field = Reach {
            edits_text: true,
            ..ON_TARGET
        };
        for text in ["Ctrl+Enter", "Ctrl+Shift+Enter", "Alt+S", "Shift+Delete"] {
            for reach in [ON_TARGET, text_field] {
                assert_eq!(
                    may_reach(reach, keys(text), false),
                    Err(Failure::Unconfirmed),
                    "{text}"
                );
                assert_eq!(may_reach(reach, keys(text), true), Ok(()), "{text}");
            }
        }
    }

    fn named(name: &str) -> Closer<'_> {
        Closer {
            name,
            ..Closer::default()
        }
    }

    #[test]
    fn a_button_renamed_to_send_or_delete_since_the_look_is_clicked_only_with_a_yes() {
        for name in ["Submit", "Delete", "傳送", "購入", "Place order"] {
            assert_eq!(
                may_click(named(name), false),
                Err(Failure::Unconfirmed),
                "{name}"
            );
            assert_eq!(may_click(named(name), true), Ok(()), "{name}");
        }
        for name in ["Next", "七", "", "Settings"] {
            assert_eq!(may_click(named(name), false), Ok(()), "{name}");
        }
    }

    #[test]
    fn a_button_that_closes_a_window_a_tab_or_the_app_is_never_clicked_or_pressed() {
        let title_bar = |name| Closer {
            name,
            automation_id: "",
            in_title_bar: true,
        };
        for element in [
            named("Close"),
            named("Close tab"),
            named("關閉"),
            named("閉じる"),
            named("Exit"),
            Closer {
                name: "",
                automation_id: "Close",
                in_title_bar: false,
            },
            title_bar("Minimize"),
            title_bar("最小化"),
        ] {
            for confirmed in [false, true] {
                assert_eq!(
                    may_click(element, confirmed),
                    Err(Failure::Closes),
                    "{element:?}"
                );
            }
        }
        for name in ["Closed captions", "Enclosed", "Next", "七"] {
            assert!(!closes(named(name)), "{name}");
        }
        let close = Reach {
            closes: true,
            ..ON_TARGET
        };
        for text in ["Enter", "Space", "Shift+Enter"] {
            assert_eq!(may_reach(close, keys(text), true), Err(Failure::Closes));
        }
        assert_eq!(may_reach(close, keys("Tab"), false), Ok(()));
        assert_eq!(Failure::Closes.kind(), "closes");
    }

    #[test]
    fn the_send_and_message_words_are_matched_like_the_cores() {
        for name in [
            "Send",
            "SEND_NOW",
            "傳送",
            "Delete",
            "Buy now",
            "購入",
            "Reply all",
        ] {
            assert!(is_confirm_name(name), "{name}");
        }
        for name in ["七", "Sender", "Search", "Settings", ""] {
            assert!(!is_confirm_name(name), "{name}");
        }
        for name in [
            "Type a message",
            "輸入訊息",
            "メッセージを入力",
            "Write a reply",
        ] {
            assert!(is_message_name(name), "{name}");
        }
        assert!(!is_message_name("檔名") && !is_message_name("Messages folder name"));
    }

    #[test]
    fn keys_and_text_go_only_to_the_element_named() {
        let elsewhere = Reach {
            on_target: false,
            ..ON_TARGET
        };
        for press in [keys("Enter"), keys("Space"), keys("Tab"), TEXT] {
            assert_eq!(
                may_reach(elsewhere, press, false),
                Err(Failure::Focus),
                "{press:?}"
            );
            assert_eq!(may_reach(elsewhere, press, true), Err(Failure::Focus));
            assert_eq!(may_reach(ON_TARGET, press, false), Ok(()), "{press:?}");
        }
        assert_eq!(Failure::Focus.kind(), "focus");
    }

    #[test]
    fn a_password_field_or_a_sign_in_with_the_focus_is_the_owners() {
        let password = Reach {
            password: true,
            ..ON_TARGET
        };
        let sign_in = Reach {
            handoff: true,
            ..ON_TARGET
        };
        for press in [keys("Enter"), keys("Ctrl+V"), TEXT] {
            assert_eq!(may_reach(password, press, true), Err(Failure::Password));
            assert_eq!(may_reach(sign_in, press, true), Err(Failure::Handoff));
        }
        assert_eq!(may_reach(sign_in, keys("Tab"), false), Ok(()));
        assert_eq!(
            may_reach(password, keys("Tab"), false),
            Err(Failure::Password)
        );
    }

    #[test]
    fn keys_that_delete_reach_no_file_or_list_item_without_a_yes() {
        let text_field = Reach {
            edits_text: true,
            ..ON_TARGET
        };
        for text in [
            "Delete",
            "Ctrl+Delete",
            "Shift+Delete",
            "Backspace",
            "Ctrl+Backspace",
            "Ctrl+D",
        ] {
            assert_eq!(
                may_reach(ON_TARGET, keys(text), false),
                Err(Failure::Unconfirmed),
                "{text}"
            );
            assert_eq!(may_reach(ON_TARGET, keys(text), true), Ok(()), "{text}");
            let in_text_field = may_reach(text_field, keys(text), false);
            if text == "Shift+Delete" {
                assert_eq!(in_text_field, Err(Failure::Unconfirmed));
            } else {
                assert_eq!(in_text_field, Ok(()), "{text}");
            }
        }
        for press in [keys("Left"), keys("Ctrl+C"), keys("F2"), TEXT] {
            assert_eq!(may_reach(ON_TARGET, press, false), Ok(()), "{press:?}");
        }
        assert_eq!(Failure::Unconfirmed.kind(), "unconfirmed");
    }

    #[test]
    fn a_name_is_one_line_and_cut() {
        assert_eq!(clean("a\nb\t  c", 10), "a b c");
        assert_eq!(clean(&"字".repeat(30), 10), format!("{}…", "字".repeat(9)));
        assert_eq!(clean("  ", 10), "");
    }
}
