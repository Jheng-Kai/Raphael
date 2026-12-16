pub(crate) fn is_call_link(url: &str) -> bool {
    let Some(number) = url.strip_prefix("tel:") else {
        return false;
    };
    let digits = number.strip_prefix('+').unwrap_or(number);
    (3..=15).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    #[test]
    fn call_links_only_accept_plain_numbers() {
        for url in ["tel:+12025550123", "tel:0201234567"] {
            assert!(super::is_call_link(url));
        }
        for url in [
            "tel:",
            "tel:12",
            "tel:++12345",
            "tel:1234567890123456",
            "tel:12 345",
            "tel:123\n",
            "tel://1234",
            "tel:1234;ext=5",
            "tel:123#",
            "tel:12%0a345",
            "sms:12345",
        ] {
            assert!(!super::is_call_link(url));
        }
    }
}
