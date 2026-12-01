use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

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
    let mut child = Command::new(shell)
        .args([
            "-ilc",
            "printf '__RAPHAEL_PATH__%s__RAPHAEL_PATH__' \"$PATH\"",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + SHELL_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                log::warn!("the login shell did not say its PATH in time");
                return None;
            }
        }
    }
    let mut out = String::new();
    std::io::Read::read_to_string(&mut child.stdout.take()?, &mut out).ok()?;
    let value = out.split("__RAPHAEL_PATH__").nth(1)?.trim();
    (!value.is_empty() && value.contains('/')).then(|| value.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_login_shell_says_a_path_with_the_system_folders() {
        if let Some(path) = login_path() {
            assert!(path.split(':').any(|part| part == "/usr/bin"), "{path}");
        }
    }
}
