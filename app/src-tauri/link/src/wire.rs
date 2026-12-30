use iroh::EndpointAddr;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use subtle::ConstantTimeEq;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub const VERSION: u16 = 1;
pub(crate) const HELLO: usize = 4096;
pub(crate) const REQUEST: usize = 1_398_104 + HELLO;
pub(crate) const RESPONSE: usize = (8usize * 1024 * 1024).div_ceil(3) * 4 + HELLO;

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Error {
    PhoneOlder,
    ComputerOlder,
    Unauthorized,
    Expired,
    Invalid,
    Oversized,
    Truncated,
    Offline,
    OpenComputer,
}
pub type Result<T> = std::result::Result<T, Error>;

#[derive(Deserialize, Serialize)]
pub struct Code {
    pub format: u16,
    pub address: EndpointAddr,
    pub secret: [u8; 32],
    pub expires_ms: u64,
}

impl Code {
    pub fn scan(bytes: &[u8], name: String) -> Result<(EndpointAddr, Pair)> {
        if bytes.len() > HELLO {
            return Err(Error::Oversized);
        }
        let code: Self = serde_json::from_slice(bytes).map_err(|_| Error::Invalid)?;
        if code.format != VERSION {
            return Err(if code.format > VERSION {
                Error::PhoneOlder
            } else {
                Error::ComputerOlder
            });
        }
        Ok((
            code.address,
            Pair {
                name,
                secret: code.secret,
            },
        ))
    }

    pub fn consume(slot: &mut Option<Self>, secret: &[u8; 32], now: u64) -> Result<()> {
        let expired = slot.as_ref().is_some_and(|code| now >= code.expires_ms);
        let matches = slot
            .as_ref()
            .is_some_and(|code| bool::from(code.secret.ct_eq(secret)));
        if expired || matches {
            *slot = None;
        }
        if !matches {
            return Err(Error::Unauthorized);
        }
        if expired {
            return Err(Error::Expired);
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
pub struct Pair {
    pub name: String,
    pub secret: [u8; 32],
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Hello {
    pub version: u16,
    pub features: Vec<String>,
    pub cursor: u64,
    pub pair: Option<Pair>,
}

impl Hello {
    pub fn new(cursor: u64, pair: Option<Pair>) -> Self {
        Self {
            version: VERSION,
            features: [
                "events",
                "pictures",
                "once",
                "approval_facts",
                "search",
                "rooms",
                "members",
                "routines",
                "library",
                "voice",
                "voice_stream",
                "viewer",
                "raw_pictures",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            cursor,
            pair,
        }
    }
    pub fn check(&self) -> Result<()> {
        match self.version.cmp(&VERSION) {
            std::cmp::Ordering::Less => Err(Error::PhoneOlder),
            std::cmp::Ordering::Greater => Err(Error::ComputerOlder),
            _ => Ok(()),
        }
    }
}

#[derive(Deserialize, Serialize)]
pub struct Request {
    pub method: String,
    pub params: Value,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct Event {
    pub cursor: u64,
    pub method: String,
    pub params: Value,
}

pub(crate) async fn read<T: DeserializeOwned>(
    rx: &mut (impl AsyncRead + Unpin),
    bound: usize,
) -> Result<T> {
    let size = rx.read_u32().await.map_err(|_| Error::Truncated)? as usize;
    if size > bound {
        return Err(Error::Oversized);
    }
    let mut bytes = vec![0; size];
    rx.read_exact(&mut bytes)
        .await
        .map_err(|_| Error::Truncated)?;
    serde_json::from_slice(&bytes).map_err(|_| Error::Invalid)
}

pub(crate) async fn write(
    tx: &mut (impl AsyncWrite + Unpin),
    value: &impl Serialize,
    bound: usize,
) -> Result<()> {
    let bytes = serde_json::to_vec(value).map_err(|_| Error::Invalid)?;
    if bytes.len() > bound {
        return Err(Error::Oversized);
    }
    tx.write_u32(bytes.len() as u32)
        .await
        .map_err(|_| Error::Offline)?;
    tx.write_all(&bytes).await.map_err(|_| Error::Offline)
}
