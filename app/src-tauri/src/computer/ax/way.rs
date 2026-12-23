use super::{control, control_type};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Way {
    Press,
    Select,
    Expand,
    Menu,
    Focus,
    Mouse,
}

pub fn ways(
    role: &str,
    subrole: &str,
    actions: &[String],
    settable: impl Fn(&str) -> bool,
) -> Vec<Way> {
    let kind = control_type(role, subrole);
    let has = |action: &str| actions.iter().any(|known| known == action);
    let mut ways = Vec::new();
    if has("AXPress") {
        ways.push(Way::Press);
    }
    if matches!(
        kind,
        control::DATA_ITEM | control::TREE_ITEM | control::LIST_ITEM
    ) && settable("AXSelected")
    {
        ways.push(Way::Select);
    }
    if settable("AXExpanded") {
        ways.push(Way::Expand);
    } else if has("AXShowMenu") && matches!(role, "AXPopUpButton" | "AXMenuButton" | "AXComboBox") {
        ways.push(Way::Menu);
    }
    if matches!(kind, control::EDIT | control::DOCUMENT) && settable("AXFocused") {
        ways.push(Way::Focus);
    }
    ways.push(Way::Mouse);
    ways
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Put {
    InPlace,
    AtTheEnd,
    WithKeys,
}

pub fn put(role: &str, subrole: &str, settable: impl Fn(&str) -> bool) -> Put {
    let kind = control_type(role, subrole);
    if role == "AXTextArea" {
        if settable("AXSelectedText") && settable("AXSelectedTextRange") {
            Put::AtTheEnd
        } else {
            Put::WithKeys
        }
    } else if (kind == control::EDIT || kind == control::COMBO_BOX) && settable("AXValue") {
        Put::InPlace
    } else {
        Put::WithKeys
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clicked(role: &str, actions: &[&str], settable: &[&str]) -> Vec<Way> {
        let actions: Vec<String> = actions.iter().map(|name| (*name).to_owned()).collect();
        ways(role, "", &actions, |name| settable.contains(&name))
    }

    #[test]
    fn a_click_on_a_text_puts_the_caret_there_and_opens_no_menu() {
        for role in ["AXTextArea", "AXTextField", "AXSearchField", "AXWebArea"] {
            assert_eq!(
                clicked(
                    role,
                    &["AXShowMenu", "AXConfirm"],
                    &["AXFocused", "AXValue"]
                ),
                [Way::Focus, Way::Mouse],
                "{role}"
            );
        }
        assert_eq!(clicked("AXStaticText", &["AXShowMenu"], &[]), [Way::Mouse]);
    }

    #[test]
    fn a_control_that_opens_a_menu_opens_it_and_a_button_is_pressed() {
        assert_eq!(
            clicked("AXPopUpButton", &["AXPress", "AXShowMenu"], &[]),
            [Way::Press, Way::Menu, Way::Mouse]
        );
        assert_eq!(
            clicked("AXMenuButton", &["AXShowMenu"], &[]),
            [Way::Menu, Way::Mouse]
        );
        assert_eq!(
            clicked("AXButton", &["AXPress", "AXShowMenu"], &[]),
            [Way::Press, Way::Mouse]
        );
        assert_eq!(
            clicked("AXRow", &["AXShowMenu"], &["AXSelected"]),
            [Way::Select, Way::Mouse]
        );
        assert_eq!(
            clicked("AXDisclosureTriangle", &[], &["AXExpanded"]),
            [Way::Expand, Way::Mouse]
        );
    }

    #[test]
    fn text_replaces_what_a_one_line_field_holds_and_is_added_to_a_longer_text() {
        let all = |_: &str| true;
        for role in ["AXTextField", "AXSearchField", "AXComboBox"] {
            assert_eq!(put(role, "", all), Put::InPlace, "{role}");
        }
        assert_eq!(put("AXTextArea", "", all), Put::AtTheEnd);
        assert_eq!(
            put("AXTextArea", "", |name| name == "AXValue"),
            Put::WithKeys
        );
        assert_eq!(put("AXWebArea", "", all), Put::WithKeys);
        assert_eq!(put("AXTextField", "", |_| false), Put::WithKeys);
    }
}
