use serde_json::Value;
use std::collections::BTreeMap;
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const SHELL_TIMEOUT: Duration = Duration::from_secs(15);
const LAUNCHD_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
const NAMES: &[&str] = &[
    "PATH",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "COPILOT_HOME",
    "COPILOT_GITHUB_TOKEN",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "CURSOR_API_KEY",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "all_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
];
type Profile = BTreeMap<String, String>;
static LOGIN: OnceLock<LoginShell> = OnceLock::new();

struct LoginShell {
    shell: String,
    missing: Vec<&'static str>,
    profile: Mutex<Profile>,
}

impl LoginShell {
    fn new(shell: String, current: impl Fn(&str) -> Option<String>) -> Self {
        let missing = NAMES
            .iter()
            .copied()
            .filter(|key| match current(key) {
                Some(value) if !value.is_empty() => *key == "PATH" && value == LAUNCHD_PATH,
                _ => true,
            })
            .collect();
        Self {
            shell,
            missing,
            profile: Mutex::default(),
        }
    }

    fn refresh(&self) -> Option<Profile> {
        if self.missing.is_empty() {
            return Some(Profile::new());
        }
        let mut profile = self.profile.lock().ok()?;
        let values = self
            .missing
            .iter()
            .map(|key| format!("\"${{{key}-}}\""))
            .collect::<Vec<_>>()
            .join(" ");
        let script = format!("printf '\\000RAPHAEL_CLI\\000'; printf '%s\\000' {values}");
        let mut child = Command::new(&self.shell)
            .args(["-ilc", &script])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let mut stdout = child.stdout.take()?;
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut data = Vec::new();
            if stdout
                .by_ref()
                .take(1024 * 1024)
                .read_to_end(&mut data)
                .is_ok()
            {
                let _ = sender.send(data);
            }
        });
        let deadline = Instant::now() + SHELL_TIMEOUT;
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20))
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
            }
        }
        let data = receiver
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .ok()?;
        let mut fields = data
            .split(|byte| *byte == 0)
            .skip_while(|line| *line != b"RAPHAEL_CLI")
            .skip(1);
        let mut next = Profile::new();
        for &name in &self.missing {
            let value = std::str::from_utf8(fields.next()?).ok()?;
            if !value.is_empty() && (name != "PATH" || value.contains('/')) {
                next.insert(name.to_owned(), value.to_owned());
            }
        }
        fields.next()?;
        profile.clone_from(&next);
        Some(next)
    }
}

pub unsafe fn adopt_login_path() {
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|shell| shell.starts_with('/'))
        .unwrap_or_else(|| "/bin/zsh".to_owned());
    let login = LOGIN.get_or_init(|| LoginShell::new(shell, |name| std::env::var(name).ok()));
    if let Some(profile) = login.refresh()
        && let Some(path) = profile.get("PATH")
    {
        unsafe { std::env::set_var("PATH", path) };
    }
}

pub fn configure(command: &mut Command) {
    if let Some(login) = LOGIN.get()
        && let Ok(profile) = login.profile.lock()
        && let Ok(encoded) = serde_json::to_string(
            &login
                .missing
                .iter()
                .map(|key| (*key, profile.get(*key)))
                .collect::<BTreeMap<_, _>>(),
        )
    {
        command.env("RAPHAEL_CLI_SECRETS", encoded);
    }
}

pub async fn checked(method: &str, mut params: Value) -> Value {
    if matches!(method, "brains.cli" | "brains.cli_login") {
        let Some(args) = params.as_object_mut() else {
            return params;
        };
        args.remove("_cli_profile");
        let refresh = if method == "brains.cli_login" {
            args.get("cancel") != Some(&Value::Bool(true))
        } else {
            args.get("refresh") == Some(&Value::Bool(true))
        };
        if refresh
            && let Some(login) = LOGIN.get()
            && let Ok(Some(profile)) = tokio::task::spawn_blocking(move || login.refresh()).await
        {
            args.insert("_cli_profile".into(), serde_json::json!(profile));
        }
    }
    params
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn one_login_shell_read_keeps_the_application_environment_and_refreshes_missing_values() {
        let temp = tempfile::tempdir().unwrap();
        let shell = temp.path().join("shell");
        let script = |token: &str| {
            std::fs::write(&shell, format!("#!/bin/sh\nprintf 'banner\\n'\nexport PATH='/bin:/example folder' GH_TOKEN='{token}' HTTPS_PROXY=other unrelated=ignored\nprintf x >> \"$0.calls\"\neval \"$2\"\n")).unwrap();
            std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o700)).unwrap();
        };
        script("first");
        let login = LoginShell::new(shell.to_str().unwrap().to_owned(), |key| match key {
            "PATH" => Some(LAUNCHD_PATH.into()),
            "HTTPS_PROXY" => Some("keep".into()),
            _ => None,
        });
        let first = login.refresh().unwrap();
        assert_eq!(first["PATH"], "/bin:/example folder");
        assert_eq!(first["GH_TOKEN"], "first");
        assert!(!first.contains_key("HTTPS_PROXY") && !first.contains_key("unrelated"));
        script("second");
        assert_eq!(login.refresh().unwrap()["GH_TOKEN"], "second");
        assert_eq!(
            std::fs::read_to_string(temp.path().join("shell.calls")).unwrap(),
            "xx"
        );
    }

    #[tokio::test]
    async fn a_window_cannot_supply_its_own_login_environment() {
        let params = serde_json::json!({"_cli_profile":{"PATH":"wrong"}});
        assert_eq!(checked("brains.cli", params).await, serde_json::json!({}));
    }
}
