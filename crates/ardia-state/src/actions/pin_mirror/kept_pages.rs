use super::*;
use crate::actions::pin_homes::same_address;
use crate::closed::ClosedGroup;
use crate::json::Fields;
use serde_json::Value;

const KEPT_PAGES: &str = "keptPages";

impl Tx<'_> {
    fn page_kept_for(&self, pin: &TabId) -> Option<TabId> {
        let pin = self.s.tabs.get(pin)?;
        let is_copy = |t: &&Arc<Tab>| {
            t.id != pin.id
                && t.profile_id == pin.profile_id
                && t.pin_key() == pin.pin_key()
                && !t.url.is_empty()
                && self.s.in_pinned_container(t.id.as_str())
        };
        let stays = |t: &&Arc<Tab>| {
            let window = self.s.windows.get(&t.window_id);
            window.is_some_and(|w| dropped_copies::outlives_its_pin(w, t))
        };
        let copies = self.s.tabs.values().filter(is_copy).filter(stays);
        let kept = copies.max_by_key(|t| (t.page.has_page(), t.last_active_at));
        kept.map(|t| t.id.clone())
    }

    pub(in crate::actions) fn save_kept_pages(&self, group: &TabGroup, extra: &mut Fields) {
        if !group.pinned {
            return;
        }
        let pins = group.tab_ids.iter();
        let kept: Vec<Option<TabId>> = pins.map(|t| self.page_kept_for(t)).collect();
        if kept.iter().any(Option::is_some) {
            let kept = kept.iter().map(|t| t.as_ref().map(TabId::as_str));
            extra.insert(KEPT_PAGES.into(), kept.map(Value::from).collect());
        }
    }

    pub(in crate::actions) fn note_reopened(&mut self, entry: &ClosedGroup, made: &[TabId]) {
        let closed = entry.closed_tab_ids.iter().cloned();
        self.out
            .reopened_tabs
            .extend(closed.zip(made.iter().cloned()));
        let kept = entry.extra.get(KEPT_PAGES).and_then(Value::as_array);
        for (id, kept) in made.iter().zip(kept.into_iter().flatten()) {
            if let Some(kept) = kept.as_str() {
                self.out.kept_pages.insert(id.to_string(), kept.to_owned());
            }
        }
    }

    pub(in crate::actions) fn is_page_of_pin(&self, page: &TabId, pin: &TabId) -> bool {
        let (page, pin) = (&self.s.tabs[page], &self.s.tabs[pin]);
        let is_kept = |kept: &String| page.id.as_str() == kept || page.pin_key() == kept;
        self.out.kept_pages.get(pin.pin_key()).is_some_and(is_kept)
            && pin.container_id == page.container_id
            && same_address(&pin.url, &page.url)
    }
}
