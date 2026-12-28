use ardia_state::commands::Command;
use ardia_state::{BrowserState, WindowId};

pub fn runs_on(command: Command, url: &str) -> bool {
    use Command::*;
    match command {
        Capture
        | CaptureVisiblePage
        | CaptureFullPage
        | Print
        | PrintWithSystemDialog
        | SavePage => !url.is_empty() && !crate::pages::is_internal(url),
        ViewSource | InstallPageAsApp | OpenInApp | EmailPageLocation | TogglePageEngine => {
            is_web_page(url)
        }
        ToggleReader => is_web_page(url) || starts_with(url, "file:"),
        HideElement => crate::site::model::hiding_host(url).is_some(),
        ToggleAdaptiveDarkModeForSite => ardia_state::adaptive_dark::site_of(url).is_some(),
        BookmarkPage | Share | CopyUrl | CopyUrlAsMarkdown | ZoomIn | ZoomOut | ZoomReset
        | JumpToSelection => !url.is_empty(),
        _ => true,
    }
}

fn is_web_page(url: &str) -> bool {
    starts_with(url, "http://") || starts_with(url, "https://")
}

fn starts_with(url: &str, scheme: &str) -> bool {
    url.trim_start()
        .get(..scheme.len())
        .is_some_and(|start| start.eq_ignore_ascii_case(scheme))
}

pub(super) fn runs_in(state: &BrowserState, window: &WindowId, id: &str) -> bool {
    let Some((command, _)) = Command::parse_id(id) else {
        return true;
    };
    let window = window.as_str();
    let copies_selected_tabs = matches!(command, Command::CopyUrl | Command::CopyUrlAsMarkdown)
        && state
            .window(window)
            .is_some_and(|shown| shown.chrome.selection.len() > 1);
    let page = if command.acts_on_peek() {
        state.shown_page(window)
    } else {
        state.active_tab(window)
    };
    copies_selected_tabs
        || state.window(window).is_none()
        || runs_on(command, page.map_or("", |page| page.url.as_ref()))
}
