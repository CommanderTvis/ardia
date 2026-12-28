use ardia_state::model::TabPin;
use ardia_state::settings::SettingsPatch;
use ardia_state::{Action, TabId};
use gpui::TestAppContext;

use super::support::{Browser, leak, send_msg, tab_selector};
use crate::msg::Msg;
use crate::sidebar::icon_picker::NO_ROW_ICON;

const SITE: &str = "https://mail.example/";

fn letter_tile(cx: &mut TestAppContext) -> (Browser, TabId) {
    let browser = Browser::open(cx);
    let tile = browser.new_tab(cx, SITE);
    browser.set_pin(cx, &tile, Some(TabPin::TILE));
    browser.patch(
        cx,
        SettingsPatch::new()
            .set("minimalismMode", true)
            .set("minimalismPinnedIcons", "letters"),
    );
    browser.redraw(cx);
    (browser, tile)
}

fn pick(browser: &Browser, cx: &mut TestAppContext, tile: &TabId, name: &str) {
    let command = format!("changeTabIcon:{tile}");
    send_msg(browser, cx, Msg::Command(command.into()));
    browser.redraw(cx);
    assert!(browser.bounds(cx, "icon-picker").is_some(), "it opened");
    browser.typed(cx, name);
    browser.keys(cx, "enter");
    browser.redraw(cx);
    assert!(browser.bounds(cx, "icon-picker").is_none(), "it closed");
}

fn drawn(browser: &Browser, cx: &mut TestAppContext, tile: &TabId, letters: &str) -> [bool; 2] {
    let icon = ["tile-icon", "strip-pin-icon"]
        .into_iter()
        .any(|kind| browser.bounds(cx, tab_selector(kind, tile)).is_some());
    let face = leak(format!("tile-letter-face:{letters}"));
    [icon, browser.bounds(cx, face).is_some()]
}

#[gpui::test]
fn an_icon_picked_for_a_letter_tile_is_drawn_in_the_sidebar_and_the_top_strip(
    cx: &mut TestAppContext,
) {
    let (browser, tile) = letter_tile(cx);
    assert_eq!(drawn(&browser, cx, &tile, "M"), [false, true]);
    pick(&browser, cx, &tile, "star");
    let state = browser.state();
    let icon = state.tab(tile.as_str()).unwrap().custom_icon.clone();
    assert_eq!(icon.as_deref(), Some("\u{2b50}"), "the choice is saved");
    assert_eq!(drawn(&browser, cx, &tile, "M"), [true, false], "sidebar");
    browser.keys(cx, "shift-cmd-s");
    browser.redraw(cx);
    assert_eq!(drawn(&browser, cx, &tile, "M"), [true, false], "top strip");
    let reset = Action::SetTabIcon {
        tab: tile.clone(),
        icon: None,
    };
    browser.act(cx, reset);
    browser.redraw(cx);
    assert_eq!(drawn(&browser, cx, &tile, "M"), [false, true]);
}

#[gpui::test]
fn an_icon_picked_after_own_letters_replaces_them(cx: &mut TestAppContext) {
    let (browser, tile) = letter_tile(cx);
    let letters = |letters: &str| Action::SetTileLetters {
        tab: tile.clone(),
        letters: Some(letters.to_owned()),
    };
    browser.act(cx, letters("GM"));
    browser.redraw(cx);
    assert_eq!(drawn(&browser, cx, &tile, "GM"), [false, true]);
    pick(&browser, cx, &tile, "star");
    assert_eq!(drawn(&browser, cx, &tile, "GM"), [true, false]);
    browser.act(cx, letters("AM"));
    browser.redraw(cx);
    assert_eq!(drawn(&browser, cx, &tile, "AM"), [false, true]);
}

#[gpui::test]
fn a_tile_draws_its_newest_choice_after_every_order_of_choices(cx: &mut TestAppContext) {
    #[derive(Clone, Copy, Debug)]
    enum Choice {
        Icon(&'static str),
        ResetIcon,
        Letters(&'static str),
        ResetLetters,
    }
    use Choice::{Icon, Letters, ResetIcon, ResetLetters};
    let choices = [
        Icon("symbol:star"),
        Icon("\u{2b50}"),
        Icon(NO_ROW_ICON),
        ResetIcon,
        Letters("GM"),
        ResetLetters,
    ];
    let (browser, tile) = letter_tile(cx);
    for order in 0..choices.len().pow(3) {
        let order = [0, 1, 2].map(|nth| choices[order / choices.len().pow(nth) % choices.len()]);
        let (mut icon, mut letters) = (false, None);
        let no_icon = Action::SetTabIcon {
            tab: tile.clone(),
            icon: None,
        };
        browser.act(cx, no_icon);
        let set_letters = |letters: Option<&str>| Action::SetTileLetters {
            tab: tile.clone(),
            letters: letters.map(str::to_owned),
        };
        browser.act(cx, set_letters(None));
        for choice in order {
            let set_icon = |icon: Option<&str>| Action::SetTabIcon {
                tab: tile.clone(),
                icon: icon.map(str::to_owned),
            };
            let action = match choice {
                Icon(name) => {
                    icon = name != NO_ROW_ICON;
                    letters = letters.filter(|_| !icon);
                    set_icon(Some(name))
                }
                ResetIcon => {
                    icon = false;
                    set_icon(None)
                }
                Letters(own) => {
                    letters = Some(own);
                    set_letters(Some(own))
                }
                ResetLetters => {
                    letters = None;
                    set_letters(None)
                }
            };
            browser.act(cx, action);
        }
        browser.redraw(cx);
        let draws_icon = icon && letters.is_none();
        let expected = [draws_icon, !draws_icon];
        let own = letters.unwrap_or("M");
        assert_eq!(drawn(&browser, cx, &tile, own), expected, "{order:?}");
    }
}

#[gpui::test]
fn own_letters_survive_an_icon_picked_where_no_letters_show(cx: &mut TestAppContext) {
    let (browser, tile) = letter_tile(cx);
    let letters = Action::SetTileLetters {
        tab: tile.clone(),
        letters: Some("GM".to_owned()),
    };
    browser.act(cx, letters);
    let logos = SettingsPatch::new().set("minimalismPinnedIcons", "logos");
    browser.patch(cx, logos);
    pick(&browser, cx, &tile, "star");
    assert_eq!(drawn(&browser, cx, &tile, "GM"), [true, false]);
    let back = SettingsPatch::new().set("minimalismPinnedIcons", "letters");
    browser.patch(cx, back);
    browser.redraw(cx);
    assert_eq!(drawn(&browser, cx, &tile, "GM"), [false, true]);
}

#[gpui::test]
fn the_letters_panel_promises_what_an_empty_field_shows(cx: &mut TestAppContext) {
    let (browser, tile) = letter_tile(cx);
    let site = "tile-letters-site:M";
    for icon in [None, Some(NO_ROW_ICON), Some("symbol:star")] {
        let picked = icon == Some("symbol:star");
        let set = Action::SetTabIcon {
            tab: tile.clone(),
            icon: icon.map(str::to_owned),
        };
        browser.act(cx, set);
        send_msg(&browser, cx, Msg::TileLetters(Some(tile.clone())));
        browser.redraw(cx);
        assert_eq!(browser.bounds(cx, "tile-letters-icon").is_some(), picked);
        assert_eq!(browser.bounds(cx, site).is_some(), !picked);
        browser.keys(cx, "enter");
        browser.redraw(cx);
        assert_eq!(drawn(&browser, cx, &tile, "M"), [picked, !picked]);
    }
}
