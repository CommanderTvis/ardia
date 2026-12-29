use ardia_omnibox::{
    Bangs, SuggestOptions, Suggestion, SuggestionIndex, build_suggestions, built_in_engines,
    engine_by_id, resolve_input,
};

const TYPED: &str = "NLPコロキウム";
const SENT: &str = "NLP%E3%82%B3%E3%83%AD%E3%82%AD%E3%82%A6%E3%83%A0";

fn says_utf8(address: &str) -> bool {
    address
        .split(['?', '&'])
        .any(|pair| pair.eq_ignore_ascii_case("ie=UTF-8"))
}

fn on_google_web_search(address: &str) -> bool {
    let rest = address.split_once("://").map_or(address, |(_, rest)| rest);
    let rest = rest.strip_prefix("www.").unwrap_or(rest);
    rest.starts_with("google.")
        && rest
            .split_once('/')
            .is_some_and(|(_, path)| path.starts_with("search?"))
}

#[test]
fn a_google_search_from_the_command_bar_says_its_words_are_utf8() {
    let google = engine_by_id(&built_in_engines(), "google");
    let rows = build_suggestions(
        TYPED,
        &SuggestionIndex::build(Vec::new(), Vec::new()),
        &[],
        &SuggestOptions::new(&google, 0),
    );
    let Some(Suggestion::Search { url, .. }) = rows.items.first() else {
        panic!("Return searches: {:?}", rows.items);
    };
    let expected = format!("https://www.google.com/search?q={SENT}&ie=UTF-8");
    assert_eq!(url, &expected);
    assert_eq!(resolve_input(TYPED, &google.url), expected);
}

#[test]
fn every_built_in_google_search_says_its_words_are_utf8() {
    let silent: Vec<String> = built_in_engines()
        .into_iter()
        .map(|engine| engine.url)
        .filter(|url| on_google_web_search(url) && !says_utf8(url))
        .collect();
    assert!(silent.is_empty(), "add ie=UTF-8 to {silent:?}");
}

#[test]
fn every_google_bang_says_its_words_are_utf8() {
    let list: serde_json::Value =
        serde_json::from_str(include_str!("../../../packages/core/src/bangList.json"))
            .expect("bang list");
    let mut checked = 0;
    let mut silent = Vec::new();
    for table in ["ascii", "unicode"] {
        for line in list[table].as_str().expect("table").lines() {
            let trigger = line.split([' ', '\t']).next().expect("trigger");
            let found = Bangs::bundled()
                .find(&format!("{TYPED} !{trigger}"))
                .expect("a listed bang");
            if !on_google_web_search(&found.url) {
                continue;
            }
            checked += 1;
            if !says_utf8(&found.url) {
                silent.push(format!("!{trigger} {}", found.url));
            }
        }
    }
    assert!(checked > 100, "only {checked} Google bangs");
    assert!(
        silent.is_empty(),
        "{} of {checked} Google bangs don't say ie=UTF-8: {:?}",
        silent.len(),
        silent.first()
    );
}
