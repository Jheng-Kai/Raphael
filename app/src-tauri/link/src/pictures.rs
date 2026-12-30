use crate::{Connection, Error, Result, wire::RESPONSE};
use serde_json::Value;
use std::{future::Future, sync::Arc};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::watch,
};

#[derive(Clone, PartialEq)]
pub struct Picture {
    pub header: Value,
    pub bytes: Vec<u8>,
}

impl Picture {
    async fn write(&self, tx: &mut (impl AsyncWrite + Unpin)) -> Result<()> {
        let header = serde_json::to_vec(&self.header).map_err(|_| Error::Invalid)?;
        if header.len().saturating_add(self.bytes.len()) > RESPONSE {
            return Err(Error::Oversized);
        }
        for part in [&header, &self.bytes] {
            tx.write_u32(part.len() as u32)
                .await
                .map_err(|_| Error::Offline)?;
            tx.write_all(part).await.map_err(|_| Error::Offline)?;
        }
        Ok(())
    }

    async fn read(rx: &mut (impl AsyncRead + Unpin)) -> Result<Self> {
        let header = part(rx, RESPONSE).await?;
        let bytes = part(rx, RESPONSE - header.len()).await?;
        let header = serde_json::from_slice(&header).map_err(|_| Error::Invalid)?;
        Ok(Self { header, bytes })
    }
}

async fn part(rx: &mut (impl AsyncRead + Unpin), remaining: usize) -> Result<Vec<u8>> {
    let length = rx.read_u32().await.map_err(|_| Error::Truncated)? as usize;
    if length > remaining {
        return Err(Error::Oversized);
    }
    if length == 0 {
        return Err(Error::Invalid);
    }
    let mut data = vec![0; length];
    rx.read_exact(&mut data)
        .await
        .map_err(|_| Error::Truncated)?;
    Ok(data)
}

pub async fn send_pictures<F: Future<Output = Option<Picture>>>(
    connection: &Connection,
    mut next: impl FnMut() -> F,
) -> Result<()> {
    let mut tx = connection.open_uni().await.map_err(|_| Error::Offline)?;
    let _ = tx.set_priority(-1);
    let (fresh, mut latest) = watch::channel(None);
    let produce = async {
        while let Some(frame) = next().await {
            fresh.send_replace(Some(Arc::new(frame)));
        }
    };
    let send = async {
        loop {
            latest.changed().await.map_err(|_| Error::Offline)?;
            let Some(frame) = latest.borrow_and_update().clone() else {
                break Ok(());
            };
            frame.write(&mut tx).await?;
        }
    };
    let outcome = tokio::select! {
        _=connection.closed()=>Err(Error::Offline),
        _=produce=>Ok(()),
        result=send=>result,
    };
    let _ = tx.reset(0u32.into());
    outcome
}

pub(crate) async fn receive(connection: Connection, latest: watch::Sender<Option<Picture>>) {
    while let Ok(mut stream) = connection.accept_uni().await {
        while let Ok(frame) = Picture::read(&mut stream).await {
            latest.send_replace(Some(frame));
        }
        latest.send_replace(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn raw_picture_lengths_share_one_bound_and_both_parts_are_required() {
        let picture = Picture {
            header: json!({"seq":1}),
            bytes: vec![255, 216, 0, 255, 217],
        };
        let mut packet = Vec::new();
        picture.write(&mut packet).await.unwrap();
        assert_eq!(&packet[13..17], &5u32.to_be_bytes());
        assert_eq!(&packet[17..], &picture.bytes);
        let copy = Picture::read(&mut &packet[..]).await.unwrap();
        assert_eq!(copy.header, picture.header);
        assert_eq!(copy.bytes, picture.bytes);
        for size in 0..packet.len() {
            assert_eq!(
                Picture::read(&mut &packet[..size]).await.err(),
                Some(Error::Truncated)
            );
        }
        packet[13..17].copy_from_slice(&(RESPONSE as u32).to_be_bytes());
        assert_eq!(
            Picture::read(&mut &packet[..]).await.err(),
            Some(Error::Oversized)
        );
        packet[..4].copy_from_slice(&u32::MAX.to_be_bytes());
        assert_eq!(
            Picture::read(&mut &packet[..]).await.err(),
            Some(Error::Oversized)
        );
    }
}
