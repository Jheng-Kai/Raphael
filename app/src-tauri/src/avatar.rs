use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Webview};

use crate::rpc::lock;

pub const MAX_BYTES: u64 = 16 * 1024 * 1024;
pub const ZOOM_MAX: f64 = 4.0;
const DIR: &str = "avatar";
const PICTURE: &str = "picture";
const META: &str = "picture.json";

const BAD_KIND: &str = "只能用 PNG、JPG、WebP 或 GIF 圖片";
const TOO_LARGE: &str = "圖片太大了，最多 16 MB";
const NOTHING_PICKED: &str = "還沒有選圖片";

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Crop {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
}

impl Crop {
    pub fn checked(self) -> Result<Self, String> {
        let fine = (0.0..=1.0).contains(&self.x)
            && (0.0..=1.0).contains(&self.y)
            && (1.0..=ZOOM_MAX).contains(&self.zoom);
        if fine {
            Ok(self)
        } else {
            Err("the crop of the picture is out of range".to_owned())
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Picture {
    pub url: String,
    pub crop: Crop,
}

#[derive(Debug, Serialize, Deserialize)]
struct Meta {
    mime: String,
    crop: Crop,
}

pub fn kind_of(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

pub fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for (i, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            if i <= chunk.len() {
                out.push(char::from(ALPHABET[((n >> shift) & 63) as usize]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

pub fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", base64(bytes))
}

#[derive(Clone)]
struct Picked {
    mime: &'static str,
    bytes: Vec<u8>,
}

fn read_picture(path: &Path) -> Result<Picked, String> {
    let file = fs::File::open(path).map_err(|err| format!("無法讀取圖片：{err}"))?;
    let size = file
        .metadata()
        .map_err(|err| format!("無法讀取圖片：{err}"))?
        .len();
    if size > MAX_BYTES {
        return Err(TOO_LARGE.to_owned());
    }
    let mut bytes = Vec::with_capacity(usize::try_from(size).unwrap_or(0));
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|err| format!("無法讀取圖片：{err}"))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(TOO_LARGE.to_owned());
    }
    let mime = kind_of(&bytes).ok_or(BAD_KIND)?;
    Ok(Picked { mime, bytes })
}

pub struct AvatarStore {
    dir: PathBuf,
    picked: Mutex<Option<Picked>>,
}

impl AvatarStore {
    pub fn new(local: &Path) -> Self {
        Self {
            dir: local.join(DIR),
            picked: Mutex::new(None),
        }
    }

    pub fn pick(&self, path: &Path) -> Result<String, String> {
        let picked = read_picture(path)?;
        log::info!(
            "avatar: a picture was picked ({}, {} bytes)",
            picked.mime,
            picked.bytes.len()
        );
        let url = data_url(picked.mime, &picked.bytes);
        *lock(&self.picked) = Some(picked);
        Ok(url)
    }

    pub fn save(&self, crop: Crop) -> Result<(), String> {
        let crop = crop.checked()?;
        let picked = lock(&self.picked).clone().ok_or(NOTHING_PICKED)?;
        let saving = |err: std::io::Error| format!("無法儲存頭像：{err}");
        fs::create_dir_all(&self.dir).map_err(saving)?;
        let meta = serde_json::to_vec(&Meta {
            mime: picked.mime.to_owned(),
            crop,
        })
        .map_err(|err| format!("無法儲存頭像：{err}"))?;
        for (name, bytes) in [(PICTURE, picked.bytes.as_slice()), (META, meta.as_slice())] {
            let temporary = self.dir.join(format!("{name}.tmp"));
            fs::write(&temporary, bytes).map_err(saving)?;
            fs::rename(&temporary, self.dir.join(name)).map_err(saving)?;
        }
        *lock(&self.picked) = None;
        log::info!(
            "avatar: saved ({}, {} bytes)",
            picked.mime,
            picked.bytes.len()
        );
        Ok(())
    }

    pub fn load(&self) -> Option<Picture> {
        let meta: Meta = serde_json::from_slice(&fs::read(self.dir.join(META)).ok()?).ok()?;
        let crop = meta.crop.checked().ok()?;
        let bytes = fs::read(self.dir.join(PICTURE)).ok()?;
        if bytes.len() as u64 > MAX_BYTES {
            return None;
        }
        let mime = kind_of(&bytes)?;
        Some(Picture {
            url: data_url(mime, &bytes),
            crop,
        })
    }

    pub fn clear(&self) -> Result<(), String> {
        *lock(&self.picked) = None;
        for name in [META, PICTURE] {
            match fs::remove_file(self.dir.join(name)) {
                Ok(()) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => return Err(format!("無法儲存頭像：{err}")),
            }
        }
        log::info!("avatar: back to the emblem");
        Ok(())
    }
}

fn store(app: &AppHandle) -> Result<Arc<AvatarStore>, String> {
    app.try_state::<Arc<AvatarStore>>()
        .map(|store| store.inner().clone())
        .ok_or_else(|| "the picture cannot be kept on this PC".to_owned())
}

fn tell_overlay(app: &AppHandle) {
    if let Some(overlay) = app.try_state::<Arc<crate::overlay::Overlay>>() {
        overlay.avatar_changed();
    }
}

#[tauri::command]
pub async fn avatar_pick(app: AppHandle, webview: Webview) -> Result<Option<String>, String> {
    crate::commands::ensure_caller(webview.label(), crate::MAIN_WINDOW)?;
    let store = store(&app)?;
    let window = webview.window();
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        let chosen = app
            .dialog()
            .file()
            .set_parent(&window)
            .add_filter(
                "PNG, JPG, WebP, GIF",
                &["png", "jpg", "jpeg", "webp", "gif"],
            )
            .blocking_pick_file();
        let Some(chosen) = chosen else {
            return Ok(None);
        };
        let path = chosen.into_path().map_err(|_| BAD_KIND.to_owned())?;
        store.pick(&path).map(Some)
    })
    .await
    .map_err(|err| format!("a background task failed: {err}"))?
}

#[tauri::command]
pub fn avatar_save(app: AppHandle, webview: Webview, crop: Crop) -> Result<(), String> {
    crate::commands::ensure_caller(webview.label(), crate::MAIN_WINDOW)?;
    store(&app)?.save(crop)?;
    tell_overlay(&app);
    Ok(())
}

#[tauri::command]
pub fn avatar_get(app: AppHandle, webview: Webview) -> Result<Option<Picture>, String> {
    if crate::commands::ensure_caller(webview.label(), crate::MAIN_WINDOW).is_err() {
        crate::commands::ensure_caller(webview.label(), crate::OVERLAY_WINDOW)?;
    }
    Ok(store(&app)?.load())
}

#[tauri::command]
pub fn avatar_clear(app: AppHandle, webview: Webview) -> Result<(), String> {
    crate::commands::ensure_caller(webview.label(), crate::MAIN_WINDOW)?;
    store(&app)?.clear()?;
    tell_overlay(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
    const WEBP: &[u8] = b"RIFF\x10\0\0\0WEBPVP8 ";

    fn store() -> (AvatarStore, PathBuf) {
        let dir = std::env::temp_dir().join(format!("raphael-avatar-{}", uuid::Uuid::new_v4()));
        (AvatarStore::new(&dir), dir)
    }

    fn file(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        fs::create_dir_all(dir).unwrap();
        let path = dir.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn the_kind_comes_from_the_bytes_and_only_four_are_taken() {
        assert_eq!(kind_of(PNG), Some("image/png"));
        assert_eq!(kind_of(&[0xff, 0xd8, 0xff, 0xe0]), Some("image/jpeg"));
        assert_eq!(kind_of(b"GIF89a...."), Some("image/gif"));
        assert_eq!(kind_of(b"GIF87a...."), Some("image/gif"));
        assert_eq!(kind_of(WEBP), Some("image/webp"));
        for bad in [
            &b""[..],
            b"<svg xmlns",
            b"RIFF\0\0\0\0WAVEfmt ",
            b"BM\0\0",
            b"%PDF-1.7",
        ] {
            assert_eq!(kind_of(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn base64_is_the_standard_alphabet_with_padding() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64(&[0xfb, 0xff]), "+/8=");
        assert_eq!(data_url("image/png", b"foo"), "data:image/png;base64,Zm9v");
    }

    #[test]
    fn a_crop_out_of_range_is_refused() {
        let fine = Crop {
            x: 0.5,
            y: 0.0,
            zoom: 1.0,
        };
        assert_eq!(fine.checked(), Ok(fine));
        for bad in [
            Crop { x: -0.1, ..fine },
            Crop { y: 1.1, ..fine },
            Crop { zoom: 0.9, ..fine },
            Crop { zoom: 4.5, ..fine },
            Crop {
                x: f64::NAN,
                ..fine
            },
            Crop {
                zoom: f64::INFINITY,
                ..fine
            },
        ] {
            assert!(bad.checked().is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_picture_picked_saved_read_and_cleared() {
        let (store, dir) = store();
        assert_eq!(store.load(), None, "the emblem until a picture is saved");
        let crop = Crop {
            x: 0.3,
            y: 0.6,
            zoom: 1.5,
        };
        assert_eq!(store.save(crop), Err(NOTHING_PICKED.to_owned()));
        let source = file(&dir.join("source"), "me.png", PNG);
        assert_eq!(store.pick(&source).unwrap(), data_url("image/png", PNG));
        store.save(crop).unwrap();
        fs::remove_file(&source).unwrap();
        assert_eq!(
            store.load(),
            Some(Picture {
                url: data_url("image/png", PNG),
                crop
            })
        );
        assert_eq!(
            store.save(crop),
            Err(NOTHING_PICKED.to_owned()),
            "a pick is saved once"
        );
        store.clear().unwrap();
        assert_eq!(store.load(), None);
        store.clear().unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn what_is_not_a_picture_or_too_large_is_refused_and_keeps_nothing() {
        let (store, dir) = store();
        let svg = file(&dir, "a.png", b"<svg xmlns='http://www.w3.org/2000/svg'/>");
        assert_eq!(store.pick(&svg), Err(BAD_KIND.to_owned()));
        let mut big = PNG.to_vec();
        big.resize(usize::try_from(MAX_BYTES).unwrap() + 1, 0);
        let large = file(&dir, "b.png", &big);
        assert_eq!(store.pick(&large), Err(TOO_LARGE.to_owned()));
        let crop = Crop {
            x: 0.5,
            y: 0.5,
            zoom: 1.0,
        };
        assert_eq!(store.save(crop), Err(NOTHING_PICKED.to_owned()));
        assert!(store.pick(&dir.join("missing.png")).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_kept_picture_that_was_changed_into_something_else_is_not_shown() {
        let (store, dir) = store();
        store.pick(&file(&dir, "a.webp", WEBP)).unwrap();
        store
            .save(Crop {
                x: 0.5,
                y: 0.5,
                zoom: 2.0,
            })
            .unwrap();
        assert!(store.load().is_some());
        fs::write(dir.join(DIR).join(PICTURE), b"<html>").unwrap();
        assert_eq!(store.load(), None);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn every_command_checks_who_calls_it() {
        let source = include_str!("avatar.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]").next().unwrap();
        let commands: Vec<&str> = production.split("#[tauri::command]").skip(1).collect();
        assert_eq!(commands.len(), 4);
        for command in commands {
            let body = command.split("\n}\n").next().unwrap();
            assert!(
                body.contains("ensure_caller(webview.label(), crate::MAIN_WINDOW)"),
                "{body}"
            );
        }
    }
}
