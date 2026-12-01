use crate::device_settings::DictationMode;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    StartRecording,
    StopRecording,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum State {
    #[default]
    Idle,
    Held,
    Starting,
    Listening,
    Stopping,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct HoldTap {
    state: State,
}

impl HoldTap {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_held(&self) -> bool {
        matches!(self.state, State::Held)
    }

    pub fn on_down(&mut self, mode: DictationMode) -> Action {
        match self.state {
            State::Idle => {
                self.state = match mode {
                    DictationMode::Toggle => State::Starting,
                    DictationMode::Hold => State::Held,
                };
                Action::StartRecording
            }
            State::Listening => {
                self.state = State::Stopping;
                Action::StopRecording
            }
            State::Held | State::Starting | State::Stopping => Action::None,
        }
    }

    pub fn on_up(&mut self) -> Action {
        match self.state {
            State::Held => {
                self.state = State::Idle;
                Action::StopRecording
            }
            State::Starting => {
                self.state = State::Listening;
                Action::None
            }
            State::Stopping => {
                self.state = State::Idle;
                Action::None
            }
            State::Idle | State::Listening => Action::None,
        }
    }

    pub fn on_stop_key(&mut self) -> Action {
        match self.state {
            State::Listening => {
                self.state = State::Idle;
                Action::StopRecording
            }
            State::Idle | State::Held | State::Starting | State::Stopping => Action::None,
        }
    }

    pub fn reset(&mut self) {
        self.state = State::Idle;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use DictationMode::{Hold, Toggle};

    #[test]
    fn toggle_press_starts_and_the_next_press_stops() {
        let mut h = HoldTap::new();
        assert_eq!(h.on_down(Toggle), Action::StartRecording);
        assert_eq!(h.on_up(), Action::None, "the release does not stop it");
        assert_eq!(h.on_down(Toggle), Action::StopRecording);
        assert_eq!(
            h.on_up(),
            Action::None,
            "nor does the release of the stopping press"
        );
        assert_eq!(h.on_down(Toggle), Action::StartRecording);
        assert_eq!(h.on_up(), Action::None);
        assert_eq!(h.on_down(Toggle), Action::StopRecording);
    }

    #[test]
    fn toggle_holding_the_key_long_changes_nothing() {
        let mut h = HoldTap::new();
        assert_eq!(h.on_down(Toggle), Action::StartRecording);
        for _ in 0..50 {
            assert_eq!(h.on_down(Toggle), Action::None);
        }
        assert_eq!(
            h.on_up(),
            Action::None,
            "a long press is still just a start"
        );
        assert_eq!(h.on_down(Toggle), Action::StopRecording, "still recording");
    }

    #[test]
    fn toggle_the_stopping_press_can_be_held_long_too() {
        let mut h = HoldTap::new();
        h.on_down(Toggle);
        h.on_up();
        assert_eq!(h.on_down(Toggle), Action::StopRecording);
        for _ in 0..50 {
            assert_eq!(
                h.on_down(Toggle),
                Action::None,
                "auto-repeat does not start again"
            );
        }
        assert_eq!(h.on_up(), Action::None);
        assert_eq!(
            h.on_down(Toggle),
            Action::StartRecording,
            "a fresh dictation"
        );
    }

    #[test]
    fn toggle_auto_repeat_after_the_start_does_not_stop_it() {
        let mut h = HoldTap::new();
        assert_eq!(h.on_down(Toggle), Action::StartRecording);
        assert_eq!(h.on_down(Toggle), Action::None);
        assert_eq!(h.on_down(Toggle), Action::None);
        assert_eq!(h.on_up(), Action::None);
        assert_eq!(h.on_down(Toggle), Action::StopRecording);
    }

    #[test]
    fn toggle_an_up_without_a_down_is_ignored() {
        let mut h = HoldTap::new();
        assert_eq!(h.on_up(), Action::None);
        assert_eq!(h.on_down(Toggle), Action::StartRecording, "still idle");
    }

    #[test]
    fn toggle_an_extra_up_while_listening_is_ignored() {
        let mut h = HoldTap::new();
        h.on_down(Toggle);
        h.on_up();
        assert_eq!(h.on_up(), Action::None);
        assert_eq!(h.on_up(), Action::None);
        assert_eq!(h.on_down(Toggle), Action::StopRecording, "still listening");
    }

    #[test]
    fn toggle_reset_returns_to_idle_from_every_state() {
        let mut h = HoldTap::new();
        h.on_down(Toggle);
        h.reset();
        assert_eq!(h.on_up(), Action::None, "the release of a cancelled press");
        assert_eq!(h.on_down(Toggle), Action::StartRecording);

        let mut h = HoldTap::new();
        h.on_down(Toggle);
        h.on_up();
        h.reset();
        assert_eq!(
            h.on_down(Toggle),
            Action::StartRecording,
            "a fresh start, not a stop"
        );

        let mut h = HoldTap::new();
        h.on_down(Toggle);
        h.on_up();
        h.on_down(Toggle);
        h.reset();
        assert_eq!(h.on_up(), Action::None);
        assert_eq!(h.on_down(Toggle), Action::StartRecording);
    }

    #[test]
    fn toggle_another_stop_key_stops_a_recording_that_is_listening() {
        let mut h = HoldTap::new();
        assert_eq!(h.on_down(Toggle), Action::StartRecording);
        assert_eq!(
            h.on_stop_key(),
            Action::None,
            "the starting press is still down"
        );
        h.on_up();
        assert_eq!(h.on_stop_key(), Action::StopRecording);
        assert_eq!(h.on_stop_key(), Action::None, "one stop");
        assert_eq!(h.on_up(), Action::None, "this key's release is nobody's");
        assert_eq!(
            h.on_down(Toggle),
            Action::StartRecording,
            "a fresh start, not a stop"
        );
    }

    #[test]
    fn toggle_another_stop_key_leaves_a_stopping_press_alone() {
        let mut h = HoldTap::new();
        h.on_down(Toggle);
        h.on_up();
        assert_eq!(h.on_down(Toggle), Action::StopRecording);
        assert_eq!(h.on_stop_key(), Action::None);
        assert_eq!(h.on_up(), Action::None);
        assert_eq!(h.on_down(Toggle), Action::StartRecording);
    }

    #[test]
    fn hold_press_starts_and_release_stops() {
        let mut h = HoldTap::new();
        assert_eq!(h.on_down(Hold), Action::StartRecording);
        assert_eq!(h.on_up(), Action::StopRecording);
    }

    #[test]
    fn hold_a_quick_press_stops_too_however_short() {
        let mut h = HoldTap::new();
        assert_eq!(h.on_down(Hold), Action::StartRecording);
        assert_eq!(h.on_up(), Action::StopRecording);
        assert_eq!(h.on_down(Hold), Action::StartRecording);
        assert_eq!(h.on_up(), Action::StopRecording);
    }

    #[test]
    fn hold_auto_repeat_is_ignored() {
        let mut h = HoldTap::new();
        assert_eq!(h.on_down(Hold), Action::StartRecording);
        for _ in 0..50 {
            assert_eq!(h.on_down(Hold), Action::None);
        }
        assert_eq!(h.on_up(), Action::StopRecording);
        assert_eq!(h.on_up(), Action::None, "only one stop per press");
    }

    #[test]
    fn hold_an_up_without_a_down_is_ignored() {
        let mut h = HoldTap::new();
        assert_eq!(h.on_up(), Action::None);
        assert_eq!(h.on_down(Hold), Action::StartRecording, "still idle");
    }

    #[test]
    fn hold_reset_forgets_the_press() {
        let mut h = HoldTap::new();
        h.on_down(Hold);
        h.reset();
        assert_eq!(
            h.on_up(),
            Action::None,
            "the release after Esc does nothing"
        );
        assert_eq!(h.on_down(Hold), Action::StartRecording);
    }

    #[test]
    fn hold_another_stop_key_does_nothing_and_the_release_still_stops() {
        let mut h = HoldTap::new();
        assert_eq!(h.on_stop_key(), Action::None, "idle");
        h.on_down(Hold);
        assert_eq!(h.on_stop_key(), Action::None);
        assert_eq!(h.on_up(), Action::StopRecording);
    }

    #[test]
    fn a_toggle_dictation_keeps_toggle_when_the_setting_changes_meanwhile() {
        let mut h = HoldTap::new();
        assert_eq!(h.on_down(Toggle), Action::StartRecording);
        assert_eq!(h.on_down(Hold), Action::None, "auto-repeat");
        assert_eq!(
            h.on_up(),
            Action::None,
            "the release does not stop a toggle dictation"
        );
        assert_eq!(
            h.on_down(Hold),
            Action::StopRecording,
            "the next press stops it"
        );
        assert_eq!(h.on_up(), Action::None);
        assert_eq!(h.on_down(Hold), Action::StartRecording);
        assert_eq!(h.on_up(), Action::StopRecording);
    }

    #[test]
    fn a_hold_dictation_keeps_hold_when_the_setting_changes_meanwhile() {
        let mut h = HoldTap::new();
        assert_eq!(h.on_down(Hold), Action::StartRecording);
        assert_eq!(h.on_down(Toggle), Action::None);
        assert_eq!(h.on_up(), Action::StopRecording);
        assert_eq!(h.on_down(Toggle), Action::StartRecording);
        assert_eq!(h.on_up(), Action::None);
        assert_eq!(h.on_down(Toggle), Action::StopRecording);
    }
}
