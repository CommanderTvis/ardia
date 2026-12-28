use ardia_state::BrowserState;

use super::{
    PageKeyReach, Platform, SAFE_MODE_COMMAND, bound_in_window, default_sources, hint_layer,
    page_command_on, resolve_bindings_on, safe_mode_keys_on,
};

pub fn page_command_for_keys_on(
    platform: Platform,
    state: &BrowserState,
    keys: &[String],
    little_ardia: bool,
    reach: PageKeyReach,
) -> Option<String> {
    if keys.is_empty() {
        return None;
    }
    if !little_ardia
        && keys
            .iter()
            .any(|pressed| pressed.eq_ignore_ascii_case(safe_mode_keys_on(platform)))
    {
        return Some(SAFE_MODE_COMMAND.to_owned());
    }
    let sources = default_sources(platform, &state.profile_order);
    let map = resolve_bindings_on(&sources, &state.settings.shortcuts, &hint_layer(platform));
    let bound = |reach| page_command_on(platform, &sources, &map, keys, little_ardia, reach);
    bound(reach).or_else(|| {
        let fixed = keys
            .iter()
            .find_map(|pressed| linux_fixed_page_key(pressed))?;
        let free = platform == Platform::Linux && bound(PageKeyReach::Unhandled).is_none();
        (free && bound_in_window(platform, fixed, little_ardia)).then(|| fixed.to_owned())
    })
}

fn linux_fixed_page_key(pressed: &str) -> Option<&'static str> {
    match pressed {
        "ctrl-f4" | "alt-f4" | "close" => Some("closeTab"),
        "new" => Some("newTab"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ardia_state::shortcuts::Shortcut;

    #[test]
    fn keys_only_chromium_had_on_linux_still_close_and_open_unless_you_use_them() {
        let mut state = BrowserState::default();
        let command = |state: &BrowserState, platform, keys: &str, little, reach| {
            page_command_for_keys_on(platform, state, &[keys.to_owned()], little, reach)
        };
        for reach in [PageKeyReach::Reserved, PageKeyReach::Unhandled] {
            for (keys, id, little) in [
                ("ctrl-f4", "closeTab", true),
                ("alt-f4", "closeTab", true),
                ("close", "closeTab", true),
                ("new", "newTab", false),
            ] {
                let on = |platform, little| command(&state, platform, keys, little, reach);
                assert_eq!(on(Platform::Linux, false).as_deref(), Some(id), "{keys}");
                assert_eq!(
                    on(Platform::Linux, true).as_deref(),
                    little.then_some(id),
                    "{keys} in Little Ardia"
                );
                assert_eq!(on(Platform::Windows, false), None, "{keys} on Windows");
            }
            for keys in ["ctrl-shift-f4", "f4", "alt-shift-f4"] {
                let ran = command(&state, Platform::Linux, keys, false, reach);
                assert_eq!(ran, None, "{keys}");
            }
        }
        let own = Shortcut::parse_glyphs("⌘F4").expect("a shortcut");
        std::sync::Arc::make_mut(&mut state.settings)
            .shortcuts
            .insert("duplicateTab".to_owned(), own.to_stored());
        let own = |reach| command(&state, Platform::Linux, "ctrl-f4", false, reach);
        assert_eq!(
            own(PageKeyReach::Reserved),
            None,
            "the page gets your own command's keys first, and no tab closes"
        );
        assert_eq!(
            own(PageKeyReach::Unhandled).as_deref(),
            Some("duplicateTab")
        );
    }
}
