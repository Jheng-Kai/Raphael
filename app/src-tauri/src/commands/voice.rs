use super::*;
use crate::dictation::{ComposerEdge, VoiceBox};

impl TryFrom<HotkeyEvent> for HotkeyKind {
    type Error = ();

    fn try_from(event: HotkeyEvent) -> Result<Self, Self::Error> {
        Ok(match event {
            HotkeyEvent::DictationDisabled | HotkeyEvent::Composer(_) => return Err(()),
            HotkeyEvent::DictationDown => Self::DictationDown,
            HotkeyEvent::DictationUp => Self::DictationUp,
            HotkeyEvent::AgentDown => Self::AgentDown,
            HotkeyEvent::AgentUp => Self::AgentUp,
            HotkeyEvent::PasteLast => Self::PasteLast,
            HotkeyEvent::Tidy => Self::Tidy,
            HotkeyEvent::Cancel => Self::Cancel,
            HotkeyEvent::CancelKey => Self::CancelKey,
            HotkeyEvent::CancelReset => Self::CancelReset,
        })
    }
}

#[derive(serde::Deserialize)]
pub struct Composer {
    id: u32,
    draft: Option<tauri::ipc::JavaScriptChannelId>,
    visible: Option<bool>,
    #[serde(default)]
    keep: bool,
}

pub(super) fn route(
    webview: Webview,
    hotkeys: &HotkeyService,
    kind: Option<WindowHotkey>,
    member: Option<u64>,
    conversation: Option<u64>,
    destination: Option<String>,
    composer: Option<Composer>,
) -> Result<(), String> {
    if let Some(Composer {
        id,
        draft,
        visible,
        keep,
    }) = composer
    {
        if (destination.is_some() && member.is_none()) || member.is_some() != conversation.is_some()
        {
            return Err("conflicting voice destinations".into());
        }
        let edge = match (kind, draft, visible, keep) {
            (Some(WindowHotkey::AgentDown), Some(channel), None, false) => {
                let quick = typed_quick(destination.as_deref())?;
                let target = member
                    .zip(conversation)
                    .map(|(member, id)| (member, id, quick));
                ComposerEdge::Start(VoiceBox::new(id, channel.channel_on(webview), target))
            }
            (Some(WindowHotkey::AgentDown), None, None, false) => ComposerEdge::Down(id),
            (Some(WindowHotkey::AgentUp), None, None, false) => ComposerEdge::Up(id),
            (Some(WindowHotkey::Cancel), None, None, false) => ComposerEdge::Cancel(id),
            (None, None, Some(shown), false) => ComposerEdge::Visible(id, shown),
            (None, None, None, true) => ComposerEdge::Keep(id),
            _ => return Err("invalid composer action".into()),
        };
        return hotkeys.chat_voice(edge);
    }
    let kind = kind.ok_or("missing key")?;
    if member.is_some() || conversation.is_some() || destination.is_some() {
        return Err("a message box must supply its recording channel".into());
    }
    hotkeys.window_hotkey(kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_routes_composer_voice_privately_without_exposing_audio_methods() {
        assert!(!is_allowed_method("rooms.transcribe"));
        assert!(!is_allowed_method("dictation.start"));
        let start: Composer = serde_json::from_value(serde_json::json!({
            "id": 51, "draft": "__CHANNEL__:51",
        }))
        .unwrap();
        assert!(start.draft.is_some());
        let release: Composer = serde_json::from_value(serde_json::json!({"id": 51})).unwrap();
        assert!(release.draft.is_none());
        assert_eq!(start.id, release.id);
        assert!(HotkeyKind::try_from(HotkeyEvent::Composer(ComposerEdge::Up(release.id))).is_err());
    }
}
