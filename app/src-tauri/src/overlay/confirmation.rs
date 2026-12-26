#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Confirmation {
    pub typed: Option<serde_json::Value>,
    pub id: String,
    pub approved: bool,
    pub in_app: bool,
    pub always: bool,
    pub drafts: Option<Vec<serde_json::Value>>,
    pub groups: Option<Vec<serde_json::Value>>,
}

pub struct ConfirmSender(pub tokio::sync::mpsc::UnboundedSender<Confirmation>);
