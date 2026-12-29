use std::time::{Duration, Instant};

use ardia_engine::{EngineBackend, PageFrame};
use ardia_state::{TabId, WindowId};
use ardia_ui::window::switch_hold::SWITCH_HOLD_TIMEOUT;
use serde_json::Value;

use crate::coordinator::AppCoordinator;

const FIRST_PAINT_LIMIT: Duration = SWITCH_HOLD_TIMEOUT.saturating_mul(2);

const PAGE_PAINTED_SCRIPT: &str = r#"if (performance.getEntriesByName("first-contentful-paint").length > 0) return post("result", "true"); if (/^(text\/html|application\/xhtml\+xml)$/.test(document.contentType) || document.readyState !== "complete") return post("result", "false"); requestAnimationFrame(() => requestAnimationFrame(() => post("result", "true")));"#;

pub(crate) struct FirstPaintWait {
    since: Instant,
    asking: bool,
}

impl FirstPaintWait {
    fn lasts_at(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.since) < FIRST_PAINT_LIMIT
    }
}

impl AppCoordinator {
    pub(crate) fn await_first_paint(&self, window: &WindowId, tab: &TabId) {
        let in_front = self
            .store()
            .snapshot()
            .active_tab(window.as_str())
            .is_some_and(|active| active.id == *tab);
        if self.backend() != EngineBackend::Mac || !in_front {
            return;
        }
        let since = self.clock_now();
        let waits = &mut self.bridge.lock().first_paint_waits;
        waits.retain(|_, wait| wait.lasts_at(since));
        waits.insert(
            tab.clone(),
            FirstPaintWait {
                since,
                asking: false,
            },
        );
    }

    pub(crate) fn awaits_first_paint(&self, tab: &TabId) -> bool {
        let now = self.clock_now();
        self.bridge
            .lock()
            .first_paint_waits
            .get(tab)
            .is_some_and(|wait| wait.lasts_at(now))
    }

    pub(crate) fn undrawn_until_first_paint(&self, tab: &TabId, frame: PageFrame) -> PageFrame {
        if !self.awaits_first_paint(tab) {
            return frame;
        }
        self.ask_for_first_paint(tab);
        PageFrame {
            mark: 0,
            widget_hidden: true,
        }
    }

    fn ask_for_first_paint(&self, tab: &TabId) {
        match self.bridge.lock().first_paint_waits.get_mut(tab) {
            Some(wait) if !wait.asking => wait.asking = true,
            _ => return,
        }
        let reply = self.evaluate_page(tab, PAGE_PAINTED_SCRIPT);
        let app = self.weak();
        let tab = tab.clone();
        self.spawn(async move {
            let painted = reply.await == Some(Value::Bool(true));
            let Some(app) = app.upgrade() else {
                return;
            };
            let mut bridge = app.bridge.lock();
            if painted {
                bridge.first_paint_waits.remove(&tab);
            } else if let Some(wait) = bridge.first_paint_waits.get_mut(&tab) {
                wait.asking = false;
            }
        });
    }
}
