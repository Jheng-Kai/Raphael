use crate::updates::{DOWNLOAD_STALL, download_while_moving};
use flate2::read::DeflateDecoder;
use futures_util::{StreamExt, TryStreamExt, stream};
use reqwest::{Client, StatusCode, Url, header::RANGE};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, Read, Seek, SeekFrom},
    path::{Component, Path, PathBuf},
};
use tauri_plugin_updater::Update;

const SMALLEST: usize = 8 * 1024;
const LARGEST: usize = 128 * 1024;
const SPREAD: u32 = 15;
const GEAR: [u32; 256] = gear();
const GAP: u64 = 16 * 1024;
const SPAN: u64 = 4 * 1024 * 1024;
const LANES: usize = 4;
const OWN: &str = if cfg!(target_os = "macos") {
    ""
} else {
    "core"
};
#[cfg(not(target_os = "macos"))]
const NEXT: &str = ".next";
#[cfg(not(target_os = "macos"))]
const OLD: &str = ".old";
#[cfg(not(target_os = "macos"))]
const SWAPPING: &str = ".swapping";

type Failure = Box<dyn std::error::Error + Send + Sync>;

const fn gear() -> [u32; 256] {
    let mut table = [0; 256];
    let mut byte = 0;
    while byte < table.len() {
        let mut value = (byte as u32 + 1).wrapping_mul(0x9e37_79b1);
        value = (value ^ (value >> 15)).wrapping_mul(0x85eb_ca77);
        table[byte] = value ^ (value >> 13);
        byte += 1;
    }
    table
}

fn cut(bytes: &[u8]) -> usize {
    let end = bytes.len().min(LARGEST);
    let mut roll = 0u32;
    for (at, byte) in bytes[..end].iter().enumerate().skip(SMALLEST) {
        roll = (roll << 1).wrapping_add(GEAR[*byte as usize]);
        if roll >> (32 - SPREAD) == 0 {
            return at + 1;
        }
    }
    end
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn mark(piece: &[u8]) -> String {
    let mut mark = sha256(piece);
    mark.truncate(32);
    mark
}

#[derive(Deserialize)]
struct Offer {
    index: Url,
    signature: String,
    pack: Url,
}

#[derive(Deserialize)]
struct Index {
    files: Vec<File>,
}

#[derive(Clone, Deserialize)]
struct File {
    path: PathBuf,
    #[serde(default)]
    sha256: String,
    #[cfg_attr(not(target_os = "macos"), expect(dead_code))]
    #[serde(default)]
    mode: u32,
    #[cfg_attr(not(target_os = "macos"), expect(dead_code))]
    link: Option<PathBuf>,
    #[serde(default)]
    pieces: Vec<Piece>,
}

#[derive(Clone, Deserialize)]
struct Piece(String, usize, u64);

struct Local {
    file: PathBuf,
    from: u64,
}

struct Span {
    from: u64,
    to: u64,
    pieces: Vec<(u64, Piece)>,
}

#[derive(Default)]
pub(crate) struct Parts {
    home: PathBuf,
    files: Vec<File>,
    #[cfg_attr(target_os = "macos", expect(dead_code))]
    stale: Vec<PathBuf>,
    local: HashMap<String, Local>,
    fetched: HashMap<String, Vec<u8>>,
}

fn files_under(root: &Path) -> io::Result<Vec<PathBuf>> {
    let mut found = Vec::new();
    let mut folders = vec![PathBuf::new()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(root.join(&folder))? {
            let entry = entry?;
            let name = entry.file_name();
            if folder.as_os_str().is_empty() && name.to_string_lossy().starts_with('.') {
                continue;
            }
            let kind = entry.file_type()?;
            if kind.is_dir() {
                folders.push(folder.join(name));
            } else if kind.is_file() {
                found.push(folder.join(name));
            }
        }
    }
    Ok(found)
}

impl Parts {
    pub(crate) async fn prepare(update: &Update, home: PathBuf) -> Option<Self> {
        match Self::fetch(update, home).await {
            Ok(parts) => parts,
            Err(error) => {
                log::warn!("the changed files alone could not be fetched: {error}");
                None
            }
        }
    }

    async fn fetch(update: &Update, home: PathBuf) -> Result<Option<Self>, Failure> {
        let platforms = &update.raw_json["platforms"];
        let Some(offer) = [Some(update.target.clone()), tauri_plugin_updater::target()]
            .into_iter()
            .flatten()
            .find_map(|target| platforms[target].get("files"))
        else {
            return Ok(None);
        };
        let offer: Offer = serde_json::from_value(offer.clone())?;
        let mut listing = update.clone();
        listing.download_url = offer.index;
        listing.signature = offer.signature;
        let index: Index =
            serde_json::from_slice(&download_while_moving(&listing, DOWNLOAD_STALL).await?)?;
        let (mut parts, spans) =
            tokio::task::spawn_blocking(move || Self::compare(home, index)).await??;
        parts.download(offer.pack, spans).await?;
        Ok(Some(parts))
    }

    fn compare(home: PathBuf, index: Index) -> io::Result<(Self, Vec<Span>)> {
        let inside = |path: &Path| {
            path.components()
                .all(|part| matches!(part, Component::Normal(_)))
        };
        if !index.files.iter().all(|file| inside(&file.path)) {
            return Err(io::Error::other("a file outside the app"));
        }
        let own = files_under(&home.join(OWN))?
            .into_iter()
            .map(|file| Path::new(OWN).join(file))
            .chain(
                index
                    .files
                    .iter()
                    .map(|file| file.path.clone())
                    .filter(|file| !file.starts_with(OWN) && home.join(file).is_file()),
            );
        let (mut whole, mut local) = (HashMap::new(), HashMap::new());
        for file in own {
            let bytes = fs::read(home.join(&file))?;
            let mut from = 0;
            while from < bytes.len() {
                let size = cut(&bytes[from..]);
                local
                    .entry(mark(&bytes[from..from + size]))
                    .or_insert_with(|| Local {
                        file: file.clone(),
                        from: from as u64,
                    });
                from += size;
            }
            whole.insert(file, sha256(&bytes));
        }
        let (mut spans, mut seen, mut at) = (Vec::<Span>::new(), HashSet::new(), 0);
        for piece in index.files.iter().flat_map(|file| &file.pieces) {
            if !seen.insert(&piece.0) {
                continue;
            }
            let to = at + piece.2;
            if !local.contains_key(&piece.0) {
                match spans.last_mut() {
                    Some(span) if at - span.to <= GAP && to - span.from <= SPAN => {
                        span.to = to;
                        span.pieces.push((at, piece.clone()));
                    }
                    _ => spans.push(Span {
                        from: at,
                        to,
                        pieces: vec![(at, piece.clone())],
                    }),
                }
            }
            at = to;
        }
        let named: HashSet<_> = index.files.iter().map(|file| file.path.clone()).collect();
        let stale = whole
            .keys()
            .filter(|path| !named.contains(*path))
            .cloned()
            .collect();
        let mut files = index.files;
        if !cfg!(target_os = "macos") {
            files.retain(|file| whole.get(&file.path) != Some(&file.sha256));
            files.sort_by_key(|file| file.path.components().count() == 1);
        }
        Ok((
            Self {
                home,
                files,
                stale,
                local,
                fetched: HashMap::new(),
            },
            spans,
        ))
    }

    async fn download(&mut self, pack: Url, spans: Vec<Span>) -> Result<(), Failure> {
        let client = Client::builder().read_timeout(DOWNLOAD_STALL).build()?;
        let mut spans = spans.into_iter();
        let Some(first) = spans.next() else {
            return Ok(());
        };
        let (address, pieces) = fetch_span(&client, pack, first).await?;
        self.fetched.extend(pieces);
        let rest: Vec<_> = stream::iter(spans)
            .map(|span| fetch_span(&client, address.clone(), span))
            .buffer_unordered(LANES)
            .try_collect()
            .await?;
        self.fetched
            .extend(rest.into_iter().flat_map(|(_, pieces)| pieces));
        Ok(())
    }

    fn build(&self, file: &File) -> io::Result<Vec<u8>> {
        let mut whole = Vec::new();
        let mut open: Option<(&Path, fs::File)> = None;
        for Piece(mark, size, _) in &file.pieces {
            if let Some(piece) = self.fetched.get(mark) {
                whole.extend_from_slice(piece);
                continue;
            }
            let local = self.local.get(mark).ok_or(io::ErrorKind::NotFound)?;
            if open.as_ref().is_none_or(|(path, _)| *path != local.file) {
                open = Some((&local.file, fs::File::open(self.home.join(&local.file))?));
            }
            if let Some((_, source)) = &mut open {
                source.seek(SeekFrom::Start(local.from))?;
                source.take(*size as u64).read_to_end(&mut whole)?;
            }
        }
        if sha256(&whole) == file.sha256 {
            Ok(whole)
        } else {
            Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "a file is not the published one",
            ))
        }
    }

    fn write_into(&self, room: &Path) -> io::Result<()> {
        for file in &self.files {
            let to = room.join(&file.path);
            fs::create_dir_all(to.parent().unwrap_or(room))?;
            #[cfg(target_os = "macos")]
            if let Some(link) = &file.link {
                std::os::unix::fs::symlink(link, &to)?;
                continue;
            }
            fs::write(&to, self.build(file)?)?;
            #[cfg(target_os = "macos")]
            fs::set_permissions(&to, std::os::unix::fs::PermissionsExt::from_mode(file.mode))?;
            #[cfg(not(target_os = "macos"))]
            fs::OpenOptions::new().write(true).open(&to)?.sync_all()?;
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn put_in_place(&self, _version: &str) -> io::Result<()> {
        let beside = |what: &str| {
            let name = self.home.file_name().unwrap_or_default().to_string_lossy();
            self.home.with_file_name(format!(".{what}.{name}"))
        };
        let (next, old) = (beside("next"), beside("old"));
        for room in [&next, &old] {
            if room.exists() {
                fs::remove_dir_all(room)?;
            }
        }
        let placed = self.write_into(&next).and_then(|()| {
            let signed = std::process::Command::new("/usr/bin/codesign")
                .args(["--verify", "--deep", "--strict"])
                .arg(&next)
                .status()?;
            if !signed.success() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "the app's signature",
                ));
            }
            fs::rename(&self.home, &old)?;
            fs::rename(&next, &self.home).inspect_err(|_| {
                let _ = fs::rename(&old, &self.home);
            })
        });
        let _ = fs::remove_dir_all(if placed.is_ok() { &old } else { &next });
        placed
    }

    #[cfg(not(target_os = "macos"))]
    pub(crate) fn put_in_place(&self, version: &str) -> io::Result<()> {
        let [next, old, swapping] = [NEXT, OLD, SWAPPING].map(|name| self.home.join(name));
        for room in [&next, &old] {
            if room.exists() {
                fs::remove_dir_all(room)?;
            }
        }
        self.write_into(&next)?;
        fs::write(&swapping, version)?;
        let swapped = self
            .stale
            .iter()
            .chain(self.files.iter().map(|file| &file.path))
            .try_for_each(|path| -> io::Result<()> {
                let (here, kept, new) = (self.home.join(path), old.join(path), next.join(path));
                if here.exists() {
                    fs::create_dir_all(kept.parent().unwrap_or(&old))?;
                    fs::rename(&here, &kept)?;
                }
                if new.exists() {
                    fs::create_dir_all(here.parent().unwrap_or(&self.home))?;
                    fs::rename(&new, &here)?;
                }
                Ok(())
            });
        if swapped.is_err() {
            restore(&self.home)?;
        }
        let _ = fs::remove_dir_all(&next);
        fs::remove_file(&swapping)?;
        swapped?;
        #[cfg(windows)]
        name_version(LISTED, &self.home, version);
        Ok(())
    }
}

async fn fetch_span(
    client: &Client,
    from: Url,
    span: Span,
) -> Result<(Url, HashMap<String, Vec<u8>>), Failure> {
    let reply = client
        .get(from)
        .header(RANGE, format!("bytes={}-{}", span.from, span.to - 1))
        .send()
        .await?;
    if reply.status() != StatusCode::PARTIAL_CONTENT {
        return Err(format!("the server answered {}", reply.status()).into());
    }
    let address = reply.url().clone();
    let bytes = reply.bytes().await?;
    let mut pieces = HashMap::new();
    for (at, Piece(name, size, packed)) in span.pieces {
        let from = usize::try_from(at - span.from)?;
        let small = bytes
            .get(from..from + usize::try_from(packed)?)
            .ok_or("the answer is too short")?;
        let mut piece = Vec::with_capacity(size);
        DeflateDecoder::new(small)
            .take(LARGEST as u64)
            .read_to_end(&mut piece)?;
        if mark(&piece) != name {
            return Err("a piece is not the published one".into());
        }
        pieces.insert(name, piece);
    }
    Ok((address, pieces))
}

#[cfg(not(target_os = "macos"))]
fn restore(home: &Path) -> io::Result<()> {
    let old = home.join(OLD);
    if !old.exists() {
        return Ok(());
    }
    files_under(&old)?
        .iter()
        .try_for_each(|path| fs::rename(old.join(path), home.join(path)))
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn settle(exe: &Path) {
    let (Some(home), Some(name)) = (exe.parent(), exe.file_name()) else {
        return;
    };
    let [next, old, swapping] = [NEXT, OLD, SWAPPING].map(|name| home.join(name));
    if swapping.exists() {
        if !old.join(name).exists()
            && let Err(error) = restore(home)
        {
            log::error!("an update that was cut off could not be undone: {error}");
            return;
        }
        let _ = fs::remove_file(&swapping);
    }
    let _ = fs::remove_dir_all(&next);
    let _ = fs::remove_dir_all(&old);
}

#[cfg(windows)]
const LISTED: windows::core::PCWSTR =
    windows::core::w!(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Raphael");

#[cfg(windows)]
fn name_version(key: windows::core::PCWSTR, home: &Path, version: &str) {
    use windows::{
        Win32::{
            Foundation::ERROR_SUCCESS,
            System::Registry::{
                HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegGetValueW, RegSetKeyValueW,
            },
        },
        core::w,
    };
    let mut place = [0u16; 1024];
    let mut size = u32::try_from(size_of_val(&place)).unwrap_or_default();
    let found = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key,
            w!("InstallLocation"),
            RRF_RT_REG_SZ,
            None,
            Some(place.as_mut_ptr().cast()),
            Some(&raw mut size),
        )
    };
    let place = String::from_utf16_lossy(&place);
    let place = place.trim_end_matches('\0').trim_matches('"');
    if found != ERROR_SUCCESS || !place.eq_ignore_ascii_case(&home.to_string_lossy()) {
        return;
    }
    let text: Vec<u16> = version.encode_utf16().chain([0]).collect();
    let set = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key,
            w!("DisplayVersion"),
            REG_SZ.0,
            Some(text.as_ptr().cast()),
            u32::try_from(text.len() * 2).unwrap_or_default(),
        )
    };
    if set != ERROR_SUCCESS {
        log::warn!("Windows' list of apps keeps the version before this one: {set:?}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::updates::tests::SignedArtifacts;
    use serde_json::{Value, json};
    use std::{
        collections::BTreeMap,
        io::{BufRead, BufReader, Write},
        net::TcpListener,
        process::Command,
        sync::{Arc, Mutex},
        thread,
    };

    const APP: &str = if cfg!(target_os = "macos") {
        "Contents/MacOS/Raphael"
    } else {
        "app.exe"
    };
    const CORE: &str = if cfg!(target_os = "macos") {
        "Contents/Resources/core"
    } else {
        "core"
    };
    const VERSION: &str = "2.0.1";
    type Fault = fn(&mut Release, Vec<u8>);

    fn noise(name: &str, size: usize) -> Vec<u8> {
        (0..size.div_ceil(32))
            .flat_map(|at| Sha256::digest(format!("{name} {at}")))
            .take(size)
            .collect()
    }

    fn with_words_at(mut bytes: Vec<u8>, at: usize) -> Vec<u8> {
        bytes.splice(at..at, *b"some new words");
        bytes
    }

    fn write(root: &Path, path: &str, bytes: &[u8]) {
        let to = root.join(path);
        fs::create_dir_all(to.parent().unwrap()).unwrap();
        fs::write(to, bytes).unwrap();
    }

    fn app(root: &Path, new: bool) {
        let changed = |name: &str, size: usize, at: usize| {
            let bytes = noise(name, size);
            if new { with_words_at(bytes, at) } else { bytes }
        };
        write(
            root,
            &format!("{CORE}/raphael-core"),
            &changed("core", 900_000, 400_000),
        );
        write(
            root,
            &format!("{CORE}/_internal/same.dll"),
            &noise("same", 200_000),
        );
        write(
            root,
            &format!("{CORE}/words.txt"),
            if new { b"new" } else { b"old" },
        );
        if new {
            write(root, &format!("{CORE}/_internal/empty"), b"");
            write(
                root,
                &format!("{CORE}/_internal/fresh.pyd"),
                &noise("fresh", 30_000),
            );
        } else {
            write(
                root,
                &format!("{CORE}/_internal/gone/gone.pyd"),
                &noise("gone", 50_000),
            );
        }
        #[cfg(not(target_os = "macos"))]
        write(root, APP, &changed("app", 300_000, 100_000));
        #[cfg(target_os = "macos")]
        {
            write(
                root,
                "Contents/Info.plist",
                br#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Raphael</string>
<key>CFBundleIdentifier</key><string>test.raphael</string>
<key>CFBundlePackageType</key><string>APPL</string></dict></plist>"#,
            );
            write(root, APP, &fs::read("/usr/bin/true").unwrap());
            let mode = std::os::unix::fs::PermissionsExt::from_mode(0o755);
            fs::set_permissions(root.join(APP), mode).unwrap();
            std::os::unix::fs::symlink("words.txt", root.join(CORE).join("link")).unwrap();
            let signed = Command::new("/usr/bin/codesign")
                .args(["--force", "--deep", "--sign", "-"])
                .arg(root)
                .status()
                .unwrap();
            assert!(signed.success());
        }
    }

    fn contents(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
        files_under(root)
            .unwrap()
            .into_iter()
            .map(|path| (path.clone(), fs::read(root.join(path)).unwrap()))
            .collect()
    }

    struct Release {
        room: tempfile::TempDir,
        artifacts: SignedArtifacts,
        index: Vec<u8>,
        signature: String,
        pack: Vec<u8>,
        ranges: bool,
    }

    impl Release {
        fn new() -> Self {
            let room = tempfile::tempdir().unwrap();
            app(&room.path().join("Raphael.app"), false);
            app(&room.path().join("new"), true);
            let made = Command::new("node")
                .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/make-update-pack.mjs"))
                .args([room.path().join("new"), room.path().join("made")])
                .output()
                .unwrap();
            assert!(
                made.status.success(),
                "{}",
                String::from_utf8_lossy(&made.stderr)
            );
            let index = fs::read(room.path().join("made.files.json")).unwrap();
            let artifacts = SignedArtifacts::new();
            Self {
                signature: artifacts.sign(VERSION, &index),
                pack: fs::read(room.path().join("made.pack")).unwrap(),
                room,
                artifacts,
                index,
                ranges: true,
            }
        }

        fn home(&self) -> PathBuf {
            self.room.path().join("Raphael.app")
        }

        async fn prepare(&self) -> (Option<Parts>, u64) {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let platform = json!({
                "url": format!("http://{address}/whole"), "signature": "",
                "files": {
                    "index": format!("http://{address}/index"),
                    "signature": self.signature,
                    "pack": format!("http://{address}/pack"),
                },
            });
            let feed = json!({"version": VERSION, "platforms": {
                "windows-x86_64": platform, "darwin-aarch64": platform,
            }});
            let (index, pack, ranges) = (self.index.clone(), self.pack.clone(), self.ranges);
            let sent = Arc::new(Mutex::new(0));
            let counted = Arc::clone(&sent);
            thread::spawn(move || {
                for socket in listener.incoming() {
                    let mut socket = socket.unwrap();
                    let mut lines = BufReader::new(socket.try_clone().unwrap())
                        .lines()
                        .map(Result::unwrap);
                    let Some(asked) = lines.next() else { continue };
                    let range = lines.take_while(|line| !line.is_empty()).find_map(|line| {
                        Some(
                            line.to_lowercase()
                                .strip_prefix("range: bytes=")?
                                .to_owned(),
                        )
                    });
                    let whole = match asked.split(' ').nth(1).unwrap() {
                        "/latest.json" => feed.to_string().into_bytes(),
                        "/index" => index.clone(),
                        "/pack" => pack.clone(),
                        other => panic!("{other} was asked for"),
                    };
                    let (status, bytes) = match range.filter(|_| ranges) {
                        Some(range) => {
                            let (from, to) = range.split_once('-').unwrap();
                            let span = from.parse().unwrap()..=to.parse().unwrap();
                            ("206 Partial Content", &whole[span])
                        }
                        None => ("200 OK", &whole[..]),
                    };
                    if asked.contains("/pack") {
                        *counted.lock().unwrap() += bytes.len() as u64;
                    }
                    let size = bytes.len();
                    write!(
                        socket,
                        "HTTP/1.1 {status}\r\nContent-Length: {size}\r\nConnection: close\r\n\r\n"
                    )
                    .unwrap();
                    let _ = socket.write_all(bytes);
                }
            });
            let updater = self
                .artifacts
                .updater(address, &tauri_plugin_updater::target().unwrap());
            let update = updater.check().await.unwrap().unwrap();
            let parts = Parts::prepare(&update, self.home()).await;
            let sent = *sent.lock().unwrap();
            (parts, sent)
        }
    }

    #[test]
    fn a_file_is_cut_where_the_release_cuts_it() {
        let bytes = noise("piece", 12_800 * 32);
        let (mut sizes, mut from) = (Vec::new(), 0);
        while from < bytes.len() {
            sizes.push(cut(&bytes[from..]));
            from += sizes.last().unwrap();
        }
        assert_eq!(
            sizes,
            [
                69842, 13010, 12366, 97343, 9022, 68261, 35277, 75357, 12376, 9178, 7568
            ]
        );
    }

    #[tokio::test]
    async fn only_changed_pieces_are_fetched_and_the_app_becomes_the_released_one() {
        let release = Release::new();
        let home = release.home();
        #[cfg(not(target_os = "macos"))]
        write(&home, "uninstall.exe", b"stays");
        let (parts, sent) = release.prepare().await;
        assert!(sent > 0 && sent < release.pack.len() as u64 / 2, "{sent}");
        #[cfg(not(target_os = "macos"))]
        let old_app = fs::read(home.join(APP)).unwrap();

        parts.unwrap().put_in_place(VERSION).unwrap();

        #[cfg(target_os = "macos")]
        {
            use std::os::unix::fs::PermissionsExt;

            let link = fs::read_link(home.join(CORE).join("link")).unwrap();
            assert_eq!(link, Path::new("words.txt"));
            let mode = fs::metadata(home.join(APP)).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o755);
            assert_eq!(fs::read_dir(release.room.path()).unwrap().count(), 4);
        }
        #[cfg(not(target_os = "macos"))]
        {
            assert_eq!(fs::read(home.join("uninstall.exe")).unwrap(), b"stays");
            fs::remove_file(home.join("uninstall.exe")).unwrap();
            assert_eq!(fs::read(home.join(OLD).join(APP)).unwrap(), old_app);
            assert!(!home.join(NEXT).exists() && !home.join(SWAPPING).exists());
            settle(&home.join(APP));
            assert!(!home.join(OLD).exists());
        }
        assert_eq!(contents(&home), contents(&release.room.path().join("new")));
    }

    #[tokio::test]
    async fn anything_but_the_signed_files_leaves_the_app_alone() {
        let sound = Release::new();
        let before = contents(&sound.home());
        let outside: Value =
            json!({"files": [{"path": "../outside", "sha256": sha256(b""), "pieces": []}]});
        let outside = outside.to_string().into_bytes();
        let faults: [(&str, Fault); 5] = [
            ("another version's signature", |it, _| {
                it.signature = it.artifacts.sign("2.0.2", &it.index);
            }),
            ("a changed index", |it, _| it.index.push(b' ')),
            ("a changed pack", |it, _| it.pack.fill(0)),
            ("a file outside the app", |it, outside| {
                it.signature = it.artifacts.sign(VERSION, &outside);
                it.index = outside;
            }),
            ("a server without ranges", |it, _| it.ranges = false),
        ];
        let mut release = sound;
        for (name, fault) in faults {
            let (index, signature, pack) = (
                release.index.clone(),
                release.signature.clone(),
                release.pack.clone(),
            );
            fault(&mut release, outside.clone());
            assert!(release.prepare().await.0.is_none(), "{name}");
            (release.index, release.signature, release.pack) = (index, signature, pack);
        }
        assert_eq!(contents(&release.home()), before);
        release.ranges = true;
        assert!(release.prepare().await.0.is_some());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn data_kept_in_the_apps_folder_is_neither_read_nor_moved() {
        use std::os::windows::fs::OpenOptionsExt;

        let release = Release::new();
        let home = release.home();
        write(&home, "WebView2/in-use", b"stays");
        let held = fs::OpenOptions::new()
            .write(true)
            .share_mode(0)
            .open(home.join("WebView2/in-use"))
            .unwrap();
        let (parts, _) = release.prepare().await;
        parts.unwrap().put_in_place(VERSION).unwrap();
        drop(held);
        assert_eq!(fs::read(home.join("WebView2/in-use")).unwrap(), b"stays");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_file_that_cannot_be_moved_puts_every_file_back() {
        use std::os::windows::fs::OpenOptionsExt;

        let release = Release::new();
        let home = release.home();
        let (parts, _) = release.prepare().await;
        let before = contents(&home);
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(home.join(APP))
            .unwrap();
        assert!(parts.unwrap().put_in_place(VERSION).is_err());
        drop(held);
        assert!(
            contents(&home)
                .iter()
                .filter(|(path, _)| before.contains_key(*path))
                .eq(&before)
        );
        assert!(!home.join(SWAPPING).exists() && !home.join(NEXT).exists());
    }

    #[cfg(windows)]
    #[test]
    fn windows_shows_the_new_version_of_the_copy_it_lists_and_of_no_other() {
        const KEY: &str = r"HKCU\Software\Raphael update test";
        let reg = |args: &[&str]| {
            let reply = Command::new("reg").args(args).output().unwrap();
            String::from_utf8_lossy(&reply.stdout).into_owned()
        };
        let list = |name: &str, value: &str| {
            reg(&["add", KEY, "/v", name, "/d", value, "/f"]);
        };
        list("InstallLocation", r#""D:\Apps\Raphael""#);
        list("DisplayVersion", "2.0.0");
        let named = [r"D:\Apps\Raphael copy", r"d:\apps\Raphael"].map(|home| {
            name_version(
                windows::core::w!(r"Software\Raphael update test"),
                Path::new(home),
                VERSION,
            );
            reg(&["query", KEY, "/v", "DisplayVersion"]).contains(VERSION)
        });
        reg(&["delete", KEY, "/f"]);
        assert_eq!(named, [false, true]);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn a_swap_that_was_cut_off_is_undone_unless_the_new_app_already_runs() {
        for (moved, words) in [(false, b"old"), (true, b"new")] {
            let room = tempfile::tempdir().unwrap();
            let home = room.path();
            write(home, APP, b"app");
            write(home, "core/words.txt", b"new");
            write(home, ".old/core/words.txt", b"old");
            write(home, ".next/core/later.txt", b"new");
            write(home, SWAPPING, b"2.0.1");
            if moved {
                write(home, ".old/app.exe", b"old app");
            }
            settle(&home.join(APP));
            assert_eq!(fs::read(home.join("core/words.txt")).unwrap(), words);
            assert_eq!(fs::read_dir(home).unwrap().count(), 2, "{moved}");
        }
    }
}
