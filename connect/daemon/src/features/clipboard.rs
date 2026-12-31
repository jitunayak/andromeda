use andromeda_connect_proto::Packet;

/// Large enough for long text. Even fully escaped, it fits in one packet line.
pub const MAX_TEXT: usize = 64 * 1024;

pub fn valid(text: &str) -> bool {
    !text.trim().is_empty() && text.len() <= MAX_TEXT && !text.contains('\0')
}

pub fn packet(text: &str) -> Packet {
    super::packet("clipboard", serde_json::json!({"content":text}))
}

/// The text a phone sent. Its clipboard from before it connected
/// (`kdeconnect.clipboard.connect`) is never used.
pub fn text(packet: &Packet) -> Option<&str> {
    packet
        .body
        .get("content")?
        .as_str()
        .filter(|text| valid(text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_bounded_text_is_accepted() {
        let packet = |body| super::super::packet("clipboard", body);
        for content in ["hello", " two\nlines ", "電話 🪐"] {
            assert_eq!(text(&packet(json!({"content":content}))), Some(content));
        }
        assert!(text(&packet(json!({"content":"a".repeat(MAX_TEXT)}))).is_some());
        for body in [
            json!({}),
            json!({"content":7}),
            json!({"content":""}),
            json!({"content":" \n"}),
            json!({"content":"a\u{0}b"}),
            json!({"content":"a".repeat(MAX_TEXT + 1)}),
        ] {
            assert_eq!(text(&packet(body)), None);
        }
    }

    #[test]
    fn the_longest_escaped_text_fits_in_a_packet() {
        let line = serde_json::to_vec(&packet(&"\u{1}".repeat(MAX_TEXT)).body).unwrap();
        assert!(line.len() + 1024 < andromeda_connect_proto::MAX_LINE_BYTES);
    }
}
