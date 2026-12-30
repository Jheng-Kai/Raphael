use super::{Remote, devices::Document};
use crate::core_process::{CoreApi, timeout_for};
use raphael_link::{Error, Result};
use serde_json::json;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{
    sync::{Mutex, OwnedMutexGuard},
    task::JoinHandle,
    time::timeout,
};

const WRITE: &str = "remote.write";
const UNTIL_ANSWERED: Duration = Duration::from_secs(30 * 24 * 3600);

#[derive(Default)]
pub(super) struct Stores {
    revision: AtomicU64,
    pub(super) writing: Arc<Mutex<()>>,
    seen_waiting: AtomicBool,
}

fn write<C: CoreApi>(
    core: Arc<C>,
    doc: Document,
    turn: OwnedMutexGuard<()>,
) -> JoinHandle<Result<()>> {
    tokio::spawn(async move {
        let _turn = turn;
        core.call_within(WRITE, json!(doc), UNTIL_ANSWERED)
            .await
            .map(drop)
            .map_err(|_| Error::Offline)
    })
}

impl<C: CoreApi> Remote<C> {
    pub(super) async fn save(&self, doc: &Document) -> Result<()> {
        self.stores.revision.fetch_add(1, Ordering::SeqCst);
        timeout(timeout_for(WRITE), async {
            let turn = self.stores.writing.clone().lock_owned().await;
            write(self.core.clone(), doc.clone(), turn)
                .await
                .map_err(|_| Error::Offline)?
        })
        .await
        .map_err(|_| Error::Offline)?
    }

    pub(super) fn store_seen(&self) {
        if self.stores.seen_waiting.swap(true, Ordering::SeqCst) {
            return;
        }
        let (core, state, stores) = (self.core.clone(), self.state.clone(), self.stores.clone());
        tokio::spawn(async move {
            let (doc, revision) = {
                let state = state.lock().await;
                (
                    state.document.clone(),
                    stores.revision.load(Ordering::SeqCst),
                )
            };
            let turn = stores.writing.clone().lock_owned().await;
            if stores.revision.load(Ordering::SeqCst) == revision
                && let Some(doc) = doc
            {
                let _ = write(core, doc, turn).await;
            }
            stores.seen_waiting.store(false, Ordering::SeqCst);
        });
    }
}
