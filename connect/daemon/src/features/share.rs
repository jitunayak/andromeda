use andromeda_connect_proto::Packet;

const MAX_LINK: usize = 8192;

/// The web address in a phone's share. Shared text and files have no address and are ignored.
pub fn link(packet: &Packet) -> Option<&str> {
    let url = packet.body.get("url")?.as_str()?.trim();
    let (scheme, rest) = url.split_once("://")?;
    let web = scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
    (web && !rest.is_empty()
        && url.len() <= MAX_LINK
        && !url.chars().any(|c| c.is_control() || c.is_whitespace()))
    .then_some(url)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_web_links_open() {
        let share = |body| super::super::packet("share.request", body);
        for url in ["https://example.com/a?b=c#d", "HTTP://example.com"] {
            assert_eq!(link(&share(json!({"url":url}))), Some(url));
        }
        assert_eq!(
            link(&share(json!({"url":" https://example.com\n"}))),
            Some("https://example.com")
        );
        for body in [
            json!({"url":"file:///etc/passwd"}),
            json!({"url":"javascript:alert(1)"}),
            json!({"url":"tel:123"}),
            json!({"url":"https://"}),
            json!({"url":"https://example.com/a b"}),
            json!({"url":"https://example.com/\u{0}"}),
            json!({"url":format!("https://example.com/{}", "a".repeat(MAX_LINK))}),
            json!({"url":7}),
            json!({"text":"https://example.com"}),
            json!({"filename":"photo.jpg"}),
        ] {
            assert_eq!(link(&share(body)), None);
        }
    }
}
