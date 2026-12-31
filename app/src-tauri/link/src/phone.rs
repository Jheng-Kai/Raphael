use super::{
    ALPN, Connection, Endpoint, EndpointAddr, Error, Event, Pair, Picture, Request, Result, wire::*,
};
use serde_json::Value;
use std::time::Duration;
use tokio::{
    sync::{mpsc, watch},
    time::{sleep, timeout},
};

pub struct Phone {
    endpoint: Endpoint,
    state: watch::Sender<bool>,
    current: watch::Receiver<Result<Connection>>,
    events: tokio::sync::Mutex<mpsc::Receiver<Event>>,
    pictures: tokio::sync::Mutex<watch::Receiver<Option<Picture>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Phone {
    pub fn start(
        endpoint: Endpoint,
        address: EndpointAddr,
        pair: Option<Pair>,
        cursor: u64,
    ) -> Self {
        let (state, mut changes) = watch::channel(true);
        let (connected, current) = watch::channel(Err(Error::Offline));
        let (send, events) = mpsc::channel(32);
        let (latest, pictures) = watch::channel(None);
        let local = endpoint.clone();
        let task = tokio::spawn(async move {
            let mut cursor = cursor;
            let mut hello = Hello::new(cursor, pair);
            loop {
                if !*changes.borrow_and_update() {
                    if changes.changed().await.is_err() {
                        break;
                    }
                    continue;
                }
                hello.cursor = cursor;
                let Some(result) = attempt(&mut changes, dial(&local, &address, &hello)).await
                else {
                    continue;
                };
                match result {
                    Ok((connection, mut rx)) => {
                        hello.pair = None;
                        let mut streams = tokio::task::JoinSet::new();
                        streams.spawn(crate::pictures::receive(connection.clone(), latest.clone()));
                        let _ = connected.send_replace(Ok(connection.clone()));
                        loop {
                            tokio::select! {
                                _=connection.closed()=>break,
                                _=async {let _paused=changes.wait_for(|active|!*active).await;}=>break,
                                event=read::<Event>(&mut rx,RESPONSE)=>{
                                    let Ok(event)=event else {break};
                                    let next=event.cursor;
                                    tokio::select! {
                                        _=connection.closed()=>break,
                                        _=async {let _paused=changes.wait_for(|active|!*active).await;}=>break,
                                        result=send.send(event)=>if result.is_err(){return}
                                    }
                                    cursor=next;
                                }
                            }
                        }
                        streams.shutdown().await;
                        latest.send_replace(None);
                        connection.close(0u32.into(), b"paused");
                        let _ = connected.send_replace(Err(Error::Offline));
                    }
                    Err(error) => {
                        if !matches!(error, Error::Offline | Error::Truncated) {
                            let _ = connected.send_replace(Err(error));
                            break;
                        }
                    }
                }
                tokio::select! { _=changes.changed()=>{}, _=sleep(Duration::from_millis(500))=>{} }
            }
        });
        Self {
            endpoint,
            state,
            current,
            events: tokio::sync::Mutex::new(events),
            pictures: tokio::sync::Mutex::new(pictures),
            task,
        }
    }

    pub async fn connected(&self) -> Result<Connection> {
        let mut current = self.current.clone();
        loop {
            match current.borrow_and_update().clone() {
                Ok(ref connection) if connection.close_reason().is_some() => {}
                Err(Error::Offline) => {}
                result => return result,
            }
            current.changed().await.map_err(|_| Error::Offline)?;
        }
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value> {
        let connection = self.current.borrow().clone()?;
        if method == "viewer.open"
            && let Ok(mut pictures) = self.pictures.try_lock()
        {
            pictures.mark_unchanged();
        }
        let (mut tx, mut rx) = connection.open_bi().await.map_err(|_| Error::Offline)?;
        write(
            &mut tx,
            &Request {
                method: method.into(),
                params,
            },
            REQUEST,
        )
        .await?;
        tx.finish().map_err(|_| Error::Offline)?;
        read(&mut rx, RESPONSE).await?
    }

    pub async fn picture(&self) -> Option<Picture> {
        let mut pictures = self.pictures.lock().await;
        pictures.changed().await.ok()?;
        pictures.borrow_and_update().clone()
    }

    pub async fn event(&self) -> Option<Event> {
        self.events.lock().await.recv().await
    }

    pub async fn network_change(&self) {
        self.state.send_modify(|_| {});
        self.endpoint.network_change().await;
    }

    pub fn background(&self) {
        self.state.send_replace(false);
        if let Ok(peer) = &*self.current.borrow() {
            peer.close(0u32.into(), b"paused");
        }
    }
    pub async fn resume(&self) {
        self.state.send_replace(true);
        self.network_change().await;
    }
}

impl Drop for Phone {
    fn drop(&mut self) {
        self.background();
        self.task.abort();
    }
}

async fn attempt<T>(
    changes: &mut watch::Receiver<bool>,
    dial: impl Future<Output = T>,
) -> Option<T> {
    tokio::select! {biased; _=changes.changed()=>None, result=dial=>Some(result)}
}

async fn dial(
    endpoint: &Endpoint,
    address: &EndpointAddr,
    hello: &Hello,
) -> Result<(Connection, iroh::endpoint::RecvStream)> {
    let connection = timeout(
        Duration::from_secs(12),
        endpoint.connect(address.clone(), ALPN),
    )
    .await
    .map_err(|_| Error::Offline)?
    .map_err(|_| Error::Offline)?;
    let (mut tx, mut rx) = connection.open_bi().await.map_err(|_| Error::Offline)?;
    write(&mut tx, hello, HELLO).await?;
    tx.finish().map_err(|_| Error::Offline)?;
    let reply = timeout(
        Duration::from_secs(if hello.pair.is_some() { 185 } else { 10 }),
        read::<Result<Hello>>(&mut rx, HELLO),
    )
    .await
    .map_err(|_| Error::Offline)???;
    reply.check().map_err(|e| {
        if e == Error::PhoneOlder {
            Error::ComputerOlder
        } else {
            Error::PhoneOlder
        }
    })?;
    Ok((connection, rx))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn a_change_cancels_a_hung_attempt_without_waiting_for_its_deadline() {
        let (tx, mut rx) = watch::channel(true);
        let hung = attempt(&mut rx, std::future::pending::<()>());
        tokio::pin!(hung);
        tokio::select! {biased; _=&mut hung=>panic!(), _=tokio::task::yield_now()=>{}}
        tx.send_modify(|_| {});
        assert!(
            timeout(Duration::from_millis(100), hung)
                .await
                .unwrap()
                .is_none()
        );
    }
}
