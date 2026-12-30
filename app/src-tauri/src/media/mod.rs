use std::fmt;
use std::sync::Arc;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread::{self, JoinHandle};
use std::time::Duration;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "macos")]
pub use self::macos::MacMedia;
#[cfg(windows)]
pub use self::windows::WindowsMedia;

#[cfg(windows)]
pub type SystemMedia = WindowsMedia;
#[cfg(target_os = "macos")]
pub type SystemMedia = MacMedia;

pub const SETTLE: Duration = Duration::from_millis(250);

pub trait MediaPauser: Send + Sync + 'static {
    fn pause(&self);
    fn resume(&self);
}

#[derive(Default)]
pub struct MediaHold {
    media: Option<Arc<dyn MediaPauser>>,
    held: bool,
}

impl MediaHold {
    pub fn new(media: Arc<dyn MediaPauser>) -> Self {
        Self {
            media: Some(media),
            held: false,
        }
    }

    pub fn begin(&mut self) {
        if self.held {
            return;
        }
        if let Some(media) = &self.media {
            media.pause();
            self.held = true;
        }
    }

    pub fn end(&mut self) {
        if !std::mem::take(&mut self.held) {
            return;
        }
        if let Some(media) = &self.media {
            media.resume();
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    TimedOut,
    Os(i32),
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Failure::TimedOut => f.write_str("timed out"),
            Failure::Os(code) => write!(f, "error {code:#010x}"),
        }
    }
}

pub type Outcome = Result<bool, Failure>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Playback {
    Playing,
    Paused,
    Other,
}

pub struct Listed<S> {
    pub app: String,
    pub playback: Playback,
    pub session: S,
}

pub trait Transport {
    type Session;

    fn list(&mut self) -> Result<Vec<Listed<Self::Session>>, Failure>;
    fn pause(&mut self, sessions: Vec<Self::Session>) -> Vec<Outcome>;
    fn play(&mut self, sessions: Vec<Self::Session>) -> Vec<Outcome>;

    fn refresh_pauses(&mut self, _paused: &mut Vec<String>) -> Option<Duration> {
        None
    }
}

struct Held<T: Transport> {
    transport: T,
    paused: Vec<String>,
}

impl<T: Transport> Held<T> {
    fn new(transport: T) -> Self {
        Self {
            transport,
            paused: Vec::new(),
        }
    }

    fn pause(&mut self) {
        let listed = match self.transport.list() {
            Ok(listed) => listed,
            Err(failure) => {
                log::warn!("media: could not list the players ({failure}); nothing is paused");
                return;
            }
        };
        let (apps, sessions): (Vec<String>, Vec<T::Session>) = listed
            .into_iter()
            .filter(|player| player.playback == Playback::Playing)
            .map(|player| (player.app, player.session))
            .unzip();
        if sessions.is_empty() {
            log::info!("media: nothing plays, so nothing is paused");
            return;
        }
        let playing = sessions.len();
        let outcomes = self.transport.pause(sessions);
        let tally = Tally::of(&outcomes);
        for (app, outcome) in apps.into_iter().zip(outcomes) {
            if matches!(outcome, Ok(true) | Err(Failure::TimedOut)) {
                self.paused.push(app);
            }
        }
        log::info!("media: {playing} playing; {tally}");
    }

    fn resume(&mut self) {
        let mut remembered = std::mem::take(&mut self.paused);
        if remembered.is_empty() {
            return;
        }
        let listed = match self.transport.list() {
            Ok(listed) => listed,
            Err(failure) => {
                log::warn!("media: could not list the players ({failure}); nothing is resumed");
                return;
            }
        };
        let total = remembered.len();
        let mut sessions = Vec::new();
        for player in listed {
            let Some(at) = remembered.iter().position(|app| *app == player.app) else {
                continue;
            };
            remembered.swap_remove(at);
            if player.playback == Playback::Paused {
                sessions.push(player.session);
            }
        }
        let gone = remembered.len();
        let paused = sessions.len();
        let moved_on = total - gone - paused;
        let tally = Tally::of(&self.transport.play(sessions));
        log::info!("media: {total} to resume; {gone} gone, {moved_on} no longer paused; {tally}");
    }
}

struct Tally {
    done: usize,
    declined: usize,
    timed_out: usize,
    errors: Vec<i32>,
}

impl Tally {
    fn of(outcomes: &[Outcome]) -> Self {
        let mut tally = Self {
            done: 0,
            declined: 0,
            timed_out: 0,
            errors: Vec::new(),
        };
        for outcome in outcomes {
            match outcome {
                Ok(true) => tally.done += 1,
                Ok(false) => tally.declined += 1,
                Err(Failure::TimedOut) => tally.timed_out += 1,
                Err(Failure::Os(code)) => tally.errors.push(*code),
            }
        }
        tally
    }
}

impl fmt::Display for Tally {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{} done, {} declined, {} timed out, {} failed",
            self.done,
            self.declined,
            self.timed_out,
            self.errors.len()
        )?;
        for code in &self.errors {
            write!(f, " ({code:#010x})")?;
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
enum Command {
    Pause,
    Resume,
}

fn run<T: Transport>(held: &mut Held<T>, settle: Duration, inbox: &Receiver<Command>) {
    let mut pausing = false;
    loop {
        let next = if pausing {
            inbox.recv_timeout(settle)
        } else if let Some(interval) = held.transport.refresh_pauses(&mut held.paused) {
            inbox.recv_timeout(interval)
        } else {
            inbox.recv().map_err(|_| RecvTimeoutError::Disconnected)
        };
        let next = next.map(|command| inbox.try_iter().last().unwrap_or(command));
        match next {
            Ok(Command::Pause) => pausing = true,
            Ok(Command::Resume) => {
                if std::mem::take(&mut pausing) {
                    log::debug!("media: the recording ended before the pause began");
                }
                held.resume();
            }
            Err(RecvTimeoutError::Timeout) => {
                if std::mem::take(&mut pausing) {
                    held.pause();
                }
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

pub struct Worker {
    commands: Option<Sender<Command>>,
    thread: Option<JoinHandle<()>>,
}

impl Worker {
    pub fn start<T, F>(make: F, settle: Duration) -> Self
    where
        T: Transport,
        F: FnOnce() -> Option<T> + Send + 'static,
    {
        let (commands, inbox) = mpsc::channel();
        let thread = thread::Builder::new()
            .name("raphael-media".to_owned())
            .spawn(move || {
                let Some(transport) = make() else {
                    log::warn!("media: the system's media controls are not available");
                    return;
                };
                run(&mut Held::new(transport), settle, &inbox);
            });
        match thread {
            Ok(thread) => Self {
                commands: Some(commands),
                thread: Some(thread),
            },
            Err(err) => {
                log::error!("media: could not start its thread: {err}");
                Self {
                    commands: None,
                    thread: None,
                }
            }
        }
    }

    fn send(&self, command: Command) {
        if let Some(commands) = &self.commands
            && commands.send(command).is_err()
        {
            log::debug!("media: the request is dropped: the thread has ended");
        }
    }
}

impl MediaPauser for Worker {
    fn pause(&self) {
        self.send(Command::Pause);
    }

    fn resume(&self) {
        self.send(Command::Resume);
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.commands = None;
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    struct System {
        players: Vec<(String, Playback)>,
        calls: Vec<String>,
        answers: Vec<(String, Outcome)>,
        listing_fails: bool,
    }

    type Stuck = (Sender<()>, Receiver<()>);

    #[derive(Clone, Default)]
    struct Fake {
        system: Arc<Mutex<System>>,
        pings: Arc<Mutex<Option<Sender<()>>>>,
        stuck: Arc<Mutex<Option<Stuck>>>,
    }

    impl Fake {
        fn with(players: &[(&str, Playback)]) -> Self {
            let fake = Self::default();
            fake.system.lock().unwrap().players = players
                .iter()
                .map(|(app, playback)| ((*app).to_owned(), *playback))
                .collect();
            fake
        }

        fn set(&self, app: &str, playback: Playback) {
            let mut system = self.system.lock().unwrap();
            for player in system.players.iter_mut().filter(|player| player.0 == app) {
                player.1 = playback;
            }
        }

        fn close(&self, app: &str) {
            self.system
                .lock()
                .unwrap()
                .players
                .retain(|player| player.0 != app);
        }

        fn open(&self, app: &str) {
            self.system
                .lock()
                .unwrap()
                .players
                .push((app.to_owned(), Playing));
        }

        fn answer(&self, app: &str, outcome: Outcome) {
            self.system
                .lock()
                .unwrap()
                .answers
                .push((app.to_owned(), outcome));
        }

        fn calls(&self) -> Vec<String> {
            self.system.lock().unwrap().calls.clone()
        }

        fn playback(&self, app: &str) -> Playback {
            let system = self.system.lock().unwrap();
            system
                .players
                .iter()
                .find(|player| player.0 == app)
                .unwrap()
                .1
        }

        fn pings(&self) -> Receiver<()> {
            let (ping, pings) = mpsc::channel();
            *self.pings.lock().unwrap() = Some(ping);
            pings
        }

        fn stick(&self) -> (Receiver<()>, Sender<()>) {
            let (entered, began) = mpsc::channel();
            let (release, released) = mpsc::channel();
            *self.stuck.lock().unwrap() = Some((entered, released));
            (began, release)
        }

        fn request(&mut self, verb: &str, to: Playback, apps: Vec<String>) -> Vec<Outcome> {
            if verb == "pause"
                && let Some((entered, released)) = self.stuck.lock().unwrap().take()
            {
                entered.send(()).unwrap();
                released.recv_timeout(Duration::from_secs(10)).unwrap();
            }
            let mut system = self.system.lock().unwrap();
            let mut outcomes = Vec::new();
            for app in apps {
                system.calls.push(format!("{verb} {app}"));
                let scripted = system
                    .answers
                    .iter()
                    .find(|(name, _)| *name == app)
                    .map(|(_, outcome)| *outcome);
                let outcome = scripted.unwrap_or(Ok(true));
                if matches!(outcome, Ok(true) | Err(Failure::TimedOut)) {
                    for player in system.players.iter_mut().filter(|player| player.0 == app) {
                        player.1 = to;
                    }
                }
                outcomes.push(outcome);
            }
            drop(system);
            if let Some(pings) = &*self.pings.lock().unwrap() {
                let _ = pings.send(());
            }
            outcomes
        }
    }

    impl Transport for Fake {
        type Session = String;

        fn list(&mut self) -> Result<Vec<Listed<String>>, Failure> {
            let system = self.system.lock().unwrap();
            if system.listing_fails {
                return Err(Failure::Os(-2_147_023_170));
            }
            Ok(system
                .players
                .iter()
                .map(|(app, playback)| Listed {
                    app: app.clone(),
                    playback: *playback,
                    session: app.clone(),
                })
                .collect())
        }

        fn pause(&mut self, sessions: Vec<String>) -> Vec<Outcome> {
            self.request("pause", Paused, sessions)
        }

        fn play(&mut self, sessions: Vec<String>) -> Vec<Outcome> {
            self.request("play", Playing, sessions)
        }
    }

    use Playback::{Other, Paused, Playing};

    fn held(fake: &Fake) -> Held<Fake> {
        Held::new(fake.clone())
    }

    #[test]
    fn only_what_plays_is_paused_and_it_is_played_again() {
        let fake = Fake::with(&[("music", Playing), ("video", Playing)]);
        let mut held = held(&fake);
        held.pause();
        assert_eq!(fake.calls(), ["pause music", "pause video"]);
        held.resume();
        assert_eq!(
            fake.calls(),
            ["pause music", "pause video", "play music", "play video"]
        );
        assert_eq!(fake.playback("music"), Playing);
        assert_eq!(fake.playback("video"), Playing);
    }

    #[test]
    fn what_was_not_playing_is_never_touched() {
        let fake = Fake::with(&[("paused", Paused), ("ended", Other), ("music", Playing)]);
        let mut held = held(&fake);
        held.pause();
        held.resume();
        assert_eq!(fake.calls(), ["pause music", "play music"]);
        assert_eq!(fake.playback("paused"), Paused);
        assert_eq!(fake.playback("ended"), Other);
    }

    #[test]
    fn a_resume_plays_only_what_the_pause_paused() {
        let fake = Fake::with(&[("music", Playing), ("podcast", Paused)]);
        let mut held = held(&fake);
        held.pause();
        fake.open("video");
        fake.set("video", Paused);
        held.resume();
        assert_eq!(fake.calls(), ["pause music", "play music"]);
        assert_eq!(fake.playback("podcast"), Paused);
        assert_eq!(fake.playback("video"), Paused);
    }

    #[test]
    fn with_nothing_playing_nothing_is_asked_and_nothing_is_resumed() {
        let fake = Fake::with(&[("paused", Paused)]);
        let mut held = held(&fake);
        held.pause();
        held.resume();
        assert!(fake.calls().is_empty());
    }

    #[test]
    fn what_the_person_played_themselves_meanwhile_is_left_alone() {
        let fake = Fake::with(&[("music", Playing)]);
        let mut held = held(&fake);
        held.pause();
        fake.set("music", Playing);
        held.resume();
        assert_eq!(fake.calls(), ["pause music"], "it plays already");
    }

    #[test]
    fn what_the_person_stopped_meanwhile_is_not_started() {
        let fake = Fake::with(&[("music", Playing)]);
        let mut held = held(&fake);
        held.pause();
        fake.set("music", Other);
        held.resume();
        assert_eq!(fake.calls(), ["pause music"]);
        assert_eq!(fake.playback("music"), Other);
    }

    #[test]
    fn a_player_that_was_closed_meanwhile_is_forgotten() {
        let fake = Fake::with(&[("music", Playing), ("video", Playing)]);
        let mut held = held(&fake);
        held.pause();
        fake.close("music");
        held.resume();
        assert_eq!(fake.calls(), ["pause music", "pause video", "play video"]);
    }

    #[test]
    fn a_resume_forgets_what_it_resumed() {
        let fake = Fake::with(&[("music", Playing)]);
        let mut held = held(&fake);
        held.pause();
        held.resume();
        fake.set("music", Paused);
        held.resume();
        assert_eq!(fake.calls(), ["pause music", "play music"]);
    }

    #[test]
    fn each_recording_pauses_what_plays_at_its_own_start() {
        let fake = Fake::with(&[("music", Playing)]);
        let mut held = held(&fake);
        held.pause();
        held.resume();
        fake.open("video");
        held.pause();
        held.resume();
        assert_eq!(
            fake.calls(),
            [
                "pause music",
                "play music",
                "pause music",
                "pause video",
                "play music",
                "play video"
            ]
        );
    }

    #[test]
    fn two_pauses_before_a_resume_are_resumed_together() {
        let fake = Fake::with(&[("music", Playing)]);
        let mut held = held(&fake);
        held.pause();
        fake.open("video");
        held.pause();
        held.resume();
        assert_eq!(
            fake.calls(),
            ["pause music", "pause video", "play music", "play video"]
        );
    }

    #[test]
    fn a_player_that_declined_or_failed_to_pause_is_not_resumed() {
        let fake = Fake::with(&[("a", Playing), ("b", Playing), ("c", Playing)]);
        fake.answer("a", Ok(false));
        fake.answer("b", Err(Failure::Os(-2_147_467_259)));
        let mut held = held(&fake);
        held.pause();
        held.resume();
        assert_eq!(fake.calls(), ["pause a", "pause b", "pause c", "play c"]);
    }

    #[test]
    fn a_player_that_was_slow_to_pause_is_resumed_if_it_paused_in_the_end() {
        let fake = Fake::with(&[("music", Playing)]);
        fake.answer("music", Err(Failure::TimedOut));
        let mut held = held(&fake);
        held.pause();
        assert_eq!(fake.playback("music"), Paused);
        fake.system.lock().unwrap().answers.clear();
        held.resume();
        assert_eq!(fake.calls(), ["pause music", "play music"]);
        assert_eq!(fake.playback("music"), Playing);
    }

    #[test]
    fn a_slow_player_that_never_paused_is_not_played() {
        let fake = Fake::with(&[("music", Playing)]);
        let mut held = held(&fake);
        held.paused.push("music".to_owned());
        held.resume();
        assert!(fake.calls().is_empty());
    }

    #[test]
    fn a_list_that_cannot_be_read_pauses_nothing() {
        let fake = Fake::with(&[("music", Playing)]);
        fake.system.lock().unwrap().listing_fails = true;
        let mut held = held(&fake);
        held.pause();
        fake.system.lock().unwrap().listing_fails = false;
        held.resume();
        assert!(fake.calls().is_empty());
    }

    #[test]
    fn a_list_that_cannot_be_read_at_the_end_forgets_the_pause() {
        let fake = Fake::with(&[("music", Playing)]);
        let mut held = held(&fake);
        held.pause();
        fake.system.lock().unwrap().listing_fails = true;
        held.resume();
        fake.system.lock().unwrap().listing_fails = false;
        held.resume();
        assert_eq!(fake.calls(), ["pause music"]);
    }

    #[test]
    fn a_pause_that_is_taken_back_at_once_pauses_nothing() {
        let fake = Fake::with(&[("music", Playing)]);
        let (outbox, inbox) = mpsc::channel();
        outbox.send(Command::Pause).unwrap();
        outbox.send(Command::Resume).unwrap();
        drop(outbox);
        run(&mut held(&fake), Duration::from_secs(60), &inbox);
        assert!(fake.calls().is_empty());
        assert_eq!(fake.playback("music"), Playing);
    }

    #[test]
    fn the_worker_pauses_after_the_settle_time_and_resumes_on_request() {
        let fake = Fake::with(&[("music", Playing)]);
        let pings = fake.pings();
        let transport = fake.clone();
        let worker = Worker::start(move || Some(transport), Duration::from_millis(20));
        worker.pause();
        pings.recv_timeout(Duration::from_secs(10)).unwrap();
        assert_eq!(fake.playback("music"), Paused);
        worker.resume();
        drop(worker);
        assert_eq!(fake.calls(), ["pause music", "play music"]);
        assert_eq!(fake.playback("music"), Playing);
    }

    #[test]
    fn the_worker_does_not_pause_for_a_recording_that_ends_within_the_settle_time() {
        let fake = Fake::with(&[("music", Playing)]);
        let transport = fake.clone();
        let worker = Worker::start(move || Some(transport), Duration::from_secs(60));
        worker.pause();
        worker.resume();
        drop(worker);
        assert!(fake.calls().is_empty());
        assert_eq!(fake.playback("music"), Playing);
    }

    #[test]
    fn a_resume_that_comes_while_a_pause_is_under_way_waits_for_it_and_undoes_it() {
        let fake = Fake::with(&[("music", Playing)]);
        let (began, release) = fake.stick();
        let transport = fake.clone();
        let worker = Worker::start(move || Some(transport), Duration::ZERO);
        worker.pause();
        began.recv_timeout(Duration::from_secs(10)).unwrap();
        worker.resume();
        assert!(fake.calls().is_empty(), "nothing has been resumed yet");
        release.send(()).unwrap();
        drop(worker);
        assert_eq!(fake.calls(), ["pause music", "play music"]);
        assert_eq!(fake.playback("music"), Playing, "nothing stays paused");
    }

    #[test]
    fn a_late_pause_does_not_resume_audio_into_the_next_recording() {
        let fake = Fake::with(&[("music", Playing)]);
        let (began, release) = fake.stick();
        let pings = fake.pings();
        let transport = fake.clone();
        let worker = Worker::start(move || Some(transport), Duration::ZERO);
        worker.pause();
        began.recv_timeout(Duration::from_secs(10)).unwrap();
        worker.resume();
        fake.open("video");
        worker.pause();
        release.send(()).unwrap();
        for _ in 0..2 {
            pings.recv_timeout(Duration::from_secs(10)).unwrap();
        }
        assert_eq!(fake.calls(), ["pause music", "pause video"]);
        worker.resume();
        drop(worker);
        assert_eq!(
            fake.calls(),
            ["pause music", "pause video", "play music", "play video"]
        );
    }

    #[test]
    fn a_worker_without_media_controls_does_nothing_and_does_not_fail() {
        let worker = Worker::start(|| None::<Fake>, SETTLE);
        worker.pause();
        worker.resume();
        drop(worker);
    }

    #[derive(Default)]
    struct Calls(Mutex<Vec<&'static str>>);

    impl MediaPauser for Calls {
        fn pause(&self) {
            self.0.lock().unwrap().push("pause");
        }
        fn resume(&self) {
            self.0.lock().unwrap().push("resume");
        }
    }

    impl Calls {
        fn seen(&self) -> Vec<&'static str> {
            self.0.lock().unwrap().clone()
        }
    }

    #[test]
    fn a_hold_pairs_each_pause_with_one_resume() {
        let calls = Arc::new(Calls::default());
        let mut hold = MediaHold::new(calls.clone());
        hold.begin();
        hold.begin();
        hold.end();
        hold.end();
        assert_eq!(calls.seen(), ["pause", "resume"]);
        hold.begin();
        hold.end();
        assert_eq!(calls.seen(), ["pause", "resume", "pause", "resume"]);
    }

    #[test]
    fn a_hold_without_media_does_nothing() {
        let mut hold = MediaHold::default();
        hold.begin();
        hold.end();
    }

    #[test]
    fn the_log_never_names_a_player() {
        let source = include_str!("mod.rs").replace("\r\n", "\n");
        let production = source.split("#[cfg(test)]").next().unwrap();
        let mut calls = 0;
        for call in production.split("log::").skip(1) {
            let call = call.split(");").next().unwrap();
            calls += 1;
            assert!(!call.contains("app"), "log::{call}");
        }
        assert!(calls > 5, "the scan found only {calls} log calls");
    }
}
