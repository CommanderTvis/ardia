pub fn declare_utf8_to_google(mut address: String) -> String {
    let lower = address.to_ascii_lowercase();
    let sent = lower.split('#').next().unwrap_or(&lower);
    let rest = sent.split_once("://").map_or("", |(_, rest)| rest);
    let rest = rest.strip_prefix("www.").unwrap_or(rest);
    let web_search = rest.starts_with("google.")
        && rest
            .split_once('/')
            .is_some_and(|(_, path)| path.starts_with("search?"));
    if web_search && !sent.split(['?', '&']).any(|pair| pair.starts_with("ie=")) {
        address.insert_str(sent.len(), "&ie=UTF-8");
    }
    address
}
