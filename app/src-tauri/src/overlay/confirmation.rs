#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Confirmation {
    pub typed: Option<serde_json::Value>,
    pub id: String,
    pub approved: bool,
    pub origin: Origin,
    pub always: bool,
    pub drafts: Option<Vec<serde_json::Value>>,
    pub groups: Option<Vec<serde_json::Value>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Origin {
    Window,
    Phone,
}
