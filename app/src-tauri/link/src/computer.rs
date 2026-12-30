use super::{Connection, Endpoint, Error, Event, Pair, Request, Result, wire::*};
use iroh::endpoint::{RecvStream, SendStream};
use serde_json::Value;
use std::{
    collections::VecDeque,
    future::Future,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{sync::watch, task::JoinSet, time::timeout};

pub trait Gate: Send + Sync + 'static {
    fn authorize(
        &self,
        peer: &Connection,
        pair: Option<Pair>,
    ) -> impl Future<Output = Result<()>> + Send;
    fn request(
        &self,
        peer: &Connection,
        request: Request,
    ) -> impl Future<Output = Result<Value>> + Send;
}

#[derive(Default)]
pub struct Events {
    history: Mutex<VecDeque<Event>>,
    changed: watch::Sender<u64>,
}

impl Events {
    pub fn publish(&self, method: &str, params: Value) {
        let mut history = self.history.lock().unwrap();
        let cursor = history.back().map_or(1, |event| event.cursor + 1);
        if history.len() == 128 {
            history.pop_front();
        }
        history.push_back(Event {
            cursor,
            method: method.into(),
            params,
        });
        self.changed.send_replace(cursor);
    }
    async fn stream(&self, mut tx: SendStream, mut cursor: u64) -> Result<()> {
        let mut changed = self.changed.subscribe();
        loop {
            let latest = *changed.borrow_and_update();
            let batch = {
                let history = self.history.lock().unwrap();
                if cursor > latest
                    || history
                        .front()
                        .is_some_and(|first| cursor < first.cursor - 1)
                {
                    vec![Event {
                        cursor: latest,
                        method: "resync".into(),
                        params: Value::Null,
                    }]
                } else {
                    history
                        .iter()
                        .filter(|e| e.cursor > cursor)
                        .cloned()
                        .collect()
                }
            };
            for event in batch {
                write(&mut tx, &event, RESPONSE).await?;
                cursor = event.cursor;
            }
            changed.changed().await.map_err(|_| Error::Offline)?;
        }
    }
}

pub async fn serve(endpoint: Endpoint, gate: Arc<impl Gate>, events: Arc<Events>) {
    let mut sessions = JoinSet::new();
    loop {
        tokio::select! {
            Some(_) = sessions.join_next(), if !sessions.is_empty()=>{},
            incoming=endpoint.accept()=>{
                let Some(incoming)=incoming else {break};
                if sessions.len()>=32 {incoming.refuse();continue}
                let (gate,events)=(gate.clone(),events.clone());
                sessions.spawn(async move {
                    if let Ok(Ok(peer))=timeout(Duration::from_secs(10),incoming).await {
                        tokio::select! {
                            _=peer.closed()=>{},
                            _=session(&peer,gate,events)=>peer.close(0u32.into(),b"closed"),
                        }
                    }
                });
            }
        }
    }
}

async fn session(peer: &Connection, gate: Arc<impl Gate>, events: Arc<Events>) -> Result<()> {
    let (mut tx, hello) = timeout(Duration::from_secs(5), async {
        let (tx, mut rx) = peer.accept_bi().await.map_err(|_| Error::Offline)?;
        Ok::<_, Error>((tx, read::<Hello>(&mut rx, HELLO).await?))
    })
    .await
    .map_err(|_| Error::Offline)??;
    let cursor = hello.cursor;
    let granted = match hello.check() {
        Ok(()) => gate.authorize(peer, hello.pair).await,
        Err(error) => Err(error),
    };
    write(&mut tx, &granted.map(|_| Hello::new(cursor, None)), HELLO).await?;
    if granted.is_err() {
        let _ = tx.finish();
        let _ = timeout(Duration::from_secs(2), tx.stopped()).await;
        return granted;
    }
    let mut jobs = JoinSet::new();
    let stream = events.stream(tx, cursor);
    tokio::pin!(stream);
    loop {
        tokio::select! {
            result=&mut stream=>return result,
            Some(_)=jobs.join_next(),if !jobs.is_empty()=>{},
            streams=peer.accept_bi(),if jobs.len()<8=>{
                let (tx,rx)=streams.map_err(|_|Error::Offline)?;
                jobs.spawn(handle(peer.clone(),gate.clone(),tx,rx));
            }
        }
    }
}

async fn handle(peer: Connection, gate: Arc<impl Gate>, mut tx: SendStream, mut rx: RecvStream) {
    let result = match timeout(Duration::from_secs(15), read(&mut rx, REQUEST)).await {
        Ok(Ok(request)) => gate.request(&peer, request).await,
        Ok(Err(error)) => Err(error),
        Err(_) => Err(Error::Offline),
    };
    if write(&mut tx, &result, RESPONSE).await == Err(Error::Oversized) {
        let _ = write(&mut tx, &Err::<Value, _>(Error::Oversized), HELLO).await;
    }
    let _ = tx.finish();
}
