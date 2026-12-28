use std::sync::Arc;

use ardia_state::TabId;

use super::{set_volume, update};
use crate::host::UiHost;
use crate::media::session::{keyed_volume, shown_volume};

fn raises(key: &str) -> bool {
    matches!(key, "right" | "up" | "pageup")
}

fn unsilence(host: &Arc<dyn UiHost>, tab: &TabId) {
    let state = host.store().snapshot();
    let Some(listed) = state.tab(tab.as_str()) else {
        return;
    };
    for action in ardia_state::mute::set_silenced(&state, listed, false) {
        host.dispatch(action);
    }
}

#[derive(Clone)]
pub(super) struct KeyHandler {
    pub(super) host: Arc<dyn UiHost>,
    pub(super) key: String,
    pub(super) tab: TabId,
}

impl KeyHandler {
    pub(super) fn press(&self, key: &str) -> bool {
        let silenced = {
            let state = self.host.store().snapshot();
            state
                .tab(self.tab.as_str())
                .is_some_and(|t| ardia_state::mute::silenced(&state, t))
        };
        let page_volume = self
            .host
            .media_session(&self.tab)
            .and_then(|session| session.now.volume);
        if silenced && raises(key) {
            unsilence(&self.host, &self.tab);
            self.took(shown_volume(page_volume, false));
            return true;
        }
        let Some(level) = keyed_volume(shown_volume(page_volume, silenced), key) else {
            return false;
        };
        self.set(level);
        true
    }

    pub(super) fn set(&self, level: f64) {
        set_volume(&self.host, &self.tab, level, true, None);
        self.took(level);
    }

    fn took(&self, level: f64) {
        update(&self.key, |state| {
            if state.tab.as_ref() == Some(&self.tab)
                && let Some(held) = &mut state.drag
            {
                held.asked(level);
            }
        });
        ardia_telemetry::counts::count("sidebar_player_volume_changes");
    }
}
