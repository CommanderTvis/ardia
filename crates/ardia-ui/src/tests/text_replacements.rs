use ardia_state::omnibox::providers::PluginProvider;
use ardia_state::omnibox::site_search::ScopeKind;
use gpui::TestAppContext;

use super::people::SmartServices;
use super::support::Browser;
use crate::primitives::text_editing::TextServices;

fn browser(cx: &mut TestAppContext) -> Browser {
    let services = std::sync::Arc::new(SmartServices);
    cx.update(|cx| TextServices::install(services, cx));
    let browser = Browser::open_with(cx, |host| {
        host.set_hook_providers(vec![PluginProvider {
            id: format!("{}notes", crate::omnibox::hero::HOOK_PROVIDER_PREFIX),
            title: "Notes".into(),
            keyword: Some("nt".into()),
            global: false,
        }])
    });
    browser.keys(cx, "cmd-l");
    browser
}

fn text(browser: &Browser, cx: &mut TestAppContext) -> String {
    let input = browser.view(cx, |view| view.panel.input.clone());
    input.read_with(cx, |input, _| input.typed().to_owned())
}

fn after_typing(browser: &Browser, cx: &mut TestAppContext, typed: &str) -> String {
    browser.keys(cx, "cmd-a");
    browser.keys(cx, "backspace");
    for key in typed.chars() {
        browser.typed(cx, &key.to_string());
    }
    text(browser, cx)
}

#[gpui::test]
fn the_address_bar_replaces_a_whole_word_on_space_and_keeps_addresses(cx: &mut TestAppContext) {
    let browser = browser(cx);
    for (typed, becomes) in [
        ("omw", "omw"),
        ("omw ", "On my way! "),
        ("go omw home", "go On my way! home"),
        ("(omw) ", "(On my way!) "),
        ("omw.com ", "omw.com "),
        ("omw/a ", "omw/a "),
        ("x ", "y "),
    ] {
        assert_eq!(after_typing(&browser, cx, typed), becomes, "{typed}");
    }
    after_typing(&browser, cx, "omw ");
    browser.keys(cx, "cmd-z");
    assert_eq!(text(&browser, cx), "omw ");
    browser.typed(cx, "home");
    assert_eq!(text(&browser, cx), "omw home", "the caret is back too");
}

#[gpui::test]
fn undo_and_redo_never_count_as_typing_a_space(cx: &mut TestAppContext) {
    let browser = browser(cx);
    after_typing(&browser, cx, "omw ");
    browser.keys(cx, "cmd-z");
    browser.keys(cx, "backspace");
    assert_eq!(text(&browser, cx), "omw");
    browser.keys(cx, "cmd-z");
    assert_eq!(text(&browser, cx), "omw ", "undo brings the space back");
    browser.keys(cx, "cmd-shift-z");
    assert_eq!(text(&browser, cx), "omw", "redo is still there");
}

#[gpui::test]
fn a_word_typed_before_the_suggestions_are_ready_is_replaced_once_they_are(
    cx: &mut TestAppContext,
) {
    let services = std::sync::Arc::new(SmartServices);
    cx.update(|cx| TextServices::install(services, cx));
    let browser = super::list_perf::cold_omnibox(cx);
    for key in ["o", "m", "w", "space", "h"] {
        super::list_perf::press_without_workers(&browser, cx, key);
    }
    cx.run_until_parked();
    assert_eq!(text(&browser, cx), "On my way! h");
}

#[gpui::test]
fn find_on_page_and_replace_take_the_text_as_typed(cx: &mut TestAppContext) {
    let browser = browser(cx);
    browser.keys(cx, "escape");
    browser.new_tab(cx, "https://example.com/");
    browser.keys(cx, "cmd-f");
    browser.typed(cx, "omw ");
    let [find, replace] = browser.view(cx, |view| {
        [view.find_input.clone(), view.replace_input.clone()]
    });
    let typed = find.read_with(cx, |find, _| find.text().to_owned());
    assert_eq!(typed, "omw ");
    for field in [find, replace] {
        assert!(!field.read_with(cx, |field, _| field.substitutions().replacement));
    }
}

#[gpui::test]
fn a_space_typed_inside_the_address_bar_keeps_the_caret_in_place(cx: &mut TestAppContext) {
    let browser = browser(cx);
    after_typing(&browser, cx, "omwhome");
    for _ in 0.."home".len() {
        browser.keys(cx, "left");
    }
    browser.typed(cx, " ");
    browser.typed(cx, "!");
    assert_eq!(text(&browser, cx), "On my way! !home");
}

#[gpui::test]
fn a_site_search_keyword_wins_over_a_replacement_of_the_same_name(cx: &mut TestAppContext) {
    let browser = browser(cx);
    assert_eq!(after_typing(&browser, cx, "my nt "), "my note ");
    let typed = after_typing(&browser, cx, "nt ");
    let scope = browser.view(cx, |view| view.panel.scope.as_ref().map(|s| s.kind));
    assert_eq!((scope, typed.as_str()), (Some(ScopeKind::Provider), ""));
    browser.typed(cx, "omw");
    browser.typed(cx, " ");
    assert_eq!(text(&browser, cx), "On my way! ", "inside the site search");
}
