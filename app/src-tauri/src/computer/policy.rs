use super::Failure;
use super::keys::Chord;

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

fn has_word(text: &str, word: &str) -> bool {
    let alnum = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
    text.match_indices(word).any(|(at, _)| {
        !alnum(text[..at].chars().next_back()) && !alnum(text[at + word.len()..].chars().next())
    })
}

pub fn is_handoff_name(name: &str) -> bool {
    names(name, HANDOFF_EN, HANDOFF_CJK)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Closer<'a> {
    pub automation_id: &'a str,
    pub in_title_bar: bool,
}

pub fn closes(element: Closer<'_>) -> bool {
    element.automation_id.eq_ignore_ascii_case("close") || element.in_title_bar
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
        Press::Keys(chord) => chord.always_asks() || (chord.deletes_items() && !reach.edits_text),
        Press::Text { line_breaks } => line_breaks,
    };
    if asks {
        Err(Failure::Unconfirmed)
    } else {
        Ok(())
    }
}

pub fn may_click(element: Closer<'_>) -> Result<(), Failure> {
    if closes(element) {
        return Err(Failure::Closes);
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

#[cfg_attr(not(windows), allow(dead_code))]
pub fn put_text(held: &str, long: bool, text: &str) -> String {
    if long || held.contains(['\r', '\n']) {
        format!("{held}{text}")
    } else {
        text.to_owned()
    }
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
    fn a_long_text_keeps_what_it_holds_and_a_one_line_field_does_not() {
        assert_eq!(put_text("old address", false, "new"), "new");
        assert_eq!(put_text("eggs", true, "\nmilk"), "eggs\nmilk");
        assert_eq!(
            put_text("eggs\r\nbread", false, "\nmilk"),
            "eggs\r\nbread\nmilk"
        );
        assert_eq!(put_text("", true, "milk"), "milk");
    }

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

    fn keys(text: &str) -> Press {
        Press::Keys(crate::computer::keys::parse_chord(text).unwrap())
    }

    const ON_TARGET: Reach = Reach {
        password: false,
        handoff: false,
        on_target: true,
        edits_text: false,
        closes: false,
    };
    const TEXT: Press = Press::Text { line_breaks: false };

    #[test]
    fn text_with_a_line_break_needs_a_yes() {
        let lines = Press::Text { line_breaks: true };
        assert_eq!(
            may_reach(ON_TARGET, lines, false),
            Err(Failure::Unconfirmed)
        );
        assert_eq!(may_reach(ON_TARGET, lines, true), Ok(()));
        assert_eq!(may_reach(ON_TARGET, TEXT, false), Ok(()));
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

    #[test]
    fn a_windows_own_close_button_is_never_clicked_or_pressed_whatever_its_language() {
        for element in [
            Closer {
                automation_id: "Close",
                in_title_bar: false,
            },
            Closer {
                automation_id: "",
                in_title_bar: true,
            },
        ] {
            assert_eq!(may_click(element), Err(Failure::Closes), "{element:?}");
        }
        assert_eq!(may_click(Closer::default()), Ok(()));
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
