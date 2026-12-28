use super::{AppHandle, Arc, CORE_NOT_RUNNING, CoreApi, CoreProcess, Manager, Value, json};
use std::io::Read;

const LIMIT: u64 = 100 * 1024 * 1024;
const UNAVAILABLE: &str = "attachment unavailable";
const TOO_LARGE: &str = "attachment too large";

pub(super) async fn approved(
    app: &AppHandle,
    id: Option<&str>,
    file: Option<Value>,
) -> Result<Value, String> {
    let core = app
        .try_state::<Arc<CoreProcess>>()
        .ok_or(CORE_NOT_RUNNING)?;
    approve(core.as_ref(), id, file).await
}

async fn approve(
    core: &impl CoreApi,
    id: Option<&str>,
    file: Option<Value>,
) -> Result<Value, String> {
    let (method, params) = match (id, file) {
        (Some(key), None) => ("attachments.path", json!({"id": key})),
        (None, Some(handle @ Value::Object(_))) => ("computer.file_path", handle),
        _ => return Err(UNAVAILABLE.to_owned()),
    };
    core.call(method, params)
        .await
        .map_err(|_| UNAVAILABLE.to_owned())
}

pub(super) fn path(result: &Value) -> Result<&str, String> {
    result
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| UNAVAILABLE.to_owned())
}

pub(super) async fn bytes(
    app: &AppHandle,
    id: Option<&str>,
    file: Option<Value>,
) -> Result<tauri::ipc::Response, String> {
    let result = approved(app, id, file).await?;
    tauri::async_runtime::spawn_blocking(move || {
        read_approved(&result).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|_| UNAVAILABLE.to_owned())?
}

fn read_approved(result: &Value) -> Result<Vec<u8>, String> {
    let name = path(result)?;
    if !std::fs::symlink_metadata(name).is_ok_and(|meta| meta.is_file()) {
        return Err(UNAVAILABLE.to_owned());
    }
    let file = std::fs::File::open(name).map_err(|_| UNAVAILABLE)?;
    let meta = file.metadata().map_err(|_| UNAVAILABLE)?;
    if !meta.is_file()
        || result
            .get("size")
            .is_some_and(|n| n.as_u64() != Some(meta.len()))
    {
        return Err(UNAVAILABLE.to_owned());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        for (key, value) in [("inode", meta.ino()), ("device", meta.dev())] {
            if result.get(key).is_some_and(|n| n.as_u64() != Some(value)) {
                return Err(UNAVAILABLE.to_owned());
            }
        }
    }
    if let Some(modified) = result.get("modified") {
        let time = meta.modified().map_err(|_| UNAVAILABLE)?;
        let nanos = time.duration_since(std::time::UNIX_EPOCH).map_or_else(
            |before| -(before.duration().as_nanos() as i128),
            |after| after.as_nanos() as i128,
        );
        if modified.as_i64().map(i128::from) != Some(nanos) {
            return Err(UNAVAILABLE.to_owned());
        }
    }
    read(file, meta.len(), LIMIT)
}

fn read(file: impl Read, size: u64, limit: u64) -> Result<Vec<u8>, String> {
    if size > limit {
        return Err(TOO_LARGE.to_owned());
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| UNAVAILABLE)?;
    if bytes.len() as u64 > limit {
        return Err(TOO_LARGE.to_owned());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_reader_asks_the_core_about_each_handle_and_only_reads_its_answer() {
        struct Checked(std::path::PathBuf);
        impl CoreApi for Checked {
            async fn call(
                &self,
                method: &str,
                params: Value,
            ) -> Result<Value, super::super::RpcError> {
                match (method, params) {
                    ("attachments.path", args) if args == json!({"id":"stored"}) => (),
                    ("computer.file_path", args)
                        if args == json!({"member_id":3, "path":"note.pdf"}) =>
                    {
                        ()
                    }
                    ("computer.file_path", args)
                        if args == json!({"member_id":3, "library_id":"delivered"}) =>
                    {
                        ()
                    }
                    _ => return Err(super::super::RpcError::new(-32602, "refused")),
                }
                Ok(json!({"path":self.0, "size":4}))
            }
        }
        let temp = tempfile::tempdir().unwrap();
        let core = Checked(temp.path().join("granted.pdf"));
        std::fs::write(&core.0, b"data").unwrap();
        for (id, handle) in [
            (Some("stored"), None),
            (None, Some(json!({"member_id":3,"path":"note.pdf"}))),
            (None, Some(json!({"member_id":3,"library_id":"delivered"}))),
        ] {
            let answer = approve(&core, id, handle).await.unwrap();
            assert_eq!(read_approved(&answer).unwrap(), b"data");
        }
        for (id, handle) in [
            (Some("stored"), Some(json!({}))),
            (None, None),
            (None, Some(json!({"path":core.0}))),
        ] {
            assert_eq!(approve(&core, id, handle).await.unwrap_err(), UNAVAILABLE);
        }
        let answer = approve(&core, Some("stored"), None).await.unwrap();
        std::fs::write(&core.0, b"changed").unwrap();
        assert_eq!(read_approved(&answer).unwrap_err(), UNAVAILABLE);
        assert_eq!(
            read_approved(&json!({"path":temp.path()})).unwrap_err(),
            UNAVAILABLE
        );
    }

    #[test]
    fn the_open_file_must_still_be_the_one_the_core_checked() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("report.pdf");
        std::fs::write(&file, b"page").unwrap();
        let meta = file.metadata().unwrap();
        let stamp = meta
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap();
        let mut answer = json!({"path":file,"size":4,"modified":stamp.as_nanos() as u64});
        assert_eq!(read_approved(&answer).unwrap(), b"page");
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            answer["device"] = meta.dev().into();
            answer["inode"] = meta.ino().into();
            assert_eq!(read_approved(&answer).unwrap(), b"page");
            answer["inode"] = meta.ino().wrapping_add(1).into();
            assert_eq!(read_approved(&answer).unwrap_err(), UNAVAILABLE);
            answer["inode"] = meta.ino().into();
        }
        answer["modified"] = 0.into();
        assert_eq!(read_approved(&answer).unwrap_err(), UNAVAILABLE);
    }

    #[test]
    fn document_bytes_keep_the_original_data_and_check_the_limit_even_if_the_file_grows() {
        assert_eq!(LIMIT, 104_857_600);
        let data = [0, 255, 13, 10];
        assert_eq!(read(data.as_slice(), 4, 4).unwrap(), data);
        assert_eq!(read(data.as_slice(), 1, 3).unwrap_err(), TOO_LARGE);
        assert_eq!(read(&[][..], 5, 4).unwrap_err(), TOO_LARGE);
    }

    #[test]
    fn document_bytes_require_the_main_window_and_the_reviewed_attachment_path() {
        let commands = include_str!("../commands.rs");
        let body = commands
            .split("pub async fn attachment_bytes(")
            .nth(1)
            .unwrap()
            .split("\n}")
            .next()
            .unwrap();
        assert!(body.contains("require_main(&webview)?"));
        assert!(body.contains("attachment::bytes(&app, id.as_deref(), file)"));
        assert!(super::super::is_allowed_method("computer.file_view"));
        for method in [
            "computer.file_path",
            "attachments.path",
            "members.library_file",
            "computer.team_file",
        ] {
            assert!(!super::super::is_allowed_method(method));
        }
        assert!(path(&json!({"id": "missing"})).is_err());
        assert!(path(&json!({"path": 42})).is_err());
    }
}
