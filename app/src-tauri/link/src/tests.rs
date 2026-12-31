use super::*;
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::time::{sleep, timeout};

#[test]
fn publication_contains_only_the_relay() {
    use iroh::TransportAddr::{Ip, Relay};
    let relay = Relay("https://relay.example.com".parse().unwrap());
    let routes = vec![
        Ip("192.0.2.1:42".parse().unwrap()),
        relay.clone(),
        Ip("[2001:db8::1]:43".parse().unwrap()),
    ];
    use iroh::endpoint_info::{EndpointData, EndpointInfo};
    let key = SecretKey::generate();
    let data = EndpointData::new(routes.clone());
    let info =
        EndpointInfo::from_parts(key.public(), data.apply_filter(&publication()).into_owned());
    let packet = info.to_pkarr_signed_packet(&key, 30).unwrap();
    let published = EndpointInfo::from_pkarr_signed_packet(&packet).unwrap();
    assert_eq!(
        published
            .to_endpoint_addr()
            .addrs
            .into_iter()
            .collect::<Vec<_>>(),
        vec![relay]
    );
    assert_eq!(published.to_txt_strings().len(), 1);
    assert!(publication().apply(&vec![routes[0].clone()]).is_empty());
}

#[test]
fn a_secret_expires_and_only_one_matching_presentation_wins() {
    let make = || {
        Some(Code {
            address: EndpointAddr::new(SecretKey::generate().public()),
            format: VERSION,
            expires_ms: 100,
            secret: [5; 32],
        })
    };
    let mut code = make();
    let bytes = serde_json::to_vec(code.as_ref().unwrap()).unwrap();
    assert!(Code::scan(&bytes, "Phone".into()).is_ok());
    assert!(Code::consume(&mut code, &[4; 32], 99).is_err());
    Code::consume(&mut code, &[5; 32], 99).unwrap();
    assert!(Code::consume(&mut code, &[5; 32], 99).is_err());
    code = make();
    assert_eq!(Code::consume(&mut code, &[5; 32], 100), Err(Error::Expired));
    assert!(code.is_none());
}

#[tokio::test]
async fn frame_limits_and_versions() {
    use wire::*;
    let mut hello = Hello::new(0, None);
    assert!(hello.features.iter().any(|name| name == "voice"));
    hello.features.push("future".into());
    assert_eq!(hello.check(), Ok(()));
    assert_eq!(
        read::<Value>(&mut &b"\0\0\x10\x01"[..], HELLO).await,
        Err(Error::Oversized)
    );
    assert_eq!(
        read::<Value>(&mut &b"\0\0\0\x05{}"[..], HELLO).await,
        Err(Error::Truncated)
    );
    let mut hello = Hello::new(0, None);
    hello.version = 0;
    assert_eq!(hello.check(), Err(Error::PhoneOlder));
    hello.version = 2;
    assert_eq!(hello.check(), Err(Error::ComputerOlder));
    assert!(
        serde_json::from_value::<Request>(json!({"method":"list","params":{},"extra":1})).is_ok()
    );
}

struct TestGate {
    allowed: EndpointId,
    peer: Mutex<Option<Connection>>,
    started: tokio::sync::Notify,
    finished: tokio::sync::Notify,
}
impl Gate for TestGate {
    async fn authorize(&self, peer: &Connection, _: Option<Pair>) -> Result<()> {
        if peer.remote_id() != self.allowed {
            return Err(Error::Unauthorized);
        }
        self.peer.lock().unwrap().replace(peer.clone());
        Ok(())
    }
    async fn request(&self, _: &Connection, request: Request) -> Result<Value> {
        if request.method == "slow" {
            struct Cancel<'a>(&'a tokio::sync::Notify);
            impl Drop for Cancel<'_> {
                fn drop(&mut self) {
                    self.0.notify_one();
                }
            }
            let _guard = Cancel(&self.finished);
            self.started.notify_one();
            std::future::pending::<()>().await;
        }
        Ok(request.params)
    }
}

#[tokio::test]
async fn only_known_keys_get_streams_and_removal_cancels_pending_work() {
    timeout(Duration::from_secs(15), async {
        let host = bind(SecretKey::generate(), true, true).await.unwrap();
        let endpoint = bind(SecretKey::generate(), false, true).await.unwrap();
        let gate = Arc::new(TestGate {
            allowed: endpoint.id(),
            peer: Mutex::default(),
            started: Default::default(),
            finished: Default::default(),
        });
        let events = Arc::new(Events::default());
        let server = tokio::spawn(serve(host.clone(), gate.clone(), events.clone()));
        let other = bind(SecretKey::generate(), false, true).await.unwrap();
        let denied = Phone::start(other.clone(), host.addr(), None, 0);
        assert!(matches!(denied.connected().await, Err(Error::Unauthorized)));
        let phone = Phone::start(endpoint.clone(), host.addr(), None, 0);
        let connection = phone.connected().await.unwrap();
        phone.network_change().await;
        assert_eq!(
            connection.stable_id(),
            phone.connected().await.unwrap().stable_id()
        );
        events.publish("agent.turn", json!(1));
        assert_eq!(phone.event().await.unwrap().cursor, 1);
        phone.background();
        connection.closed().await;
        events.publish("members.changed", Value::Null);
        phone.resume().await;
        assert_ne!(
            phone.connected().await.unwrap().stable_id(),
            connection.stable_id()
        );
        assert_eq!(phone.event().await.unwrap().cursor, 2);
        for n in 0..300 {
            events.publish("agent.turn", json!(n));
            tokio::task::yield_now().await;
        }
        let slow = phone.request("slow", Value::Null);
        tokio::pin!(slow);
        tokio::select! {_=&mut slow=>panic!(),_=gate.started.notified()=>{}}
        assert_eq!(phone.request("list", json!(42)).await.unwrap(), 42);
        gate.peer
            .lock()
            .unwrap()
            .take()
            .unwrap()
            .close(0u32.into(), b"removed");
        assert!(slow.await.is_err());
        gate.finished.notified().await;
        host.close().await;
        server.await.unwrap();
        endpoint.close().await;
        other.close().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn strangers_that_never_read_keep_no_place_from_a_paired_phone() {
    timeout(Duration::from_secs(20), async {
        let host = bind(SecretKey::generate(), true, true).await.unwrap();
        let endpoint = bind(SecretKey::generate(), false, true).await.unwrap();
        let hostile = Endpoint::builder(presets::Minimal)
            .transport_config(
                QuicTransportConfig::builder()
                    .stream_receive_window(0u32.into())
                    .build(),
            )
            .relay_mode(RelayMode::Disabled)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0")
            .unwrap()
            .bind()
            .await
            .unwrap();
        let gate = Arc::new(TestGate {
            allowed: endpoint.id(),
            peer: Mutex::default(),
            started: Default::default(),
            finished: Default::default(),
        });
        let server = tokio::spawn(serve(host.clone(), gate, Arc::new(Events::default())));
        let mut held = Vec::new();
        for _ in 0..40 {
            let peer = hostile.connect(host.addr(), ALPN).await.unwrap();
            let (mut tx, rx) = peer.open_bi().await.unwrap();
            wire::write(&mut tx, &wire::Hello::new(0, None), wire::HELLO)
                .await
                .unwrap();
            held.push((peer, tx, rx));
        }
        let (last, ..) = held.last().unwrap();
        let brief = Duration::from_millis(200);
        assert!(timeout(brief, last.open_uni()).await.is_err());
        let mut streams = Vec::new();
        while let Ok(stream) = timeout(brief, last.open_bi()).await {
            streams.push(stream.unwrap());
        }
        assert_eq!(streams.len(), computer::REQUESTS);
        assert_eq!(last.max_datagram_size(), None);
        let phone = Phone::start(endpoint.clone(), host.addr(), None, 0);
        timeout(Duration::from_secs(5), phone.connected())
            .await
            .unwrap()
            .unwrap();
        for (peer, ..) in &held {
            peer.closed().await;
        }
        for n in 0..30 {
            assert_eq!(phone.request("list", json!(n)).await.unwrap(), n);
        }
        let large = json!("a".repeat(1_398_104));
        assert_eq!(phone.request("list", large.clone()).await.unwrap(), large);
        host.close().await;
        server.await.unwrap();
        endpoint.close().await;
        hostile.close().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_dead_direct_path_falls_back_to_the_relay_in_the_same_session() {
    timeout(Duration::from_secs(20), async {
        let (map, _, _server) = iroh::test_utils::run_relay_server_with(false)
            .await
            .unwrap();
        let build = |ip: &str, computer| {
            Endpoint::builder(presets::Minimal)
                .transport_config(transport(computer))
                .clear_ip_transports()
                .bind_addr(ip)
                .unwrap()
                .relay_mode(RelayMode::Custom(map.clone()))
                .ca_tls_config(iroh::tls::CaTlsConfig::insecure_skip_verify())
        };
        let host = build("127.0.0.1:0", true).alpns(vec![ALPN.to_vec()]).bind().await.unwrap();
        let client = build("[::1]:0", false).bind().await.unwrap();
        host.online().await;
        client.online().await;
        let gate = Arc::new(TestGate {
            allowed: client.id(),
            peer: Mutex::default(),
            started: Default::default(),
            finished: Default::default(),
        });
        let server = tokio::spawn(serve(host.clone(), gate, Arc::new(Events::default())));
        let proxy = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let other = tokio::net::UdpSocket::bind("[::1]:0").await.unwrap();
        let forwarded = other.local_addr().unwrap();
        let destination = host.bound_sockets()[0];
        let origin = client.bound_sockets()[0];
        let forward = tokio::spawn(async move {
            let mut incoming = vec![0; 65536];
            let mut outgoing = vec![0; 65536];
            loop {
                tokio::select! {
                    Ok(n) = proxy.recv(&mut incoming) => { other.send_to(&incoming[..n], origin).await.unwrap(); }
                    Ok(n) = other.recv(&mut outgoing) => { proxy.send_to(&outgoing[..n], destination).await.unwrap(); }
                }
            }
        });
        let address = EndpointAddr::new(host.id())
            .with_ip_addr(forwarded)
            .with_relay_url(host.addr().relay_urls().next().unwrap().clone());
        let phone = Phone::start(client.clone(), address, None, 0);
        let peer = phone.connected().await.unwrap();
        let mut paths = peer.paths_stream();
        paths
            .wait_any(|path| path.is_ip() && path.is_selected())
            .await
            .unwrap();
        paths.wait_any(|path| path.is_relay()).await.unwrap();
        assert_eq!(peer.paths().iter().find(|p| p.is_selected()).unwrap().remote_addr(), &iroh::TransportAddr::Ip(forwarded));
        forward.abort();
        let start = std::time::Instant::now();
        timeout(Duration::from_secs(6), async {
            assert_eq!(phone.request("list", json!(6)).await.unwrap(), 6);
            paths.wait_any(|p| p.is_relay() && p.is_selected()).await.unwrap();
        }).await.unwrap();
        println!("Relay took over in {:?}",start.elapsed());
        assert_eq!(phone.request("list", json!(7)).await.unwrap(), 7);
        client.close().await;
        host.close().await;
        server.await.unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_slow_picture_reader_keeps_the_latest_frame_without_delaying_requests() {
    timeout(Duration::from_secs(15), async {
        let host = bind(SecretKey::generate(), true, true).await.unwrap();
        let client = bind(SecretKey::generate(), false, true).await.unwrap();
        let gate = Arc::new(TestGate {
            allowed: client.id(),
            peer: Mutex::default(),
            started: Default::default(),
            finished: Default::default(),
        });
        let events = Arc::new(Events::default());
        let server = tokio::spawn(serve(host.clone(), gate.clone(), events.clone()));
        let phone = Phone::start(client.clone(), host.addr(), None, 0);
        let connection = phone.connected().await.unwrap();
        let peer = gate.peer.lock().unwrap().clone().unwrap();
        let (frames, mut receive) = tokio::sync::mpsc::channel(1);
        let stream = tokio::spawn(async move {
            let mut seq = 0;
            let _ = send_pictures(&peer, || {
                seq += 1;
                let next = seq;
                let frames = frames.clone();
                async move {
                    if next > 12 {
                        return std::future::pending().await;
                    }
                    frames.send(next).await.unwrap();
                    tokio::task::yield_now().await;
                    Some(Picture {
                        header: json!({"seq":next}),
                        bytes: vec![next; 120000],
                    })
                }
            })
            .await;
        });
        assert_eq!(receive.recv().await, Some(1));
        events.publish("agent.turn", json!(7));
        assert_eq!(phone.request("list", json!(42)).await.unwrap(), 42);
        assert_eq!(phone.event().await.unwrap().params, 7);
        while receive.recv().await.unwrap() < 12 {}
        loop {
            let frame = phone.picture().await.unwrap();
            if frame.header["seq"] == 12 {
                assert_eq!(frame.bytes, vec![12; 120000]);
                break;
            }
        }
        phone.background();
        connection.closed().await;
        stream.await.unwrap();
        assert!(phone.picture().await.is_none());
        client.close().await;
        host.close().await;
        server.await.unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_view_opened_again_waits_for_its_own_picture() {
    timeout(Duration::from_secs(15), async {
        let host = bind(SecretKey::generate(), true, true).await.unwrap();
        let client = bind(SecretKey::generate(), false, true).await.unwrap();
        let gate = Arc::new(TestGate {
            allowed: client.id(),
            peer: Mutex::default(),
            started: Default::default(),
            finished: Default::default(),
        });
        let server = tokio::spawn(serve(
            host.clone(),
            gate.clone(),
            Arc::new(Events::default()),
        ));
        let phone = Phone::start(client.clone(), host.addr(), None, 0);
        phone.connected().await.unwrap();
        let peer = gate.peer.lock().unwrap().clone().unwrap();
        for seq in 1..3 {
            phone.request("viewer.open", json!(0)).await.unwrap();
            let mut frames = vec![Picture {
                header: json!({"seq":seq}),
                bytes: vec![255; 8],
            }];
            let (sent, picture) = tokio::join!(
                async {
                    sleep(Duration::from_millis(200)).await;
                    send_pictures(&peer, || {
                        let frame = frames.pop();
                        async move {
                            if frame.is_none() {
                                sleep(Duration::from_millis(200)).await;
                            }
                            frame
                        }
                    })
                    .await
                },
                phone.picture()
            );
            sent.unwrap();
            assert_eq!(picture.unwrap().header["seq"], seq);
            sleep(Duration::from_millis(200)).await;
        }
        phone.background();
        client.close().await;
        host.close().await;
        server.await.unwrap();
    })
    .await
    .unwrap();
}
