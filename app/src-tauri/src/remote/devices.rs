use raphael_link::{Connection, SecretKey};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Device {
    pub key: String,
    pub name: String,
    pub paired: u64,
    pub seen: u64,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Document {
    pub secret: [u8; 32],
    pub phones: Vec<Device>,
    pub enabled: bool,
    pub awake: bool,
}

impl Default for Document {
    fn default() -> Self {
        Self {
            secret: SecretKey::generate().to_bytes(),
            phones: vec![],
            enabled: false,
            awake: false,
        }
    }
}

#[derive(Default)]
pub(super) struct Connections(HashMap<String, Connection>);
impl Connections {
    pub fn remove(&mut self, key: &str) {
        if let Some(old) = self.0.remove(key) {
            old.close(0u32.into(), b"removed");
        }
    }
    pub fn stop(&mut self) {
        for (_, peer) in self.0.drain() {
            peer.close(0u32.into(), b"disabled");
        }
    }
    pub fn attach(&mut self, peer: &Connection) {
        let key = peer.remote_id().to_string();
        self.remove(&key);
        self.0.insert(key, peer.clone());
    }
    pub fn forget(&mut self, peer: &Connection) {
        let key = peer.remote_id().to_string();
        if self
            .0
            .get(&key)
            .is_some_and(|live| live.stable_id() == peer.stable_id())
        {
            self.0.remove(&key);
        }
    }
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.0.len()
    }
    pub fn online(&self, key: &str) -> bool {
        self.0
            .get(key)
            .is_some_and(|live| live.close_reason().is_none())
    }
    pub fn current(&self, peer: &Connection) -> bool {
        self.0
            .get(&peer.remote_id().to_string())
            .is_some_and(|live| {
                live.stable_id() == peer.stable_id() && live.close_reason().is_none()
            })
    }
}
