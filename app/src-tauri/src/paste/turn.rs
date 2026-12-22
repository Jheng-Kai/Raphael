use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError, mpsc};
use std::thread;
use std::time::Duration;

const QUIET_PERIOD: Duration = Duration::from_millis(200);
const READ_TIMEOUT: Duration = Duration::from_secs(8);
const NO_CHORD_WAIT: Duration = Duration::from_millis(500);
const NEXT_WAIT: Duration = Duration::from_millis(600);
const LEAST_WAIT: Duration = if cfg!(target_os = "macos") {
    NEXT_WAIT
} else {
    Duration::ZERO
};

pub fn restore_due(
    waited: Duration,
    since_read: Option<Duration>,
    chord_sent: bool,
    next_waits: bool,
) -> bool {
    let quiet = since_read.is_some_and(|read| read >= QUIET_PERIOD);
    if !chord_sent {
        return quiet || waited >= NO_CHORD_WAIT;
    }
    waited >= READ_TIMEOUT || waited >= LEAST_WAIT && quiet || waited >= NEXT_WAIT && next_waits
}

pub struct Turns {
    taken: Mutex<()>,
    waiting: AtomicUsize,
}

impl Turns {
    pub const fn new() -> Self {
        Self {
            taken: Mutex::new(()),
            waiting: AtomicUsize::new(0),
        }
    }

    pub fn next_waits(&self) -> bool {
        self.waiting.load(Ordering::SeqCst) > 0
    }

    fn take(&self) -> MutexGuard<'_, ()> {
        self.waiting.fetch_add(1, Ordering::SeqCst);
        let turn = self.taken.lock().unwrap_or_else(PoisonError::into_inner);
        self.waiting.fetch_sub(1, Ordering::SeqCst);
        turn
    }

    pub fn run<T: Send + 'static>(
        &'static self,
        name: &str,
        work: impl FnOnce(&dyn Fn(T)) + Send + 'static,
    ) -> Result<T, String> {
        let (answer, answered) = mpsc::channel();
        thread::Builder::new()
            .name(name.to_owned())
            .spawn(move || {
                let _turn = self.take();
                work(&|result| {
                    let _ = answer.send(result);
                });
            })
            .map_err(|e| format!("could not start the {name} thread: {e}"))?;
        answered
            .recv()
            .map_err(|_| format!("the {name} thread panicked"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn a_text_nobody_has_read_waits_for_its_reader_until_the_limit() {
        assert!(!restore_due(ms(7_999), None, true, false));
        assert!(restore_due(ms(8_000), None, true, false));
    }

    #[test]
    fn the_clipboard_comes_back_200_ms_after_the_read_and_on_a_mac_never_before_600_ms() {
        assert!(!restore_due(ms(1_199), Some(ms(199)), true, false));
        assert!(restore_due(ms(1_200), Some(ms(200)), true, false));
        let early = restore_due(ms(599), Some(ms(550)), true, false);
        assert_eq!(early, !cfg!(target_os = "macos"));
        assert!(restore_due(ms(600), Some(ms(550)), true, false));
    }

    #[test]
    fn the_next_paste_waits_600_ms_at_most_for_a_text_nobody_reads() {
        assert!(!restore_due(ms(599), None, true, true));
        assert!(restore_due(ms(600), None, true, true));
    }

    #[test]
    fn without_a_chord_nobody_is_waited_for() {
        assert!(!restore_due(ms(499), None, false, false));
        assert!(restore_due(ms(500), None, false, false));
        assert!(restore_due(ms(250), Some(ms(200)), false, false));
    }

    #[test]
    fn a_result_is_told_at_once_and_the_next_turn_begins_when_the_work_is_over() {
        static TURNS: Turns = Turns::new();
        let (finish, finished) = mpsc::channel::<()>();
        let first = TURNS.run("first", move |tell| {
            tell(1);
            finished.recv().unwrap();
        });
        assert_eq!(first, Ok(1));
        assert!(!TURNS.next_waits());

        let second = thread::spawn(|| TURNS.run("second", |tell| tell(2)));
        while !TURNS.next_waits() {
            thread::sleep(ms(1));
        }
        assert!(!second.is_finished());
        finish.send(()).unwrap();
        assert_eq!(second.join().unwrap(), Ok(2));
        assert!(!TURNS.next_waits());
    }

    #[test]
    fn work_that_ends_without_a_result_is_an_error_and_the_next_turn_still_begins() {
        static TURNS: Turns = Turns::new();
        let ended = TURNS.run::<()>("ended", |_| {});
        assert!(ended.unwrap_err().contains("ended"));
        assert_eq!(TURNS.run("next", |tell| tell(3)), Ok(3));
    }
}
