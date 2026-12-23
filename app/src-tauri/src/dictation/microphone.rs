use super::*;

impl<C: CoreApi, O: OverlayApi, P: Paster, S: CancelSwitch> DictationController<C, O, P, S> {
    pub(super) fn microphone_refused(&self, kind: Kind) -> bool {
        let Some(gate) = &self.microphone else {
            return false;
        };
        let free = {
            let state = lock(&self.state);
            match state.phase {
                Phase::Idle => true,
                Phase::Recording => kind == Kind::Agent && state.kind() == Some(Kind::Dictation),
                Phase::Processing => false,
            }
        };
        let Some(notice) = free.then(|| gate()).flatten() else {
            return false;
        };
        log::info!("the microphone is not allowed for this app; nothing is recorded");
        {
            let mut state = lock(&self.state);
            match kind {
                Kind::Dictation => state.holdtap.reset(),
                Kind::Agent => state.agent_holdtap.reset(),
            }
        }
        self.tell(DictationPhase::Failed, kind == Kind::Agent);
        self.show(notice);
        true
    }
}

#[cfg(target_os = "macos")]
pub(super) fn macos_gate() -> Option<Notice> {
    use crate::macos::permissions::{self, Microphone};
    match permissions::microphone() {
        Microphone::Authorized => None,
        Microphone::Denied | Microphone::Restricted => Some(notices::MIC_DENIED),
        Microphone::NotDetermined => {
            permissions::ask_microphone();
            Some(notices::MIC_ASKED)
        }
    }
}
