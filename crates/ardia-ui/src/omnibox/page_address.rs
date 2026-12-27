use ardia_state::omnibox::readable::readable_url;
use gpui::{App, ClipboardItem, Window};

use super::{CommandPanel, PanelMsg};
use crate::msg::{Emit, Msg};
use crate::primitives::text_input::Copy;

impl CommandPanel {
    pub(super) fn asked_text(&self) -> &str {
        if !self.initial_text.is_empty() && self.typed == readable_url(&self.initial_text) {
            &self.initial_text
        } else {
            &self.typed
        }
    }

    pub fn copies_page_url(&self, page_url: Option<&str>, cx: &App) -> bool {
        let input = self.input.read(cx);
        self.open
            && !self.variant.hero()
            && self.new_tab.is_none()
            && !self.initial_text.is_empty()
            && page_url == Some(self.initial_text.as_str())
            && input.text() == readable_url(&self.initial_text)
            && input.selection() == (0..input.text().len())
    }

    pub(super) fn copies_stored_address(
        &self,
        emit: Emit,
    ) -> impl Fn(&Copy, &mut Window, &mut App) + 'static {
        let (input, stored) = (self.input.clone(), self.initial_text.clone());
        move |_, window, cx| {
            emit.send(Msg::Panel(PanelMsg::Copying), window, cx);
            let shown = readable_url(&stored);
            let field = input.read(cx);
            if shown != stored
                && field.text() == shown
                && field.selection() == (0..shown.len())
                && cx.write_to_clipboard(ClipboardItem::new_string(stored.clone()))
            {
                cx.stop_propagation();
            }
        }
    }
}
