use gpui::accesskit::{Action, ActionData, Node, Role, TextPosition, TextSelection};
use gpui::{A11ySubtreeBuilder, Context, StatefulInteractiveElement};
use unicode_segmentation::UnicodeSegmentation;

use super::{EditKind, TextInput};

impl TextInput {
    pub(super) fn a11y_selection(&self) -> (usize, usize) {
        let anchor = if self.reversed {
            self.selection.end
        } else {
            self.selection.start
        };
        let cursor = self.cursor();
        if !self.options.secure && self.text.is_ascii() {
            let len = self.text.len();
            return (anchor.min(len), cursor.min(len));
        }
        let chars = |offset: usize| {
            if self.options.secure {
                self.text
                    .get(..offset)
                    .map_or(0, |head| head.graphemes(true).count())
            } else {
                self.text
                    .get(..offset)
                    .map_or(0, |head| head.chars().count())
            }
        };
        (chars(anchor), chars(cursor))
    }

    fn offset_of_shown_character(&self, index: usize) -> usize {
        let offset = if self.options.secure {
            self.text.grapheme_indices(true).nth(index).map(|at| at.0)
        } else {
            self.text.char_indices().nth(index).map(|at| at.0)
        };
        offset.unwrap_or(self.text.len())
    }

    pub(super) fn answering_assistive_tech<E: StatefulInteractiveElement>(
        field: E,
        cx: &Context<Self>,
    ) -> E {
        let (texts, selections) = (cx.weak_entity(), cx.weak_entity());
        field
            .on_a11y_action(Action::SetValue, move |data, _, cx| {
                if let Some(ActionData::Value(text)) = data {
                    let _ = texts.update(cx, |input, cx| input.replace_all_text(text, cx));
                }
            })
            .on_a11y_action(Action::SetTextSelection, move |data, _, cx| {
                if let Some(ActionData::SetTextSelection(selection)) = data {
                    let _ = selections.update(cx, |input, cx| {
                        input.select_shown_characters(selection, cx);
                    });
                }
            })
    }

    fn replace_all_text(&mut self, text: &str, cx: &mut Context<Self>) {
        let text = self.pasted_text(text);
        let kind = self.session.is_some().then_some(EditKind::Discrete);
        if self.edit_as(kind, 0..self.text.len(), &text, false, cx) {
            self.paste.cancel();
        }
    }

    fn select_shown_characters(&mut self, selection: &TextSelection, cx: &mut Context<Self>) {
        let anchor = self.offset_of_shown_character(selection.anchor.character_index);
        let focus = self.offset_of_shown_character(selection.focus.character_index);
        self.move_to(anchor, cx);
        self.select_to(focus, cx);
    }
}

pub fn a11y_text_children(
    builder: &mut A11ySubtreeBuilder,
    shown: &str,
    selection: (usize, usize),
) {
    let mut run = Node::new(Role::TextRun);
    run.set_value(shown.to_owned());
    let lengths: Vec<u8> = shown
        .chars()
        .map(|c| u8::try_from(c.len_utf8()).unwrap_or(4))
        .collect();
    run.set_character_lengths(lengths);
    let run_id = builder.synthetic_node_id("text-run");
    builder.push_child(run_id, run);
    let position = |character_index: usize| TextPosition {
        node: run_id,
        character_index,
    };
    builder.parent_node().set_text_selection(TextSelection {
        anchor: position(selection.0),
        focus: position(selection.1),
    });
}
