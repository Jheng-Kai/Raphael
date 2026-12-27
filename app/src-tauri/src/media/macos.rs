use std::ffi::{CString, c_void};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use block2::RcBlock;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2::{class, msg_send, sel};
use objc2_foundation::NSString;

use super::{Failure, Listed, MediaPauser, Outcome, Playback, SETTLE, Transport, Worker};
use crate::macos::{cf, ffi};

const PLAYER_PROBE: &str = "--now-playing-player";
const PLAYER_TIMEOUT: Duration = Duration::from_millis(1500);

pub struct MacMedia(Worker);

impl MacMedia {
    pub fn player_probe() -> bool {
        if std::env::args_os()
            .nth(1)
            .is_none_or(|arg| arg != PLAYER_PROBE)
        {
            return false;
        }
        if let Some(player) = MediaRemote::load().and_then(|_| Player::snapshot()) {
            println!("{}:{}", player.pid, player.identifier);
        }
        true
    }

    pub fn start() -> Self {
        Self(Worker::start(|| Some(Players::new()), SETTLE))
    }
}

impl MediaPauser for MacMedia {
    fn pause(&self) {
        self.0.pause();
    }

    fn resume(&self) {
        self.0.resume();
    }
}

struct Scripted {
    bundle: &'static str,
    state: &'static str,
    pause: &'static str,
    play: &'static str,
}

const SCRIPTED: [Scripted; 4] = [
    Scripted {
        bundle: "com.apple.Music",
        state: "player state as string",
        pause: "pause",
        play: "play",
    },
    Scripted {
        bundle: "com.spotify.client",
        state: "player state as string",
        pause: "pause",
        play: "play",
    },
    Scripted {
        bundle: "com.apple.TV",
        state: "player state as string",
        pause: "pause",
        play: "play",
    },
    Scripted {
        bundle: "org.videolan.vlc",
        state: "if playing then \"playing\" else \"paused\"",
        pause: "if playing then play",
        play: "if not playing then play",
    },
];

#[derive(Debug, Eq, PartialEq)]
struct Player {
    pid: i32,
    identifier: String,
}

impl Player {
    fn key(&self) -> String {
        format!("now-playing:{}:{}", self.pid, self.identifier)
    }

    fn current() -> Result<Option<Self>, Failure> {
        let exe =
            std::env::current_exe().map_err(|e| Failure::Os(e.raw_os_error().unwrap_or(-1)))?;
        let line = output(Command::new(exe).arg(PLAYER_PROBE))?;
        Self::parse(&line)
    }

    fn parse(line: &str) -> Result<Option<Self>, Failure> {
        if line.is_empty() {
            return Ok(None);
        }
        let (pid, identifier) = line.trim_end().split_once(':').ok_or(Failure::Os(-1))?;
        let pid = pid.parse::<i32>().map_err(|_| Failure::Os(-1))?;
        if pid <= 0 || identifier.is_empty() || identifier.contains(['\n', '\r']) {
            return Err(Failure::Os(-1));
        }
        Ok(Some(Self {
            pid,
            identifier: identifier.to_owned(),
        }))
    }

    fn snapshot() -> Option<Self> {
        autoreleasepool(|_| unsafe {
            let request = AnyClass::get(c"MRNowPlayingRequest")?;
            request.class_method(sel!(localNowPlayingPlayerPath))?;
            let path: Option<Retained<AnyObject>> = msg_send![request, localNowPlayingPlayerPath];
            let path = path?;
            path.class().instance_method(sel!(client))?;
            path.class().instance_method(sel!(player))?;
            let client: Option<Retained<AnyObject>> = msg_send![&*path, client];
            let player: Option<Retained<AnyObject>> = msg_send![&*path, player];
            let (client, player) = (client?, player?);
            client.class().instance_method(sel!(processIdentifier))?;
            player.class().instance_method(sel!(identifier))?;
            let pid: i32 = msg_send![&*client, processIdentifier];
            let identifier: Option<Retained<NSString>> = msg_send![&*player, identifier];
            let identifier = identifier?.to_string();
            (pid > 0 && !identifier.is_empty() && identifier.len() <= 1024)
                .then_some(Self { pid, identifier })
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Audio {
    Active(i64),
    Idle,
    Unknown,
}

fn audio(pid: i32) -> Audio {
    let mut ptr = std::ptr::null();
    if unsafe { ffi::IOPMCopyAssertionsByProcess(&raw mut ptr) } != ffi::kIOReturnSuccess {
        return Audio::Unknown;
    }
    let Some(all) = (unsafe { cf::Cf::owned(ptr) }) else {
        return Audio::Unknown;
    };
    let entries = cf::dict_get(all.as_ptr(), cf::number(i64::from(pid)).as_ptr());
    if entries.is_null() {
        return Audio::Idle;
    }
    let Some(entries) = cf::array_of(entries) else {
        return Audio::Unknown;
    };
    audio_state(&entries)
}

fn audio_state(entries: &[cf::Cf]) -> Audio {
    let mut state = Audio::Idle;
    for entry in entries {
        let field = |key| cf::dict_get(entry.as_ptr(), cf::string(key).as_ptr());
        if cf::string_of(field("AssertName")).as_deref() != Some("Playing audio") {
            continue;
        }
        match cf::int_of(field("AssertLevel")) {
            Some(0) => continue,
            Some(level) if level == i64::from(ffi::kIOPMAssertionLevelOn) => (),
            _ => return Audio::Unknown,
        }
        let Some(id) = cf::int_of(field("AssertionId")).filter(|id| *id > 0) else {
            return Audio::Unknown;
        };
        if state != Audio::Idle {
            return Audio::Unknown;
        }
        state = Audio::Active(id);
    }
    state
}

fn released_after_pause(id: i64, mut sample: impl FnMut(Duration) -> Audio) -> bool {
    const AUDIO_GRACE: Duration = Duration::from_millis(2100);
    if sample(AUDIO_GRACE) != Audio::Active(id) {
        return false;
    }
    for _ in 0..10 {
        match sample(Duration::from_millis(100)) {
            Audio::Active(current) if current == id => (),
            state => return state == Audio::Idle,
        }
    }
    false
}

enum Session {
    NowPlaying(Option<Player>, Option<i64>),
    Scripted(usize),
}

struct Players {
    remote: Option<MediaRemote>,
    watched: Option<Player>,
}

impl Players {
    fn new() -> Self {
        Self {
            remote: MediaRemote::load(),
            watched: None,
        }
    }

    fn watch_audio(
        &mut self,
        paused: &mut Vec<String>,
        read: impl FnOnce(i32) -> Audio,
    ) -> Option<Duration> {
        let player = self.watched.as_ref()?;
        if !paused.is_empty() && read(player.pid) == Audio::Idle {
            return Some(Duration::from_secs(1));
        }
        let key = player.key();
        paused.retain(|app| *app != key);
        self.watched = None;
        None
    }
}

fn now_playing(player: Option<Player>, playing: bool, activity: Audio) -> Listed<Session> {
    let app = match &player {
        Some(p) => p.key(),
        None => "now-playing".to_owned(),
    };
    let (playback, assertion) = match (playing, activity) {
        (true, _) => (Playback::Playing, None),
        (false, Audio::Active(id)) if player.is_some() => (Playback::Playing, Some(id)),
        (false, Audio::Idle) => (Playback::Paused, None),
        (false, _) => (Playback::Other, None),
    };
    Listed {
        app,
        playback,
        session: Session::NowPlaying(player, assertion),
    }
}

impl Transport for Players {
    type Session = Session;

    fn list(&mut self) -> Result<Vec<Listed<Session>>, Failure> {
        let mut listed = Vec::new();
        for (index, player) in SCRIPTED.iter().enumerate() {
            if !running(player.bundle) {
                continue;
            }
            let state = match tell(player.bundle, player.state) {
                Ok(state) => state,
                Err(failure) => {
                    log::debug!("media: a player did not say its state: {failure}");
                    continue;
                }
            };
            listed.push(Listed {
                app: player.bundle.to_owned(),
                playback: match state.trim() {
                    "playing" => Playback::Playing,
                    "paused" => Playback::Paused,
                    _ => Playback::Other,
                },
                session: Session::Scripted(index),
            });
        }
        if let Some(remote) = &self.remote
            && let Some(playing) = remote.is_playing()
            && let Ok(player) = Player::current()
        {
            let activity = if playing {
                Audio::Idle
            } else {
                player.as_ref().map_or(Audio::Idle, |p| audio(p.pid))
            };
            listed.push(now_playing(player, playing, activity));
        }
        Ok(listed)
    }

    fn refresh_pauses(&mut self, paused: &mut Vec<String>) -> Option<Duration> {
        self.watch_audio(paused, audio)
    }

    fn pause(&mut self, sessions: Vec<Session>) -> Vec<Outcome> {
        sessions
            .into_iter()
            .map(|session| self.command(session, false))
            .collect()
    }

    fn play(&mut self, sessions: Vec<Session>) -> Vec<Outcome> {
        sessions
            .into_iter()
            .map(|session| self.command(session, true))
            .collect()
    }
}

impl Players {
    fn command(&mut self, session: Session, play: bool) -> Outcome {
        match session {
            Session::NowPlaying(player, assertion) => {
                let Some(remote) = &self.remote else {
                    return Ok(false);
                };
                if !matches!(Player::current(), Ok(current) if current == player) {
                    return Ok(false);
                }
                if let (Some(target), Some(id)) = (&player, assertion) {
                    if play || audio(target.pid) != Audio::Active(id) || !remote.send(PAUSE) {
                        return Ok(false);
                    }
                    let released = released_after_pause(id, |delay| {
                        std::thread::sleep(delay);
                        audio(target.pid)
                    });
                    if released {
                        self.watched = player;
                    }
                    return Ok(released);
                }
                if play && player.as_ref().is_some_and(|p| audio(p.pid) != Audio::Idle) {
                    return Ok(false);
                }
                Ok(remote.send(if play { PLAY } else { PAUSE }))
            }
            Session::Scripted(index) => {
                let player = &SCRIPTED[index];
                tell(player.bundle, if play { player.play } else { player.pause }).map(|_| true)
            }
        }
    }
}

fn running(bundle: &str) -> bool {
    autoreleasepool(|_| {
        let class: &AnyClass = class!(NSRunningApplication);
        let bundle = NSString::from_str(bundle);
        unsafe {
            let list: Retained<AnyObject> =
                msg_send![class, runningApplicationsWithBundleIdentifier: &*bundle];
            let count: usize = msg_send![&*list, count];
            count > 0
        }
    })
}

fn tell(bundle: &str, body: &str) -> Result<String, Failure> {
    let script = format!("tell application id \"{bundle}\" to {body}");
    output(Command::new("/usr/bin/osascript").args(["-e", &script]))
}

fn output(command: &mut Command) -> Result<String, Failure> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| Failure::Os(e.raw_os_error().unwrap_or(-1)))?;
    let deadline = Instant::now() + PLAYER_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut out = String::new();
                if let Some(mut stdout) = child.stdout.take() {
                    let _ = stdout.read_to_string(&mut out);
                }
                return if status.success() {
                    Ok(out)
                } else {
                    Err(Failure::Os(status.code().unwrap_or(-1)))
                };
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(15)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Failure::TimedOut);
            }
            Err(e) => return Err(Failure::Os(e.raw_os_error().unwrap_or(-1))),
        }
    }
}

const PLAY: u32 = 0;
const PAUSE: u32 = 1;

type GetIsPlaying = unsafe extern "C" fn(queue: *mut c_void, block: *mut c_void);
type SendCommand = unsafe extern "C" fn(command: u32, options: *const c_void) -> bool;

unsafe extern "C" {
    fn dlopen(path: *const std::ffi::c_char, mode: i32) -> *mut c_void;
    fn dlsym(handle: *mut c_void, symbol: *const std::ffi::c_char) -> *mut c_void;
    fn dispatch_get_global_queue(identifier: isize, flags: usize) -> *mut c_void;
}

struct MediaRemote {
    is_playing: GetIsPlaying,
    send: SendCommand,
}

unsafe impl Send for MediaRemote {}

impl MediaRemote {
    fn load() -> Option<Self> {
        let path =
            CString::new("/System/Library/PrivateFrameworks/MediaRemote.framework/MediaRemote")
                .ok()?;
        unsafe {
            let handle = dlopen(path.as_ptr(), 1);
            if handle.is_null() {
                return None;
            }
            let is_playing = dlsym(
                handle,
                c"MRMediaRemoteGetNowPlayingApplicationIsPlaying".as_ptr(),
            );
            let send = dlsym(handle, c"MRMediaRemoteSendCommand".as_ptr());
            if is_playing.is_null() || send.is_null() {
                return None;
            }
            Some(Self {
                is_playing: std::mem::transmute::<*mut c_void, GetIsPlaying>(is_playing),
                send: std::mem::transmute::<*mut c_void, SendCommand>(send),
            })
        }
    }

    fn is_playing(&self) -> Option<bool> {
        let (send, receive) = mpsc::channel();
        let block = RcBlock::new(move |playing: Bool| {
            let _ = send.send(playing.as_bool());
        });
        unsafe {
            (self.is_playing)(
                dispatch_get_global_queue(0, 0),
                RcBlock::as_ptr(&block).cast::<c_void>(),
            );
        }
        receive.recv_timeout(PLAYER_TIMEOUT).ok()
    }

    fn send(&self, command: u32) -> bool {
        unsafe { (self.send)(command, std::ptr::null()) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_player_must_have_a_process_and_an_identifier() {
        assert_eq!(Player::parse(""), Ok(None));
        for invalid in ["42", "42:", "0:main", "a:main", "42:main\n43:other"] {
            assert!(Player::parse(invalid).is_err());
        }
        assert_eq!(
            Player::parse("42:stream:1\n").unwrap().unwrap().identifier,
            "stream:1"
        );
    }

    #[test]
    fn a_single_live_audio_assertion_counts_as_playback() {
        let assertion = |name: &str, level, id| {
            cf::dict(&[
                (cf::string("AssertName").as_ptr(), cf::string(name).as_ptr()),
                (
                    cf::string("AssertLevel").as_ptr(),
                    cf::number(level).as_ptr(),
                ),
                (cf::string("AssertionId").as_ptr(), cf::number(id).as_ptr()),
            ])
            .unwrap()
        };
        let active = assertion("Playing audio", 255, 81);
        let idle = [
            assertion("Other", 255, 82),
            assertion("Playing audio", 0, 83),
        ];
        assert_eq!(audio_state(&idle), Audio::Idle);
        assert_eq!(
            audio_state(std::slice::from_ref(&active)),
            Audio::Active(81)
        );
        assert_eq!(
            audio_state(&[active, assertion("Playing audio", 255, 84)]),
            Audio::Unknown
        );
        assert_eq!(
            audio_state(&[assertion("Playing audio", 255, 0)]),
            Audio::Unknown
        );
    }

    #[test]
    fn playback_evidence_and_resume_belong_to_one_player() {
        let session =
            |line, playing, state| now_playing(Player::parse(line).unwrap(), playing, state);
        let active = session("42:main", false, Audio::Active(81));
        assert_eq!(active.playback, Playback::Playing);
        assert!(matches!(active.session, Session::NowPlaying(_, Some(81))));
        let paused = session("42:main", false, Audio::Idle);
        assert_eq!(paused.playback, Playback::Paused);
        assert_eq!(active.app, paused.app);
        for different in ["43:main", "42:video", ""] {
            assert_ne!(active.app, session(different, false, Audio::Idle).app);
        }
        assert_eq!(
            session("42:main", false, Audio::Unknown).playback,
            Playback::Other
        );
        assert_eq!(
            session("", false, Audio::Active(81)).playback,
            Playback::Other
        );
        assert_eq!(
            session("", true, Audio::Unknown).playback,
            Playback::Playing
        );
    }

    #[test]
    fn renewed_audio_cancels_only_the_matching_resume_even_if_it_stops_again() {
        for activity in [Audio::Active(82), Audio::Unknown] {
            let mut players = Players {
                remote: None,
                watched: Player::parse("42:main").unwrap(),
            };
            let mut paused = vec!["music".to_owned(), "now-playing:42:main".to_owned()];
            assert!(
                players
                    .watch_audio(&mut paused, |pid| {
                        assert_eq!(pid, 42);
                        Audio::Idle
                    })
                    .is_some()
            );
            assert_eq!(paused.len(), 2);
            assert_eq!(players.watch_audio(&mut paused, |_| activity), None);
            assert_eq!(players.watch_audio(&mut paused, |_| Audio::Idle), None);
            assert_eq!(paused, ["music"]);
        }
    }

    #[test]
    fn only_a_release_after_the_pause_grace_allows_resume() {
        let active = Audio::Active(81);
        let released = |samples: &[Audio]| {
            let mut samples = samples.iter().copied();
            released_after_pause(81, |_| samples.next().unwrap_or(Audio::Unknown))
        };
        assert!(released(&[active, active, Audio::Idle]));
        assert!(!released(&[Audio::Idle]));
        assert!(!released(&[active, Audio::Unknown]));
        assert!(!released(&[active, Audio::Active(82), Audio::Idle]));
        assert!(!released(&[active; 11]));
    }
}
