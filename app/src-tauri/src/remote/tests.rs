use super::*;
use crate::rpc::RpcError;
use raphael_link::Phone;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::{
    sync::{Notify, Semaphore},
    time::timeout,
};

struct Core {
    document: Mutex<Value>,
    down: AtomicBool,
    reading: Notify,
    disconnected: Notify,
    picture_sent: AtomicBool,
    hold: AtomicBool,
    refuse: AtomicBool,
    held: Notify,
    release: Semaphore,
    writes: Mutex<Vec<Value>>,
}
impl Default for Core {
    fn default() -> Self {
        Self {
            document: Mutex::default(),
            down: AtomicBool::default(),
            reading: Notify::default(),
            disconnected: Notify::default(),
            picture_sent: AtomicBool::default(),
            hold: AtomicBool::default(),
            refuse: AtomicBool::default(),
            held: Notify::default(),
            release: Semaphore::new(0),
            writes: Mutex::default(),
        }
    }
}
impl CoreApi for Core {
    async fn call(&self, method: &str, params: Value) -> std::result::Result<Value, RpcError> {
        if self.down.load(Ordering::Relaxed) {
            return Err(RpcError::unsent("restarting"));
        }
        match method {
            "remote.read" => Ok(self.document.lock().await.clone()),
            "remote.write" => {
                if self.refuse.load(Ordering::Relaxed) {
                    return Err(RpcError::unsent("refused"));
                }
                if self.hold.swap(false, Ordering::Relaxed) {
                    self.held.notify_one();
                    self.release.acquire().await.unwrap().forget();
                }
                self.writes.lock().await.push(params.clone());
                *self.document.lock().await = params;
                Ok(json!({}))
            }
            "remote.call" if params["method"] == "link.closed" => {
                self.disconnected.notify_one();
                Ok(json!({}))
            }
            "remote.call" if params["method"] == "viewer.open" => {
                Ok(json!({"target":"9".repeat(32),"version":1}))
            }
            "remote.call" if params["method"] == "viewer.frame" => {
                if self.picture_sent.swap(true, Ordering::Relaxed) {
                    std::future::pending::<()>().await;
                }
                Ok(
                    json!({"target":"9".repeat(32),"version":1,"seq":1,"mime":"image/jpeg","data":"/9j/2Q=="}),
                )
            }
            "remote.call" if params["method"] == "secrets.save" => Err(RpcError::new(
                -32603,
                params["params"]["value"].as_str().unwrap(),
            )),
            "remote.call" if params["method"] == "members.picture" => {
                self.reading.notify_one();
                std::future::pending().await
            }
            "remote.call" => Ok(json!({"members":[] })),
            _ => panic!("unexpected method"),
        }
    }
}

#[tokio::test]
async fn a_link_kept_from_its_key_starts_once_the_owner_is_asked_again() {
    timeout(Duration::from_secs(15), async {
        let core = Arc::new(Core::default());
        let remote = Arc::new(Remote {
            desk: None,
            core: core.clone(),
            state: Arc::default(),
            stores: Arc::default(),
        });
        let doc = Document {
            enabled: true,
            ..Document::default()
        };
        *core.document.lock().await = serde_json::to_value(doc).unwrap();
        core.down.store(true, Ordering::Relaxed);
        assert!(remote.ready().await.is_err());
        assert!(remote.state.lock().await.endpoint.is_none());
        core.down.store(false, Ordering::Relaxed);
        assert!(starts("keychain.asked_again") && !starts("keychain.refused"));
        remote.ready().await.unwrap();
        assert!(remote.state.lock().await.endpoint.is_some());
        remote.leave().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn disabled_has_no_endpoint_and_removal_closes_every_stream() {
    timeout(Duration::from_secs(15), async {
        let remote = Arc::new(Remote {
            desk: None,
            core: Arc::new(Core::default()),
            state: Arc::default(),
            stores: Arc::default(),
        });
        remote.ready().await.unwrap();
        assert_eq!(
            remote.control("status", "").await.unwrap()["enabled"],
            false
        );
        assert!(remote.state.lock().await.endpoint.is_none());
        remote.control("enable", "").await.unwrap();
        let view = remote.control("pair", "").await.unwrap();
        assert!(view["qr"].as_str().unwrap().contains("<svg"));
        let (address, secret) = {
            let state = remote.state.lock().await;
            let code = state.pairing.code.as_ref().unwrap();
            (code.address.clone(), code.secret)
        };
        let client = raphael_link::bind(SecretKey::generate(), false, true)
            .await
            .unwrap();
        let key = client.id().to_string();
        let denied = Phone::start(client.clone(), address.clone(), None, 0);
        assert!(matches!(denied.connected().await, Err(Error::Unauthorized)));
        drop(denied);
        let wrong = Phone::start(
            client.clone(),
            address.clone(),
            Some(Pair {
                name: "Pocket".into(),
                secret: [0; 32],
            }),
            0,
        );
        assert!(matches!(wrong.connected().await, Err(Error::Unauthorized)));
        drop(wrong);
        let phone = Phone::start(
            client.clone(),
            address.clone(),
            Some(Pair {
                name: "Pocket".into(),
                secret,
            }),
            0,
        );
        while remote.state.lock().await.pairing.pending.is_none() {
            tokio::task::yield_now().await;
        }
        let view = remote.control("status", "").await.unwrap();
        assert!(view.get("qr").is_none());
        assert_eq!(view["pending"]["name"], "Pocket");
        remote.control("allow", &key).await.unwrap();
        let peer = phone.connected().await.unwrap();
        let stranger = raphael_link::bind(SecretKey::generate(), false, true)
            .await
            .unwrap();
        let replay = Phone::start(
            stranger.clone(),
            address.clone(),
            Some(Pair {
                name: "Pocket".into(),
                secret,
            }),
            0,
        );
        assert!(matches!(replay.connected().await, Err(Error::Unauthorized)));
        stranger.close().await;
        assert_eq!(
            phone.request("agent.history.clear", json!({})).await,
            Err(Error::Unauthorized)
        );
        remote.core.down.store(true, Ordering::Relaxed);
        assert_eq!(
            phone.request("members.list", json!({})).await,
            Err(Error::Offline)
        );
        remote.core.down.store(false, Ordering::Relaxed);
        remote.ready().await.unwrap();
        events::core(CORE_RESTARTED, &Value::Null);
        assert_eq!(phone.event().await.unwrap().method, "resync");
        assert_eq!(
            phone.request("members.list", json!({})).await.unwrap(),
            json!({"members":[]})
        );
        assert_eq!(
            phone.connected().await.unwrap().stable_id(),
            peer.stable_id()
        );
        let view = phone
            .request("viewer.open", json!({"member_id":0,"conversation_id":1}))
            .await
            .unwrap();
        let picture = phone.picture().await.unwrap();
        assert_eq!(picture.header["target"], view["target"]);
        assert_eq!(picture.bytes, [255, 216, 255, 217]);
        assert!(picture.header.get("data").is_none());
        for method in ["link.closed", "viewer.frame", "computer.viewer_open"] {
            assert_eq!(
                phone.request(method, json!({})).await,
                Err(Error::Unauthorized)
            );
        }
        let read = phone.request("members.picture", json!({"kind":"avatar","id":1}));
        tokio::pin!(read);
        tokio::select! {_=&mut read=>panic!(),_=remote.core.reading.notified()=>{}}
        remote.control("remove", &key).await.unwrap();
        assert!(read.await.is_err());
        peer.closed().await;
        remote.core.disconnected.notified().await;
        assert!(phone.picture().await.is_none());
        assert_eq!(remote.core.document.lock().await["phones"], json!([]));
        let again = Phone::start(client.clone(), address, None, 0);
        assert!(matches!(again.connected().await, Err(Error::Unauthorized)));
        remote.control("disable", "").await.unwrap();
        remote.control("disable", "").await.unwrap();
        remote.ready().await.unwrap();
        assert!(remote.state.lock().await.endpoint.is_none());
        client.close().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_failed_save_returns_only_an_error_code_and_leaves_no_device_record() {
    let core = Core::default();
    let request = Request {
        method: "secrets.save".into(),
        params: json!({"id":"a".repeat(16),"value":"ferry-card-marker"}),
    };
    allow::check(&request).unwrap();
    assert_eq!(
        requests::forward(&core, &request, "example", 1).await,
        Err(Error::Invalid)
    );
    assert!(core.document.lock().await.is_null());
    assert!(core.writes.lock().await.is_empty());
}

#[test]
fn the_phone_contract_uses_only_valid_requests_and_numeric_event_identifiers() {
    use std::{fs, path::Path};
    let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join("link/contract");
    let mut methods = 0;
    for file in fs::read_dir(directory).unwrap() {
        let path = file.unwrap().path();
        if path.extension().is_none_or(|ext| ext != "json") {
            continue;
        }
        let data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        if let Some(method) = data["method"].as_str() {
            methods += 1;
            for example in
                std::iter::once(&data).chain(data["examples"].as_array().into_iter().flatten())
            {
                assert_eq!(
                    allow::check(&Request {
                        method: method.into(),
                        params: example["params"].clone()
                    }),
                    Ok(()),
                    "{method}"
                );
                let mut params = example["params"].clone();
                params["unexpected"] = json!(true);
                assert_eq!(
                    allow::check(&Request {
                        method: method.into(),
                        params
                    }),
                    Err(Error::Invalid),
                    "{method}"
                );
            }
        } else if path.ends_with("events.json") {
            for event in data.as_array().unwrap() {
                let _: raphael_link::Event = serde_json::from_value(event.clone()).unwrap();
                if let Some(params) = event["params"].as_object() {
                    assert!(params.values().all(Value::is_u64));
                }
            }
        } else {
            assert!(path.ends_with("errors.json"));
            for item in data.as_array().unwrap() {
                assert!(
                    serde_json::from_value::<Result<Value>>(item.clone())
                        .unwrap()
                        .is_err()
                );
            }
        }
    }
    assert_eq!(methods, 76);
}

#[tokio::test]
async fn a_lost_pair_reply_retries_only_with_the_approved_key() {
    timeout(Duration::from_secs(15), async {
        let remote = Arc::new(Remote {
            desk: None,
            core: Arc::new(Core::default()),
            state: Arc::default(),
            stores: Arc::default(),
        });
        remote.control("enable", "").await.unwrap();
        remote.control("pair", "").await.unwrap();
        let (address, secret) = {
            let state = remote.state.lock().await;
            let code = state.pairing.code.as_ref().unwrap();
            (code.address.clone(), code.secret)
        };
        let device = raphael_link::bind(SecretKey::generate(), false, true)
            .await
            .unwrap();
        let request = |client: Endpoint| {
            Phone::start(
                client,
                address.clone(),
                Some(Pair {
                    name: "Pocket".into(),
                    secret,
                }),
                0,
            )
        };
        let first = request(device.clone());
        while remote.state.lock().await.pairing.pending.is_none() {
            tokio::task::yield_now().await
        }
        remote
            .control("allow", &device.id().to_string())
            .await
            .unwrap();
        drop(first);
        let retry = request(device.clone());
        retry.connected().await.unwrap();
        assert_eq!(
            retry.request("members.list", json!({})).await.unwrap(),
            json!({"members":[]})
        );
        let other = raphael_link::bind(SecretKey::generate(), false, true)
            .await
            .unwrap();
        assert!(matches!(
            request(other.clone()).connected().await,
            Err(Error::Unauthorized)
        ));
        assert_eq!(
            remote.control("status", "").await.unwrap()["phones"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        remote.control("disable", "").await.unwrap();
        device.close().await;
        other.close().await;
    })
    .await
    .unwrap();
}

async fn asked_by_a_phone() -> (
    Arc<Remote<Core>>,
    Endpoint,
    Phone,
    impl Fn(Endpoint) -> Phone,
) {
    let remote = Arc::new(Remote {
        desk: None,
        core: Arc::new(Core::default()),
        state: Arc::default(),
        stores: Arc::default(),
    });
    remote.control("enable", "").await.unwrap();
    remote.control("pair", "").await.unwrap();
    let (address, secret) = {
        let state = remote.state.lock().await;
        let code = state.pairing.code.as_ref().unwrap();
        (code.address.clone(), code.secret)
    };
    let dial = move |client: Endpoint| {
        Phone::start(
            client,
            address.clone(),
            Some(Pair {
                name: "Pocket".into(),
                secret,
            }),
            0,
        )
    };
    let device = raphael_link::bind(SecretKey::generate(), false, true)
        .await
        .unwrap();
    let phone = dial(device.clone());
    waits_awake(&remote, true).await;
    (remote, device, phone, dial)
}

async fn waits_awake(remote: &Remote<Core>, awake: bool) {
    while remote
        .state
        .lock()
        .await
        .pairing
        .pending
        .as_ref()
        .is_none_or(|pending| pending.peer.close_reason().is_none() != awake)
    {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test]
async fn a_phone_that_returns_while_its_question_is_open_keeps_that_one_question() {
    timeout(Duration::from_secs(15), async {
        let (remote, device, phone, dial) = asked_by_a_phone().await;
        let shown = remote.control("status", "").await.unwrap();
        phone.background();
        waits_awake(&remote, false).await;
        let other = raphael_link::bind(SecretKey::generate(), false, true)
            .await
            .unwrap();
        assert!(matches!(
            dial(other.clone()).connected().await,
            Err(Error::Unauthorized)
        ));
        phone.resume().await;
        waits_awake(&remote, true).await;
        assert!(matches!(
            dial(other.clone()).connected().await,
            Err(Error::Unauthorized)
        ));
        assert_eq!(remote.control("status", "").await.unwrap(), shown);
        let key = device.id().to_string();
        let view = remote.control("allow", &key).await.unwrap();
        assert!(view.get("pending").is_none());
        phone.connected().await.unwrap();
        assert_eq!(view["phones"].as_array().unwrap().len(), 1);
        assert_eq!(view["phones"][0]["key"], key);
        remote.control("disable", "").await.unwrap();
        device.close().await;
        other.close().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn an_answer_given_while_the_phone_sleeps_holds_when_it_returns() {
    for allowed in [true, false] {
        timeout(Duration::from_secs(15), async {
            let (remote, device, phone, _) = asked_by_a_phone().await;
            phone.background();
            waits_awake(&remote, false).await;
            let answer = if allowed { "allow" } else { "deny" };
            let view = remote
                .control(answer, &device.id().to_string())
                .await
                .unwrap();
            assert!(view.get("pending").is_none());
            assert_eq!(
                view["phones"].as_array().unwrap().len(),
                usize::from(allowed)
            );
            phone.resume().await;
            match phone.connected().await {
                Ok(_) => assert!(allowed),
                Err(error) => assert!(!allowed && error == Error::Unauthorized),
            }
            remote.control("disable", "").await.unwrap();
            device.close().await;
        })
        .await
        .unwrap();
    }
}

#[tokio::test(start_paused = true)]
async fn quitting_does_not_wait_for_a_core_that_never_answers() {
    let remote = Remote {
        desk: None,
        core: Arc::new(Core::default()),
        state: Arc::default(),
        stores: Arc::default(),
    };
    let _reading = remote.state.lock().await;
    timeout(Duration::from_secs(5), remote.leave())
        .await
        .unwrap();
}

#[tokio::test]
async fn a_failed_removal_stops_access_and_keeps_the_device_visible_for_retry() {
    let remote = Arc::new(Remote {
        desk: None,
        core: Arc::new(Core::default()),
        state: Arc::default(),
        stores: Arc::default(),
    });
    let mut document = Document::default();
    document.phones.push(Device {
        key: "one".into(),
        name: "Pocket".into(),
        paired: 1,
        seen: 2,
    });
    remote.save(&document).await.unwrap();
    remote.control("enable", "").await.unwrap();
    remote.core.down.store(true, Ordering::Relaxed);
    assert!(remote.control("remove", "one").await.is_err());
    let view = remote.control("status", "").await.unwrap();
    assert_eq!(view["enabled"], false);
    assert_eq!(view["phones"][0]["key"], "one");
    remote.core.down.store(false, Ordering::Relaxed);
    assert_eq!(
        remote.control("remove", "one").await.unwrap()["phones"],
        json!([])
    );
    assert_eq!(remote.core.document.lock().await["enabled"], false);
}

async fn paired_phone() -> (Arc<Remote<Core>>, Endpoint, raphael_link::EndpointAddr) {
    let device = raphael_link::bind(SecretKey::generate(), false, true)
        .await
        .unwrap();
    let mut document = Document::default();
    document.phones.push(Device {
        key: device.id().to_string(),
        name: "Pocket".into(),
        paired: 1,
        seen: 2,
    });
    let remote = Arc::new(Remote {
        desk: None,
        core: Arc::new(Core::default()),
        state: Arc::default(),
        stores: Arc::default(),
    });
    *remote.core.document.lock().await = json!(document);
    remote.control("enable", "").await.unwrap();
    let address = remote.state.lock().await.endpoint.as_ref().unwrap().addr();
    remote.core.writes.lock().await.clear();
    (remote, device, address)
}

async fn answered(device: &Endpoint, address: &raphael_link::EndpointAddr) -> Phone {
    let phone = Phone::start(device.clone(), address.clone(), None, 0);
    timeout(Duration::from_secs(5), async {
        phone.connected().await.unwrap();
        assert_eq!(
            phone.request("members.list", json!({})).await.unwrap(),
            json!({"members":[]})
        );
    })
    .await
    .expect("a paired phone was not answered");
    phone
}

async fn stored(remote: &Remote<Core>, count: usize) -> Vec<Value> {
    timeout(Duration::from_secs(5), async {
        while remote.core.writes.lock().await.len() < count {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    remote.core.writes.lock().await.clone()
}

#[tokio::test]
async fn a_paired_phone_is_answered_while_its_last_seen_time_is_not_stored_yet() {
    timeout(Duration::from_secs(15), async {
        let (remote, device, address) = paired_phone().await;
        remote.core.hold.store(true, Ordering::Relaxed);
        let phone = answered(&device, &address).await;
        remote.core.held.notified().await;
        assert!(remote.core.writes.lock().await.is_empty());
        remote.core.release.add_permits(1);
        let writes = stored(&remote, 1).await;
        assert!(writes[0]["phones"][0]["seen"].as_u64().unwrap() > 2);
        drop(phone);
        remote.control("disable", "").await.unwrap();
        device.close().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_refused_store_of_the_last_seen_time_never_turns_a_paired_phone_away() {
    timeout(Duration::from_secs(15), async {
        let (remote, device, address) = paired_phone().await;
        remote.core.refuse.store(true, Ordering::Relaxed);
        let phone = answered(&device, &address).await;
        let view = remote.control("status", "").await.unwrap();
        assert_eq!(view["enabled"], true);
        assert_eq!(view["phones"].as_array().unwrap().len(), 1);
        drop(phone);
        remote.core.refuse.store(false, Ordering::Relaxed);
        remote.control("disable", "").await.unwrap();
        device.close().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_late_store_of_the_last_seen_time_never_undoes_the_owners_change() {
    for action in ["remove", "disable"] {
        timeout(Duration::from_secs(15), async {
            let (remote, device, address) = paired_phone().await;
            remote.core.hold.store(true, Ordering::Relaxed);
            let phone = answered(&device, &address).await;
            remote.core.held.notified().await;
            let key = device.id().to_string();
            let change = tokio::spawn({
                let remote = remote.clone();
                async move { remote.control(action, &key).await }
            });
            tokio::time::sleep(Duration::from_millis(100)).await;
            remote.core.release.add_permits(1);
            change.await.unwrap().unwrap();
            stored(&remote, 2).await;
            let document = remote.core.document.lock().await.clone();
            if action == "remove" {
                assert_eq!(document["phones"], json!([]));
            } else {
                assert_eq!(document["enabled"], false);
            }
            drop(phone);
            remote.control("disable", "").await.unwrap();
            device.close().await;
        })
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn reconnects_during_a_held_store_leave_no_pile_of_waiting_stores() {
    timeout(Duration::from_secs(15), async {
        let (remote, device, address) = paired_phone().await;
        remote.core.hold.store(true, Ordering::Relaxed);
        for _ in 0..5 {
            drop(answered(&device, &address).await);
        }
        remote.core.release.add_permits(1);
        assert_eq!(stored(&remote, 1).await.len(), 1);
        remote.control("disable", "").await.unwrap();
        device.close().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_seen_store_that_waits_its_turn_behind_the_owners_change_is_dropped() {
    timeout(Duration::from_secs(15), async {
        let (remote, device, address) = paired_phone().await;
        let turn = remote.stores.writing.clone().lock_owned().await;
        let phone = answered(&device, &address).await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        let key = device.id().to_string();
        let change = tokio::spawn({
            let remote = remote.clone();
            async move { remote.control("remove", &key).await }
        });
        tokio::time::sleep(Duration::from_millis(100)).await;
        drop(turn);
        change.await.unwrap().unwrap();
        let writes = stored(&remote, 1).await;
        assert_eq!(writes.len(), 1);
        assert_eq!(writes[0]["phones"], json!([]));
        drop(phone);
        remote.control("disable", "").await.unwrap();
        device.close().await;
    })
    .await
    .unwrap();
}

#[tokio::test(start_paused = true)]
async fn a_store_given_up_on_still_reaches_the_core_before_a_later_one() {
    let remote = Arc::new(Remote {
        desk: None,
        core: Arc::new(Core::default()),
        state: Arc::default(),
        stores: Arc::default(),
    });
    let older = Document::default();
    let newer = Document {
        enabled: true,
        ..older.clone()
    };
    remote.core.hold.store(true, Ordering::Relaxed);
    assert_eq!(remote.save(&older).await, Err(Error::Offline));
    let later = tokio::spawn({
        let (remote, newer) = (remote.clone(), newer.clone());
        async move { remote.save(&newer).await }
    });
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(remote.core.writes.lock().await.is_empty());
    remote.core.release.add_permits(1);
    later.await.unwrap().unwrap();
    assert_eq!(
        *remote.core.writes.lock().await,
        [json!(older), json!(newer)]
    );
}

#[tokio::test]
async fn the_copied_code_is_the_text_the_picture_holds_and_says_when_it_ends() {
    let remote = Arc::new(Remote {
        desk: None,
        core: Arc::new(Core::default()),
        state: Arc::default(),
        stores: Arc::default(),
    });
    remote.control("enable", "").await.unwrap();
    let before = now();
    let view = remote.control("pair", "").await.unwrap();
    let after = now();
    let state = remote.state.lock().await;
    let code = state.pairing.code.as_ref().unwrap();
    let text = view["code"].as_str().unwrap();
    assert_eq!(text.as_bytes(), serde_json::to_vec(code).unwrap());
    let picture = crate::remote::pairing::picture(text.as_bytes()).unwrap();
    assert_eq!(picture.error_correction_level(), qrcode::EcLevel::Q);
    assert_eq!(
        view["qr"],
        picture.render::<qrcode::render::svg::Color>().build()
    );
    assert_eq!(view["expires"], code.expires_ms);
    assert!((before + 180_000..=after + 180_000).contains(&code.expires_ms));
    drop(state);
    let view = remote.control("cancel", "").await.unwrap();
    assert!(view.get("code").is_none() && view.get("expires").is_none());
    remote.control("disable", "").await.unwrap();
}

#[tokio::test]
async fn a_phone_is_online_only_while_its_newest_connection_lives_and_that_is_never_stored() {
    timeout(Duration::from_secs(15), async {
        let (remote, device, address) = paired_phone().await;
        let online = || async {
            remote.control("status", "").await.unwrap()["phones"][0]["online"] == json!(true)
        };
        let held =
            |remote: Arc<Remote<Core>>| async move { remote.state.lock().await.connections.len() };
        assert!(!online().await);
        let first = answered(&device, &address).await;
        assert!(online().await);
        let old = first.connected().await.unwrap();
        let second_device = raphael_link::bind(
            SecretKey::from_bytes(&device.secret_key().to_bytes()),
            false,
            true,
        )
        .await
        .unwrap();
        let second = answered(&second_device, &address).await;
        old.closed().await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(online().await);
        assert_eq!(held(remote.clone()).await, 1);
        drop(first);
        drop(second);
        second_device.close().await;
        while held(remote.clone()).await != 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert!(!online().await);
        remote.control("disable", "").await.unwrap();
        for write in remote.core.writes.lock().await.iter() {
            assert!(!write.to_string().contains("online"));
        }
        device.close().await;
    })
    .await
    .unwrap();
}
