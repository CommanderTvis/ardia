use ardia_state::{BrowserState, TabId};

use super::never_translated;
use crate::coordinator::AppCoordinator;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Asked {
    request: u64,
    on_excluded_site: bool,
}

impl AppCoordinator {
    pub(super) fn ask_to_translate(&self, tab: &TabId) -> u64 {
        let on_excluded_site = self.tab_never_translated(tab);
        let book = &mut self.bridge.lock().translate;
        book.generations += 1;
        let request = book.generations;
        let asked = Asked {
            request,
            on_excluded_site,
        };
        book.waiting.insert(tab.clone(), asked);
        request
    }

    pub(super) fn still_asked(&self, tab: &TabId, request: u64) -> bool {
        let book = &self.bridge.lock().translate;
        book.waiting
            .get(tab)
            .is_some_and(|asked| asked.request == request)
    }

    pub(crate) fn end_requests_on_newly_excluded_sites(&self, state: &BrowserState) {
        let book = &mut self.bridge.lock().translate;
        book.waiting.retain(|tab, asked| {
            let excluded = state
                .tab(tab.as_str())
                .is_some_and(|t| never_translated(&state.settings, &t.profile_id, &t.url));
            let newly = excluded && !asked.on_excluded_site;
            asked.on_excluded_site = excluded;
            !newly
        });
    }
}
