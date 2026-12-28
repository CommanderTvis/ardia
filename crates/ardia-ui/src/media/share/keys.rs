use std::sync::Arc;

use ardia_state::TabId;
use gpui::{Context, KeyDownEvent, Window};

use super::{share, window_picker_key, with_picker};
use crate::host::UiHost;
use crate::little_ardia::LittleArdiaWindowView;
use crate::window::browser_window::BrowserWindowView;

impl BrowserWindowView {
    pub(crate) fn share_picker_takes_key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let key = &event.keystroke.key;
        if window_picker_key(&self.host, &self.state, &self.window_id, key) {
            cx.stop_propagation();
            window.refresh();
        }
    }
}

impl LittleArdiaWindowView {
    pub(crate) fn refuses_to_share(&self) -> bool {
        window_picker_key(&self.host, &self.state, &self.window_id, "escape")
    }

    pub(crate) fn share_picker_takes_key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let key = &event.keystroke.key;
        if !self.panel.is_open() && window_picker_key(&self.host, &self.state, &self.window_id, key)
        {
            cx.stop_propagation();
            window.refresh();
        }
    }
}

pub(super) fn picker_key(host: &Arc<dyn UiHost>, tab: &TabId, key: &str) -> bool {
    let Some(request) = host.display_request(tab) else {
        return false;
    };
    let (order, columns, selected) = with_picker(tab, &request.id, |state| {
        (
            state.order.clone(),
            state.columns.max(1),
            state.picked.get(&state.segment).cloned(),
        )
    });
    let at = selected
        .as_ref()
        .and_then(|id| order.iter().position(|(card, _)| card == id));
    let step = |delta: isize| -> Option<usize> {
        if order.is_empty() {
            return None;
        }
        Some(match at {
            None => 0,
            Some(at) => (at as isize + delta).clamp(0, order.len() as isize - 1) as usize,
        })
    };
    let next = match key {
        "escape" => {
            host.screen_share_command(crate::host::ScreenShareCommand::AnswerRequest {
                tab: tab.clone(),
                request: request.id,
                source: None,
                audio: false,
            });
            return true;
        }
        "enter" => {
            share(host, tab, &request.id, at.map(|i| order[i].clone()));
            return true;
        }
        "left" => step(-1),
        "right" => step(1),
        "up" => step(-(columns as isize)),
        "down" => step(columns as isize),
        _ => return false,
    };
    if let Some(next) = next {
        let id = order[next].0.clone();
        with_picker(tab, &request.id, |state| {
            let segment = state.segment;
            state.picked.insert(segment, id);
        });
    }
    true
}
