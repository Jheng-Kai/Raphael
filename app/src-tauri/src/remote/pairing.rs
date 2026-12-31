use raphael_link::{Code, Connection, EndpointAddr, Error, Pair, Result, SecretKey, VERSION};
use serde_json::{Value, json};
use tokio::sync::oneshot;

#[derive(Default)]
pub(super) struct Pairing {
    pub code: Option<Code>,
    pub pending: Option<Pending>,
}

pub(super) struct Pending {
    pub peer: Connection,
    pub name: String,
    pub answer: oneshot::Sender<bool>,
}

impl Pairing {
    pub fn issue(address: EndpointAddr, now: u64) -> Self {
        Self {
            code: Some(Code {
                format: VERSION,
                address,
                secret: SecretKey::generate().to_bytes(),
                expires_ms: now + 180_000,
            }),
            pending: None,
        }
    }

    pub fn present(
        &mut self,
        peer: &Connection,
        pair: Pair,
        now: u64,
    ) -> Result<oneshot::Receiver<bool>> {
        let name = pair.name.trim();
        if name.is_empty()
            || name.chars().count() > 64
            || name.chars().any(|ch| {
                ch.is_control() || matches!(ch,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
            })
        {
            return Err(Error::Invalid);
        }
        let (answer, wait) = oneshot::channel();
        if let Some(pending) = &mut self.pending
            && pending.peer.remote_id() == peer.remote_id()
        {
            pending.peer = peer.clone();
            pending.answer = answer;
            return Ok(wait);
        }
        Code::consume(&mut self.code, &pair.secret, now)?;
        self.pending = Some(Pending {
            peer: peer.clone(),
            name: name.to_owned(),
            answer,
        });
        Ok(wait)
    }

    pub fn show(&self, view: &mut Value) -> Result<()> {
        if let Some(code) = &self.code {
            let bytes = serde_json::to_vec(code).map_err(|_| Error::Invalid)?;
            let qr = picture(&bytes)?;
            view["qr"] = Value::String(qr.render::<qrcode::render::svg::Color>().build());
            view["code"] = Value::String(String::from_utf8(bytes).map_err(|_| Error::Invalid)?);
            view["expires"] = json!(code.expires_ms);
        }
        if let Some(pending) = &self.pending {
            view["pending"] =
                json!({"name":pending.name,"key":pending.peer.remote_id().to_string()});
        }
        Ok(())
    }
}

pub(super) fn picture(code: &[u8]) -> Result<qrcode::QrCode> {
    qrcode::QrCode::with_error_correction_level(code, qrcode::EcLevel::Q)
        .map_err(|_| Error::Invalid)
}
