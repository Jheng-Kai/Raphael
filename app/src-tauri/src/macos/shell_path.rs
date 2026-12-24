use std::io::Read;
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MARK: &str = "__RAPHAEL_PATH__";
const SHELL_TIMEOUT: Duration = Duration::from_secs(15);
const LAUNCHD_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";

pub unsafe fn adopt_login_path() {
    let current = std::env::var("PATH").unwrap_or_default();
    if !current.is_empty() && current != LAUNCHD_PATH {
        return;
    }
    let Some(path) = login_path() else {
        return;
    };
    unsafe { std::env::set_var("PATH", path) };
}

fn login_path() -> Option<String> {
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|shell| shell.starts_with('/'))
        .unwrap_or_else(|| "/bin/zsh".to_owned());
    let mut command = Command::new(shell);
    command.args(["-ilc", &format!("printf '{MARK}%s{MARK}' \"$PATH\"")]);
    path_from_shell(command, SHELL_TIMEOUT)
}

fn path_from_shell(mut command: Command, timeout: Duration) -> Option<String> {
    let (reader, writer) = UnixStream::pair().ok()?;
    let deadline = Instant::now() + timeout;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::from(OwnedFd::from(writer)))
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    drop(command);
    let path = read_path(reader, deadline);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return path,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                log::warn!("the login shell did not say its PATH in time");
                return None;
            }
        }
    }
}

fn read_path(mut reader: UnixStream, deadline: Instant) -> Option<String> {
    let mut buffer = [0; 8192];
    let mut bytes = Vec::new();
    let mut started = false;
    loop {
        let remaining = deadline.checked_duration_since(Instant::now())?;
        reader.set_read_timeout(Some(remaining)).ok()?;
        let count = reader.read(&mut buffer).ok()?;
        if count == 0 {
            return None;
        }
        for &byte in &buffer[..count] {
            bytes.push(byte);
            if bytes.ends_with(MARK.as_bytes()) {
                if started {
                    bytes.truncate(bytes.len() - MARK.len());
                    let path = std::str::from_utf8(&bytes).ok()?.trim();
                    return path.contains('/').then(|| path.to_owned());
                }
                started = true;
                bytes.clear();
            }
        }
        if !started {
            bytes.drain(..bytes.len().saturating_sub(MARK.len() - 1));
        } else if bytes.len() > 1024 * 1024 {
            return None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shell(script: &str) -> Command {
        let mut shell = Command::new("/bin/sh");
        shell
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .args(["-c", script]);
        shell
    }

    #[test]
    fn the_login_shell_says_a_path_with_the_system_folders() {
        let command = shell(r#"printf 'hello__RAPHAEL_PATH__%s__RAPHAEL_PATH__' "$PATH""#);
        assert_eq!(
            path_from_shell(command, SHELL_TIMEOUT).as_deref(),
            Some("/usr/bin:/bin")
        );
    }

    #[test]
    fn a_background_program_holding_stdout_does_not_delay_the_path() {
        let command = shell("sleep 1 & printf '__RAPHAEL_PATH__/bin__RAPHAEL_PATH__'");
        let start = Instant::now();
        assert_eq!(
            path_from_shell(command, Duration::from_millis(400)).as_deref(),
            Some("/bin")
        );
        assert!(start.elapsed() < Duration::from_millis(800));
    }

    #[test]
    fn the_deadline_covers_a_missing_end_marker_even_when_another_process_holds_stdout() {
        let command = shell("sleep 1 & printf '__RAPHAEL_PATH__/bin'");
        let start = Instant::now();
        assert_eq!(path_from_shell(command, Duration::from_millis(100)), None);
        assert!(start.elapsed() < Duration::from_millis(800));
    }

    #[test]
    fn a_noisy_profile_cannot_fill_the_output_pipe_before_the_path() {
        let command =
            shell("head -c 200000 /dev/zero; printf '__RAPHAEL_PATH__/bin__RAPHAEL_PATH__'");
        assert_eq!(
            path_from_shell(command, Duration::from_secs(2)).as_deref(),
            Some("/bin")
        );
    }

    #[test]
    fn an_incomplete_path_is_never_adopted() {
        assert_eq!(
            path_from_shell(shell("printf '__RAPHAEL_PATH__/bin'"), SHELL_TIMEOUT),
            None
        );
    }
}
