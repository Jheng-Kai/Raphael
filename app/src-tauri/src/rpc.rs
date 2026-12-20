use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{broadcast, oneshot};

pub const CORE_EXITED: i64 = -32000;
pub const TIMEOUT: i64 = -32001;

pub(crate) const NOTIFICATION_BACKLOG: usize = 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    #[serde(default)]
    pub data: Option<Value>,
}

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            data: None,
        }
    }

    pub fn unsent(message: impl Into<String>) -> Self {
        Self {
            data: Some(json!({"admitted": false})),
            ..Self::new(CORE_EXITED, message)
        }
    }

    pub fn not_admitted(&self) -> bool {
        self.data
            .as_ref()
            .and_then(|data| data.get("admitted"))
            .and_then(Value::as_bool)
            == Some(false)
    }
}

impl fmt::Display for RpcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for RpcError {}

#[derive(Debug, Clone)]
pub struct Notification {
    pub method: String,
    pub params: Value,
}

#[derive(Clone)]
struct QueuedNotification {
    generation: Option<u64>,
    notification: Notification,
}

pub struct Notifications {
    generation: Arc<AtomicU64>,
    queue: broadcast::Receiver<QueuedNotification>,
    replay: Option<QueuedNotification>,
}

impl Notifications {
    pub fn replay(&mut self, generation: Option<u64>, notification: Notification) {
        self.replay = Some(QueuedNotification {
            generation,
            notification,
        });
    }

    fn current(&self, item: QueuedNotification) -> Option<Notification> {
        item.generation
            .is_none_or(|generation| generation == self.generation.load(Ordering::Acquire))
            .then_some(item.notification)
    }

    pub async fn recv(&mut self) -> Result<Notification, broadcast::error::RecvError> {
        loop {
            let item = match self.replay.take() {
                Some(item) => item,
                None => self.queue.recv().await?,
            };
            if let Some(notification) = self.current(item) {
                return Ok(notification);
            }
        }
    }

    #[cfg(test)]
    pub fn try_recv(&mut self) -> Result<Notification, broadcast::error::TryRecvError> {
        loop {
            let item = match self.replay.take() {
                Some(item) => item,
                None => self.queue.try_recv()?,
            };
            if let Some(notification) = self.current(item) {
                return Ok(notification);
            }
        }
    }
}

#[derive(Debug, Clone)]
pub enum Incoming {
    Response {
        id: u64,
        result: Result<Value, RpcError>,
    },
    Notification(Notification),
}

pub fn parse_line(line: &str) -> Option<Incoming> {
    let Value::Object(mut message) = serde_json::from_str::<Value>(line).ok()? else {
        return None;
    };
    if message.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return None;
    }

    if let Some(method) = message.remove("method") {
        if message.contains_key("id") {
            return None;
        }
        let Value::String(method) = method else {
            return None;
        };
        let params = message.remove("params").unwrap_or(Value::Null);
        return Some(Incoming::Notification(Notification { method, params }));
    }

    let id = message.remove("id")?.as_u64()?;
    if let Some(error) = message.remove("error") {
        let error = serde_json::from_value(error).ok()?;
        return Some(Incoming::Response {
            id,
            result: Err(error),
        });
    }
    let result = message.remove("result")?;
    Some(Incoming::Response {
        id,
        result: Ok(result),
    })
}

pub trait CoreApi: Send + Sync + 'static {
    fn call(
        &self,
        method: &str,
        params: Value,
    ) -> impl Future<Output = Result<Value, RpcError>> + Send;

    fn call_within(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> impl Future<Output = Result<Value, RpcError>> + Send {
        let _ = timeout;
        self.call(method, params)
    }
}

type Reply = Result<Value, RpcError>;

pub struct RpcClient {
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, oneshot::Sender<Reply>>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    generation: Arc<AtomicU64>,
    notifications: broadcast::Sender<QueuedNotification>,
}

impl Default for RpcClient {
    fn default() -> Self {
        Self::new()
    }
}

impl RpcClient {
    pub fn new() -> Self {
        Self {
            next_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            writer: Mutex::new(None),
            generation: Arc::new(AtomicU64::new(0)),
            notifications: broadcast::channel(NOTIFICATION_BACKLOG).0,
        }
    }

    pub fn set_writer(&self, writer: Option<Box<dyn Write + Send>>) {
        let old = std::mem::replace(&mut *lock(&self.writer), writer);
        drop(old);
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    pub fn advance_generation(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::AcqRel) + 1
    }

    #[cfg(test)]
    pub async fn call(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, RpcError> {
        self.call_for(self.generation(), method, params, timeout)
            .await
    }

    pub async fn call_for(
        &self,
        generation: u64,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, RpcError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (reply_tx, reply_rx) = oneshot::channel();
        lock(&self.pending).insert(id, reply_tx);
        let _registration = Registration { client: self, id };

        self.send(generation, id, method, params)?;

        match tokio::time::timeout(timeout, reply_rx).await {
            Ok(Ok(reply)) => reply,
            Ok(Err(_)) => Err(RpcError::new(
                CORE_EXITED,
                format!("the core never answered {method}"),
            )),
            Err(_) => Err(RpcError::new(
                TIMEOUT,
                format!("{method} got no answer within {timeout:?}"),
            )),
        }
    }

    fn send(&self, generation: u64, id: u64, method: &str, params: Value) -> Result<(), RpcError> {
        let mut request = json!({ "jsonrpc": "2.0", "id": id, "method": method });
        if !params.is_null() {
            request["params"] = params;
        }
        let mut line = request.to_string();
        line.push('\n');

        let mut writer = lock(&self.writer);
        if generation != self.generation() {
            return Err(RpcError::unsent("the core was replaced"));
        }
        let Some(writer) = writer.as_mut() else {
            return Err(RpcError::unsent("the core is not running"));
        };
        writer
            .write_all(line.as_bytes())
            .and_then(|()| writer.flush())
            .map_err(|err| {
                RpcError::new(
                    CORE_EXITED,
                    format!("could not send {method} to the core: {err}"),
                )
            })
    }

    #[cfg(test)]
    pub fn handle_line(&self, line: &str) {
        let generation = self.generation();
        if let Some(notification) = self.handle_line_for(generation, line) {
            self.notify_for(generation, notification);
        }
    }

    pub fn handle_line_for(&self, generation: u64, line: &str) -> Option<Notification> {
        let line = line.trim();
        if line.is_empty() || generation != self.generation() {
            return None;
        }
        match parse_line(line) {
            Some(Incoming::Response { id, result }) => {
                let waiting = lock(&self.pending).remove(&id);
                match waiting {
                    Some(reply) => drop(reply.send(result)),
                    None => log::debug!("ignoring the reply to call {id}: nobody is waiting"),
                }
            }
            Some(Incoming::Notification(notification)) => return Some(notification),
            None => log::warn!(
                "ignoring a line from the core that is not a JSON-RPC reply or notification ({})",
                unreadable(line)
            ),
        }
        None
    }

    pub fn fail_all(&self, err: RpcError) {
        let waiting: Vec<_> = lock(&self.pending).drain().collect();
        for (_, reply) in waiting {
            drop(reply.send(Err(err.clone())));
        }
    }

    pub fn subscribe(&self) -> Notifications {
        Notifications {
            generation: self.generation.clone(),
            queue: self.notifications.subscribe(),
            replay: None,
        }
    }

    pub fn notify_local(&self, notification: Notification) {
        drop(self.notifications.send(QueuedNotification {
            generation: None,
            notification,
        }));
    }

    pub fn notify_for(&self, generation: u64, notification: Notification) {
        drop(self.notifications.send(QueuedNotification {
            generation: Some(generation),
            notification,
        }));
    }
}

struct Registration<'a> {
    client: &'a RpcClient,
    id: u64,
}

impl Drop for Registration<'_> {
    fn drop(&mut self) {
        lock(&self.client.pending).remove(&self.id);
    }
}

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn unreadable(line: &str) -> String {
    format!("{} characters", line.chars().count())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::io;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    type Lines = Arc<Mutex<Vec<String>>>;

    struct CaptureWriter {
        partial: Vec<u8>,
        lines: Lines,
    }

    impl io::Write for CaptureWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.partial.extend_from_slice(buf);
            while let Some(end) = self.partial.iter().position(|&b| b == b'\n') {
                let line: Vec<u8> = self.partial.drain(..=end).collect();
                let line = String::from_utf8(line).expect("requests are UTF-8");
                self.lines.lock().unwrap().push(line.trim_end().to_owned());
            }
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn capture_writer() -> (CaptureWriter, Lines) {
        let lines = Lines::default();
        let writer = CaptureWriter {
            partial: Vec::new(),
            lines: lines.clone(),
        };
        (writer, lines)
    }

    struct BrokenWriter;

    impl io::Write for BrokenWriter {
        fn write(&mut self, _: &[u8]) -> io::Result<usize> {
            Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "the pipe is closed",
            ))
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    async fn wait_for_requests(lines: &Lines, count: usize) -> Vec<Value> {
        for _ in 0..400 {
            {
                let lines = lines.lock().unwrap();
                if lines.len() >= count {
                    return lines
                        .iter()
                        .map(|line| serde_json::from_str(line).expect("a request is JSON"))
                        .collect();
                }
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("the client wrote fewer than {count} request lines");
    }

    async fn wait_for_request_id(lines: &Lines) -> u64 {
        wait_for_requests(lines, 1).await[0]["id"]
            .as_u64()
            .expect("a request has a numeric id")
    }

    fn pending(rpc: &RpcClient) -> usize {
        rpc.pending.lock().unwrap().len()
    }

    fn client_with_capture() -> (Arc<RpcClient>, Lines) {
        let rpc = Arc::new(RpcClient::new());
        let (writer, lines) = capture_writer();
        rpc.set_writer(Some(Box::new(writer)));
        (rpc, lines)
    }

    #[test]
    fn parses_result_error_and_notification() {
        assert!(matches!(
            parse_line(r#"{"jsonrpc":"2.0","id":3,"result":{"ok":true}}"#),
            Some(Incoming::Response {
                id: 3,
                result: Ok(_)
            })
        ));
        assert!(matches!(
            parse_line(r#"{"jsonrpc":"2.0","id":4,"error":{"code":1004,"message":"no mic"}}"#),
            Some(Incoming::Response {
                id: 4,
                result: Err(RpcError { code: 1004, .. })
            })
        ));
        assert!(matches!(
            parse_line(r#"{"jsonrpc":"2.0","method":"audio.level","params":{"level":0.4}}"#),
            Some(Incoming::Notification(_))
        ));
        assert!(parse_line("not json").is_none());
    }

    #[test]
    fn a_null_result_is_still_a_result() {
        let parsed = parse_line(r#"{"jsonrpc":"2.0","id":5,"result":null}"#);
        assert!(matches!(
            parsed,
            Some(Incoming::Response {
                id: 5,
                result: Ok(Value::Null)
            })
        ));
    }

    #[test]
    fn keeps_error_data_and_notification_params() {
        let Some(Incoming::Response {
            result: Err(err), ..
        }) = parse_line(
            r#"{"jsonrpc":"2.0","id":6,"error":{"code":1002,"message":"over budget","data":{"spent":10.5}}}"#,
        )
        else {
            panic!("expected an error response");
        };
        assert_eq!(err.message, "over budget");
        assert_eq!(err.data, Some(json!({"spent": 10.5})));

        let Some(Incoming::Notification(n)) = parse_line(
            r#"{"jsonrpc":"2.0","method":"models.progress","params":{"name":"qwen3-asr","done":1,"total":4}}"#,
        ) else {
            panic!("expected a notification");
        };
        assert_eq!(n.method, "models.progress");
        assert_eq!(
            n.params,
            json!({"name": "qwen3-asr", "done": 1, "total": 4})
        );

        let Some(Incoming::Notification(n)) =
            parse_line(r#"{"jsonrpc":"2.0","method":"core.ready"}"#)
        else {
            panic!("expected a notification");
        };
        assert_eq!(n.params, Value::Null);
    }

    #[test]
    fn rejects_lines_that_are_not_replies_or_notifications() {
        for line in [
            "",
            "   ",
            "[1,2,3]",
            "42",
            r#"{"hello":"world"}"#,
            r#"{"id":1,"result":{}}"#,
            r#"{"jsonrpc":"1.0","id":1,"result":{}}"#,
            r#"{"jsonrpc":"2.0","id":1}"#,
            r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}"#,
            r#"{"jsonrpc":"2.0","id":"abc","result":{}}"#,
            r#"{"jsonrpc":"2.0","id":-1,"result":{}}"#,
            r#"{"jsonrpc":"2.0","id":1.5,"result":{}}"#,
            r#"{"jsonrpc":"2.0","id":1,"error":{"message":"oops"}}"#,
            r#"{"jsonrpc":"2.0","id":7,"method":"audio.level","params":{}}"#,
            r#"{"jsonrpc":"2.0","method":42}"#,
        ] {
            assert!(parse_line(line).is_none(), "should be rejected: {line}");
        }
    }

    #[test]
    fn rpc_error_reads_as_code_and_message() {
        let err = RpcError::new(1004, "no mic");
        assert_eq!(err.to_string(), "[1004] no mic");
        let _: &dyn std::error::Error = &err;
        let parsed: RpcError = serde_json::from_str(r#"{"code":1,"message":"x"}"#).unwrap();
        assert_eq!(parsed, RpcError::new(1, "x"));
    }

    #[tokio::test]
    async fn call_resolves_with_matching_response() {
        let rpc = Arc::new(RpcClient::new());
        let (writer, lines) = capture_writer();
        rpc.set_writer(Some(Box::new(writer)));
        let r2 = rpc.clone();
        let call = tokio::spawn(async move {
            r2.call("core.hello", json!({}), Duration::from_secs(1))
                .await
        });
        let id = wait_for_request_id(&lines).await;
        rpc.handle_line(&format!(
            r#"{{"jsonrpc":"2.0","id":{id},"result":{{"protocol":1}}}}"#
        ));
        assert_eq!(call.await.unwrap().unwrap(), json!({"protocol": 1}));
        assert_eq!(pending(&rpc), 0);
    }

    #[tokio::test]
    async fn call_writes_one_json_rpc_request_per_line() {
        let (rpc, lines) = client_with_capture();
        let r2 = rpc.clone();
        let call = tokio::spawn(async move {
            r2.call(
                "audio.set_device",
                json!({"name": "麥克風"}),
                Duration::from_secs(1),
            )
            .await
        });
        let request = wait_for_requests(&lines, 1).await.remove(0);
        assert_eq!(request["jsonrpc"], "2.0");
        assert_eq!(request["method"], "audio.set_device");
        assert_eq!(request["params"], json!({"name": "麥克風"}));
        let id = request["id"].as_u64().expect("a numeric id");
        rpc.handle_line(&format!(r#"{{"jsonrpc":"2.0","id":{id},"result":{{}}}}"#));
        call.await.unwrap().unwrap();

        let r2 = rpc.clone();
        let call = tokio::spawn(async move {
            r2.call("core.hello", Value::Null, Duration::from_secs(1))
                .await
        });
        let request = wait_for_requests(&lines, 2).await.remove(1);
        assert_eq!(request["method"], "core.hello");
        assert!(request.get("params").is_none());
        assert_ne!(
            request["id"].as_u64().unwrap(),
            id,
            "every call gets its own id"
        );
        call.abort();
    }

    #[tokio::test]
    async fn call_returns_the_error_of_an_error_response() {
        let (rpc, lines) = client_with_capture();
        let r2 = rpc.clone();
        let call = tokio::spawn(async move {
            r2.call("dictation.start", json!({}), Duration::from_secs(1))
                .await
        });
        let id = wait_for_request_id(&lines).await;
        rpc.handle_line(&format!(
            r#"{{"jsonrpc":"2.0","id":{id},"error":{{"code":1004,"message":"no mic"}}}}"#
        ));
        assert_eq!(
            call.await.unwrap().unwrap_err(),
            RpcError::new(1004, "no mic")
        );
        assert_eq!(pending(&rpc), 0);
    }

    #[tokio::test]
    async fn responses_may_arrive_out_of_order() {
        let (rpc, lines) = client_with_capture();
        let r1 = rpc.clone();
        let first = tokio::spawn(async move {
            r1.call("history.list", json!({}), Duration::from_secs(5))
                .await
        });
        wait_for_requests(&lines, 1).await;
        let r2 = rpc.clone();
        let second = tokio::spawn(async move {
            r2.call("history.latest", json!({}), Duration::from_secs(5))
                .await
        });
        let requests = wait_for_requests(&lines, 2).await;
        let id_of = |method: &str| {
            requests
                .iter()
                .find(|request| request["method"] == method)
                .and_then(|request| request["id"].as_u64())
                .expect("the request was written")
        };
        rpc.handle_line(&format!(
            r#"{{"jsonrpc":"2.0","id":{},"result":"latest"}}"#,
            id_of("history.latest")
        ));
        rpc.handle_line(&format!(
            r#"{{"jsonrpc":"2.0","id":{},"result":"list"}}"#,
            id_of("history.list")
        ));
        assert_eq!(first.await.unwrap().unwrap(), json!("list"));
        assert_eq!(second.await.unwrap().unwrap(), json!("latest"));
    }

    #[tokio::test]
    async fn fail_all_and_timeout() {
        let (rpc, lines) = client_with_capture();

        let (r1, r2) = (rpc.clone(), rpc.clone());
        let stop = tokio::spawn(async move {
            r1.call("dictation.stop", json!({}), Duration::from_secs(5))
                .await
        });
        let hello = tokio::spawn(async move {
            r2.call("core.hello", json!({}), Duration::from_secs(5))
                .await
        });
        wait_for_requests(&lines, 2).await;
        assert_eq!(pending(&rpc), 2);
        rpc.fail_all(RpcError::new(CORE_EXITED, "the core exited"));
        for call in [stop, hello] {
            let err = call.await.unwrap().unwrap_err();
            assert_eq!(err.code, CORE_EXITED);
            assert_eq!(err.message, "the core exited");
        }
        assert_eq!(pending(&rpc), 0);

        let started = std::time::Instant::now();
        let err = rpc
            .call(
                "status.check_openrouter",
                json!({}),
                Duration::from_millis(50),
            )
            .await
            .unwrap_err();
        assert_eq!(err.code, TIMEOUT);
        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(pending(&rpc), 0);
    }

    #[tokio::test]
    async fn a_late_reply_is_ignored() {
        let (rpc, lines) = client_with_capture();
        let err = rpc
            .call("core.hello", json!({}), Duration::from_millis(30))
            .await
            .unwrap_err();
        assert_eq!(err.code, TIMEOUT);
        let late_id = wait_for_request_id(&lines).await;

        rpc.handle_line(&format!(
            r#"{{"jsonrpc":"2.0","id":{late_id},"result":{{"protocol":1}}}}"#
        ));
        assert_eq!(pending(&rpc), 0);

        let r2 = rpc.clone();
        let next = tokio::spawn(async move {
            r2.call("core.hello", json!({}), Duration::from_secs(1))
                .await
        });
        let requests = wait_for_requests(&lines, 2).await;
        let next_id = requests[1]["id"].as_u64().unwrap();
        assert_ne!(next_id, late_id);
        rpc.handle_line(&format!(
            r#"{{"jsonrpc":"2.0","id":{next_id},"result":"fresh"}}"#
        ));
        assert_eq!(next.await.unwrap().unwrap(), json!("fresh"));
    }

    #[tokio::test]
    async fn a_call_that_is_dropped_leaves_nothing_pending() {
        let (rpc, lines) = client_with_capture();
        let r2 = rpc.clone();
        let call = tokio::spawn(async move {
            r2.call("dictation.stop", json!({}), Duration::from_secs(30))
                .await
        });
        wait_for_requests(&lines, 1).await;
        assert_eq!(pending(&rpc), 1);
        call.abort();
        assert!(call.await.unwrap_err().is_cancelled());
        assert_eq!(pending(&rpc), 0);
    }

    #[tokio::test]
    async fn without_a_writer_a_call_fails_at_once() {
        let rpc = RpcClient::new();
        let outcome = tokio::time::timeout(
            Duration::from_secs(1),
            rpc.call("core.hello", json!({}), Duration::from_secs(30)),
        )
        .await
        .expect("a call with no core to talk to must not wait");
        assert_eq!(outcome.unwrap_err().code, CORE_EXITED);
        assert_eq!(pending(&rpc), 0);
    }

    #[tokio::test]
    async fn a_broken_pipe_fails_the_call_with_core_exited() {
        let rpc = RpcClient::new();
        rpc.set_writer(Some(Box::new(BrokenWriter)));
        let outcome = tokio::time::timeout(
            Duration::from_secs(1),
            rpc.call("core.hello", json!({}), Duration::from_secs(30)),
        )
        .await
        .expect("a failed write must not wait for the timeout");
        assert_eq!(outcome.unwrap_err().code, CORE_EXITED);
        assert_eq!(pending(&rpc), 0);
    }

    #[tokio::test]
    async fn a_new_writer_takes_over() {
        let (rpc, old_lines) = client_with_capture();
        let (writer, new_lines) = capture_writer();
        rpc.set_writer(Some(Box::new(writer)));
        let r2 = rpc.clone();
        let call = tokio::spawn(async move {
            r2.call("core.hello", json!({}), Duration::from_secs(5))
                .await
        });
        wait_for_requests(&new_lines, 1).await;
        assert!(
            old_lines.lock().unwrap().is_empty(),
            "the replaced writer must not be used"
        );
        call.abort();

        rpc.set_writer(None);
        assert_eq!(
            rpc.call("core.hello", json!({}), Duration::from_secs(5))
                .await
                .unwrap_err()
                .code,
            CORE_EXITED
        );
    }

    #[tokio::test]
    async fn notifications_go_to_every_subscriber() {
        let rpc = RpcClient::new();
        let mut first = rpc.subscribe();
        let mut second = rpc.subscribe();
        rpc.handle_line(r#"{"jsonrpc":"2.0","method":"audio.level","params":{"level":0.4}}"#);
        rpc.notify_local(Notification {
            method: "core.restarted".into(),
            params: json!({}),
        });
        for receiver in [&mut first, &mut second] {
            let level = receiver.recv().await.unwrap();
            assert_eq!(level.method, "audio.level");
            assert_eq!(level.params, json!({"level": 0.4}));
            let restarted = receiver.recv().await.unwrap();
            assert_eq!(restarted.method, "core.restarted");
            assert_eq!(restarted.params, json!({}));
        }
    }

    #[test]
    fn handle_line_survives_noise() {
        let rpc = RpcClient::new();
        let mut notifications = rpc.subscribe();
        for line in [
            "",
            "   ",
            "not json",
            "[1,2]",
            r#"{"hello":"world"}"#,
            r#"{"jsonrpc":"2.0","id":99,"result":1}"#,
            "\r",
        ] {
            rpc.handle_line(line);
        }
        assert!(matches!(
            notifications.try_recv(),
            Err(tokio::sync::broadcast::error::TryRecvError::Empty)
        ));
    }

    #[test]
    fn a_line_that_cannot_be_read_is_logged_by_its_length_alone() {
        let cut = r#"{"jsonrpc":"2.0","id":12,"result":{"items":[{"id":3,"text":"明天下午三點開會"#;
        assert!(parse_line(cut).is_none());
        let logged = unreadable(cut);
        assert_eq!(logged, format!("{} characters", cut.chars().count()));
        assert!(
            !logged.contains("明天") && !logged.contains("jsonrpc"),
            "{logged}"
        );
    }

    #[test]
    fn handle_line_accepts_a_line_ending() {
        let rpc = RpcClient::new();
        let mut notifications = rpc.subscribe();
        rpc.handle_line("{\"jsonrpc\":\"2.0\",\"method\":\"audio.level\",\"params\":{}}\r\n");
        assert_eq!(notifications.try_recv().unwrap().method, "audio.level");
    }
}
