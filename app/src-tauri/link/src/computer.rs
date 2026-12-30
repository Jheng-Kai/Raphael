use super::{Connection, Endpoint, Error, Event, Pair, Request, Result, wire::*};
use iroh::endpoint::{Incoming, RecvStream, SendStream};
use serde_json::Value;
use std::{
    collections::VecDeque,
    future::Future,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{oneshot, watch},
    task::JoinSet,
    time::timeout,
};

const STRANGERS: usize = 32;
pub(crate) const REQUESTS: usize = 8;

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
    let mut strangers = VecDeque::<oneshot::Sender<()>>::new();
    loop {
        tokio::select! {
            Some(_) = sessions.join_next(), if !sessions.is_empty()=>{},
            incoming=endpoint.accept()=>{
                let Some(incoming)=incoming else {break};
                strangers.retain(|place| !place.is_closed());
                if strangers.len()==STRANGERS {strangers.pop_front();}
                let (place,evicted)=oneshot::channel();
                strangers.push_back(place);
                let (gate,events)=(gate.clone(),events.clone());
                sessions.spawn(async move {
                    let Some((peer,tx,cursor))=admit(incoming,gate.as_ref(),evicted).await else {return};
                    tokio::select! {
                        _=peer.closed()=>{},
                        _=session(&peer,tx,cursor,gate,events)=>peer.close(0u32.into(),b"closed"),
                    }
                });
            }
        }
    }
}

async fn admit(
    incoming: Incoming,
    gate: &impl Gate,
    mut evicted: oneshot::Receiver<()>,
) -> Option<(Connection, SendStream, u64)> {
    let peer = tokio::select! {
        _=&mut evicted=>return None,
        peer=timeout(Duration::from_secs(10),incoming)=>peer.ok()?.ok()?,
    };
    let greeted = tokio::select! {
        _=&mut evicted=>Err(Error::Offline),
        _=peer.closed()=>Err(Error::Offline),
        greeted=greet(&peer,gate)=>greeted,
    };
    if greeted.is_err() {
        peer.close(0u32.into(), b"closed");
    }
    greeted.ok().map(|(tx, cursor)| (peer, tx, cursor))
}

async fn greet(peer: &Connection, gate: &impl Gate) -> Result<(SendStream, u64)> {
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
    timeout(Duration::from_secs(2), async {
        write(&mut tx, &granted.map(|_| Hello::new(cursor, None)), HELLO).await?;
        if granted.is_err() {
            let _ = tx.finish();
            let _ = tx.stopped().await;
        }
        Ok::<_, Error>(())
    })
    .await
    .map_err(|_| Error::Offline)??;
    granted.map(|_| (tx, cursor))
}

async fn session(
    peer: &Connection,
    tx: SendStream,
    cursor: u64,
    gate: Arc<impl Gate>,
    events: Arc<Events>,
) -> Result<()> {
    let mut jobs = JoinSet::new();
    let stream = events.stream(tx, cursor);
    tokio::pin!(stream);
    loop {
        tokio::select! {
            result=&mut stream=>return result,
            Some(_)=jobs.join_next(),if !jobs.is_empty()=>{},
            streams=peer.accept_bi(),if jobs.len()<REQUESTS=>{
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
