use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::json;
use tauri::{
    AppHandle, Manager, Wry,
    menu::{Menu, MenuBuilder},
    tray::{TrayIcon, TrayIconBuilder},
};

use crate::commands::{self, MainEvent, TrayAction, TrayPage};
use crate::core_process::CoreProcess;
use crate::notices::{DEFAULT_LANGUAGE, LanguageCell, Notice};
use crate::rpc::CoreApi;

fn tray_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-icon.png")
}

pub const TRAY_ID: &str = "raphael";

const OPEN: Notice = Notice {
    zh: "打開 Raphael",
    en: "Open Raphael",
    ja: "Raphael を開く",
};
const SEARCH: Notice = Notice {
    zh: "搜尋名字與訊息…",
    en: "Search names and messages…",
    ja: "名前とメッセージを検索…",
};
const NEW_MEMBER: Notice = Notice {
    zh: "新增角色…",
    en: "New teammate…",
    ja: "新しいキャラクター…",
};
const STOP_BACKGROUND: Notice = Notice {
    zh: "中止背景任務",
    en: "Stop Background Task",
    ja: "バックグラウンドタスクを中止",
};
const SETTINGS: Notice = Notice {
    zh: "設定…",
    en: "Settings…",
    ja: "設定…",
};
const QUIT: Notice = Notice {
    zh: "結束 Raphael",
    en: "Quit Raphael",
    ja: "Raphael を終了",
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Action {
    Open,
    Search,
    NewMember,
    StopBackground,
    Settings,
    Quit,
}

#[derive(Clone, Copy)]
enum Entry {
    Item(&'static str, Action, Notice),
    Separator,
}

const MENU: [Entry; 8] = [
    Entry::Item("open", Action::Open, OPEN),
    Entry::Item("search", Action::Search, SEARCH),
    Entry::Item("new_member", Action::NewMember, NEW_MEMBER),
    Entry::Item("stop_background", Action::StopBackground, STOP_BACKGROUND),
    Entry::Separator,
    Entry::Item("settings", Action::Settings, SETTINGS),
    Entry::Separator,
    Entry::Item("quit", Action::Quit, QUIT),
];

impl Action {
    fn from_id(id: &str) -> Option<Self> {
        MENU.into_iter().find_map(|entry| match entry {
            Entry::Item(key, action, _) if key == id => Some(action),
            _ => None,
        })
    }

    fn destination(self) -> Option<(TrayPage, Option<TrayAction>)> {
        match self {
            Self::Open => Some((TrayPage::Agent, None)),
            Self::Search => Some((TrayPage::Agent, Some(TrayAction::Search))),
            Self::NewMember => Some((TrayPage::Agent, Some(TrayAction::New))),
            Self::Settings => Some((TrayPage::Settings, None)),
            Self::StopBackground | Self::Quit => None,
        }
    }
}

fn entries(background_running: bool) -> impl Iterator<Item = Entry> {
    MENU.into_iter().filter(move |entry| {
        background_running || !matches!(entry, Entry::Item(_, Action::StopBackground, _))
    })
}

#[derive(Default)]
struct TrayState {
    background: AtomicBool,
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let language = app
        .try_state::<LanguageCell>()
        .map_or_else(|| DEFAULT_LANGUAGE.to_owned(), |cell| cell.get());
    let running = app.state::<TrayState>().background.load(Ordering::Acquire);
    let mut builder = MenuBuilder::new(app);
    for entry in entries(running) {
        builder = match entry {
            Entry::Item(id, _, word) => builder.text(id, word.text(&language).replace('&', "&&")),
            Entry::Separator => builder.separator(),
        };
    }
    builder.build()
}

pub fn build(app: &AppHandle) -> tauri::Result<TrayIcon> {
    app.manage(TrayState::default());
    let menu = build_menu(app)?;
    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(tray_icon())
        .tooltip("Raphael")
        .menu(&menu)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match Action::from_id(event.id().as_ref()) {
            Some(action) => run(app, action),
            None => log::warn!("unknown tray menu item: {}", event.id().as_ref()),
        });
    #[cfg(not(target_os = "macos"))]
    let builder = builder.on_tray_icon_event(|tray, event| {
        if let tauri::tray::TrayIconEvent::Click {
            button: tauri::tray::MouseButton::Left,
            button_state: tauri::tray::MouseButtonState::Up,
            ..
        } = event
        {
            crate::show_main_window(tray.app_handle());
        }
    });
    builder.build(app)
}

fn run(app: &AppHandle, action: Action) {
    match action {
        Action::StopBackground => stop_background(app),
        Action::Quit => app.exit(0),
        Action::Open | Action::Search | Action::NewMember | Action::Settings => {
            if let Some((page, ask)) = action.destination() {
                commands::tell_main_window(MainEvent::TrayOpen { page, action: ask });
                crate::show_main_window(app);
            }
        }
    }
}

fn stop_background(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(core) = app.try_state::<Arc<CoreProcess>>() else {
            return;
        };
        if let Err(err) = core.call("worker.cancel", json!({})).await {
            log::warn!("tray: could not stop the background task: {err}");
        }
    });
}

pub fn set_background_running(app: &AppHandle, running: bool) {
    let Some(state) = app.try_state::<TrayState>() else {
        return;
    };
    if state.background.swap(running, Ordering::AcqRel) != running {
        refresh(app);
    }
}

pub fn refresh(app: &AppHandle) {
    let handle = app.clone();
    let drawn = app.run_on_main_thread(move || {
        let Some(tray) = handle.tray_by_id(TRAY_ID) else {
            return;
        };
        if let Err(err) = build_menu(&handle).and_then(|menu| tray.set_menu(Some(menu))) {
            log::warn!("tray: could not draw the menu: {err}");
        }
    });
    if let Err(err) = drawn {
        log::warn!("tray: could not draw the menu: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn outline(language: &str, running: bool) -> Vec<&'static str> {
        entries(running)
            .map(|entry| match entry {
                Entry::Item(_, _, word) => word.text(language),
                Entry::Separator => "-",
            })
            .collect()
    }

    #[test]
    fn the_desktop_and_tray_use_the_blue_and_white_palette() {
        for icon in [tauri::include_image!("icons/128x128.png"), tray_icon()] {
            let (pixels, remainder) = icon.rgba().as_chunks::<4>();
            assert!(remainder.is_empty());
            assert!(pixels.contains(&[61, 181, 255, 255]));
            assert!(pixels.contains(&[255; 4]));
            assert!(
                pixels
                    .iter()
                    .all(|&[red, green, blue, alpha]| alpha < 128 || (red <= green && blue == 255))
            );
        }
    }

    #[test]
    fn the_menu_in_traditional_chinese() {
        assert_eq!(
            outline("zh-TW", false),
            [
                "打開 Raphael",
                "搜尋名字與訊息…",
                "新增角色…",
                "-",
                "設定…",
                "-",
                "結束 Raphael"
            ]
        );
    }

    #[test]
    fn the_menu_in_english() {
        assert_eq!(
            outline("en", false),
            [
                "Open Raphael",
                "Search names and messages…",
                "New teammate…",
                "-",
                "Settings…",
                "-",
                "Quit Raphael"
            ]
        );
    }

    #[test]
    fn the_menu_in_japanese() {
        assert_eq!(
            outline("ja", false),
            [
                "Raphael を開く",
                "名前とメッセージを検索…",
                "新しいキャラクター…",
                "-",
                "設定…",
                "-",
                "Raphael を終了"
            ]
        );
    }

    #[test]
    fn an_unknown_menu_language_uses_english() {
        for language in ["", "ar", "EN", "zh"] {
            assert_eq!(outline(language, true), outline("en", true), "{language:?}");
        }
    }

    #[test]
    fn every_new_interface_locale_has_translated_menu_words() {
        for language in [
            "zh-CN", "ko", "es", "fr", "de", "pt-BR", "it", "ru", "vi", "th", "id", "tr",
        ] {
            for entry in MENU {
                if let Entry::Item(_, _, word) = entry {
                    assert_ne!(word.text(language), word.en, "{language}: {}", word.en);
                }
            }
        }
    }

    #[test]
    fn a_menu_speaks_one_language_only() {
        fn has_kana(text: &str) -> bool {
            text.chars().any(|c| ('\u{3040}'..='\u{30ff}').contains(&c))
        }
        fn has_han(text: &str) -> bool {
            text.chars().any(|c| ('\u{3400}'..='\u{9fff}').contains(&c))
        }
        for word in [OPEN, SEARCH, NEW_MEMBER, STOP_BACKGROUND, SETTINGS, QUIT] {
            assert!(!has_kana(word.zh), "{}", word.zh);
            assert!(has_han(word.zh), "{}", word.zh);
            assert!(has_kana(word.ja) || has_han(word.ja), "{}", word.ja);
            assert!(!has_han(word.en) && !has_kana(word.en), "{}", word.en);
        }
    }

    #[test]
    fn the_menu_offers_to_stop_the_background_task_only_while_one_runs() {
        for (language, stop) in [
            ("zh-TW", "中止背景任務"),
            ("en", "Stop Background Task"),
            ("ja", "バックグラウンドタスクを中止"),
        ] {
            let quiet = outline(language, false);
            let busy = outline(language, true);
            assert!(!quiet.contains(&stop), "{language}");
            let at = busy.iter().position(|&line| line == stop).expect(language);
            assert_eq!(at, 3, "{language}");
            assert_eq!(busy[4], "-", "{language}");
            let mut without = busy.clone();
            without.remove(at);
            assert_eq!(without, quiet, "{language}: nothing else changes");
        }
    }

    #[test]
    fn stopping_the_background_task_is_an_action_that_opens_no_page() {
        assert_eq!(
            Action::from_id("stop_background"),
            Some(Action::StopBackground)
        );
        assert_eq!(Action::StopBackground.destination(), None);
    }

    #[test]
    fn the_tray_exposes_only_conversation_and_app_actions() {
        let ids: Vec<_> = entries(false)
            .filter_map(|entry| match entry {
                Entry::Item(id, action, _) => {
                    assert_eq!(Action::from_id(id), Some(action));
                    Some(id)
                }
                Entry::Separator => None,
            })
            .collect();
        assert_eq!(ids, ["open", "search", "new_member", "settings", "quit"]);
        for id in ["history", "add_word", "mic", "mic:headset", "version", ""] {
            assert_eq!(Action::from_id(id), None);
        }
    }

    #[test]
    fn each_page_item_opens_its_page() {
        assert_eq!(Action::Open.destination(), Some((TrayPage::Agent, None)));
        assert_eq!(
            Action::Search.destination(),
            Some((TrayPage::Agent, Some(TrayAction::Search)))
        );
        assert_eq!(
            Action::NewMember.destination(),
            Some((TrayPage::Agent, Some(TrayAction::New)))
        );
        assert_eq!(
            Action::Settings.destination(),
            Some((TrayPage::Settings, None))
        );
        assert_eq!(Action::Quit.destination(), None);
    }
}
