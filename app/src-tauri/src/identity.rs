use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

use tauri::utils::config::{AppDirectoriesOverride, Config};

#[derive(Debug, PartialEq, Eq)]
pub struct Identity {
    pub identifier_suffix: &'static str,
    pub folder: &'static str,
    pub autostart_name: &'static str,
}

pub const RELEASE: Identity = Identity {
    identifier_suffix: "",
    folder: "Raphael",
    autostart_name: "Raphael",
};

pub const DEVELOPMENT: Identity = Identity {
    identifier_suffix: ".dev",
    folder: "Raphael Dev",
    autostart_name: "Raphael Dev",
};

pub const fn current() -> &'static Identity {
    for_build(cfg!(debug_assertions), option_env!("RAPHAEL_IDENTITY"))
}

const fn for_build(debug: bool, requested: Option<&str>) -> &'static Identity {
    if !debug || matches!(requested, Some(value) if matches!(value.as_bytes(), b"release")) {
        &RELEASE
    } else {
        &DEVELOPMENT
    }
}

impl Identity {
    pub fn apply(&self, config: &mut Config) {
        if self == &RELEASE {
            return;
        }
        config.identifier.push_str(self.identifier_suffix);
        match config.app.app_directories_override.as_mut() {
            Some(AppDirectoriesOverride::Root(root)) => *root = self.rename(root),
            Some(AppDirectoriesOverride::Directories(dirs)) => {
                for dir in [
                    &mut dirs.config,
                    &mut dirs.data,
                    &mut dirs.local_data,
                    &mut dirs.cache,
                    &mut dirs.log,
                ]
                .into_iter()
                .flatten()
                {
                    *dir = self.rename(dir);
                }
            }
            None => {}
        }
    }

    fn rename(&self, path: &Path) -> PathBuf {
        path.components()
            .map(|component| match component {
                Component::Normal(name) if name == RELEASE.folder => {
                    Component::Normal(self.folder.as_ref())
                }
                other => other,
            })
            .collect()
    }

    pub fn data_env(
        &self,
        data_dir: Option<OsString>,
        models_dir: Option<OsString>,
        appdata: Option<OsString>,
        local_appdata: Option<OsString>,
    ) -> Vec<(&'static str, PathBuf)> {
        let set = |value: &Option<OsString>| value.as_ref().is_some_and(|value| !value.is_empty());
        if self == &RELEASE || set(&data_dir) {
            return Vec::new();
        }
        let mut env = Vec::new();
        if let Some(appdata) = appdata.filter(|dir| !dir.is_empty()) {
            env.push(("RAPHAEL_DATA_DIR", Path::new(&appdata).join(self.folder)));
        }
        if !set(&models_dir)
            && let Some(local) = local_appdata.filter(|dir| !dir.is_empty())
        {
            env.push((
                "RAPHAEL_MODELS_DIR",
                Path::new(&local).join(RELEASE.folder).join("models"),
            ));
        }
        env
    }

    pub fn local_dir(
        &self,
        data_dir: Option<OsString>,
        local_appdata: Option<OsString>,
    ) -> Option<PathBuf> {
        if let Some(dir) = data_dir.filter(|dir| !dir.is_empty()) {
            return Some(PathBuf::from(dir));
        }
        let local = local_appdata.filter(|dir| !dir.is_empty())?;
        Some(Path::new(&local).join(self.folder))
    }
}

pub fn user_folders() -> (Option<OsString>, Option<OsString>) {
    #[cfg(windows)]
    {
        (
            std::env::var_os("APPDATA"),
            std::env::var_os("LOCALAPPDATA"),
        )
    }
    #[cfg(target_os = "macos")]
    {
        let support = std::env::var_os("HOME")
            .filter(|home| !home.is_empty())
            .map(|home| {
                Path::new(&home)
                    .join("Library")
                    .join("Application Support")
                    .into_os_string()
            });
        (support.clone(), support)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        (None, None)
    }
}

pub unsafe fn use_own_data(identity: &Identity) {
    let (roaming, local) = user_folders();
    let env = identity.data_env(
        std::env::var_os("RAPHAEL_DATA_DIR"),
        std::env::var_os("RAPHAEL_MODELS_DIR"),
        roaming,
        local,
    );
    for (name, value) in env {
        unsafe { std::env::set_var(name, value) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> Config {
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
    }

    fn directories(config: &Config) -> Vec<PathBuf> {
        match config.app.app_directories_override.as_ref() {
            Some(AppDirectoriesOverride::Directories(dirs)) => [
                &dirs.config,
                &dirs.data,
                &dirs.local_data,
                &dirs.cache,
                &dirs.log,
            ]
            .into_iter()
            .map(|dir| dir.clone().unwrap())
            .collect(),
            other => panic!("expected the folders one by one, not {other:?}"),
        }
    }

    #[test]
    fn only_an_explicit_release_request_changes_a_debug_builds_identity() {
        assert_eq!(for_build(true, None), &DEVELOPMENT);
        assert_eq!(for_build(true, Some("Release")), &DEVELOPMENT);
        assert_eq!(for_build(true, Some("release")), &RELEASE);
        assert_eq!(for_build(false, None), &RELEASE);
        assert_eq!(for_build(false, Some("dev")), &RELEASE);
    }

    #[test]
    fn the_release_keeps_what_the_config_says() {
        let mut release = config();
        RELEASE.apply(&mut release);
        assert_eq!(release.identifier, "app.raphael.desktop");
        assert_eq!(directories(&release), directories(&config()));
    }

    #[test]
    fn a_development_build_shares_no_lock_and_no_folder_with_the_release() {
        let release = config();
        let mut development = config();
        DEVELOPMENT.apply(&mut development);

        assert_eq!(development.identifier, "app.raphael.desktop.dev");
        let dev_dirs = directories(&development);
        assert_eq!(
            dev_dirs,
            [
                "$DATA/Raphael Dev",
                "$DATA/Raphael Dev",
                "$LOCALDATA/Raphael Dev",
                "$LOCALDATA/Raphael Dev/cache",
                "$LOCALDATA/Raphael Dev/logs",
            ]
            .map(PathBuf::from)
        );
        for dir in directories(&release) {
            assert!(!dev_dirs.contains(&dir), "{} is shared", dir.display());
        }
        assert_ne!(DEVELOPMENT.autostart_name, RELEASE.autostart_name);
        assert_ne!(DEVELOPMENT.folder, RELEASE.folder);
    }

    #[test]
    fn a_folder_that_only_contains_the_name_is_left_alone() {
        assert_eq!(
            DEVELOPMENT.rename(Path::new("$LOCALDATA/RaphaelTest/Raphael/logs")),
            Path::new("$LOCALDATA/RaphaelTest/Raphael Dev/logs")
        );
    }

    #[test]
    fn a_development_build_keeps_its_data_apart_and_reads_the_release_models() {
        let env = DEVELOPMENT.data_env(
            None,
            None,
            Some("C:/u/Roaming".into()),
            Some("C:/u/Local".into()),
        );
        assert_eq!(
            env,
            [
                (
                    "RAPHAEL_DATA_DIR",
                    PathBuf::from("C:/u/Roaming/Raphael Dev")
                ),
                (
                    "RAPHAEL_MODELS_DIR",
                    PathBuf::from("C:/u/Local/Raphael/models")
                ),
            ]
        );
        assert_eq!(
            DEVELOPMENT.data_env(
                Some("".into()),
                Some("".into()),
                Some("C:/u/Roaming".into()),
                Some("C:/u/Local".into()),
            ),
            env
        );
    }

    #[test]
    fn a_data_folder_chosen_by_the_caller_is_kept() {
        let appdata = || Some(OsString::from("C:/u/Roaming"));
        let local = || Some(OsString::from("C:/u/Local"));
        assert!(
            DEVELOPMENT
                .data_env(Some("D:/scratch".into()), None, appdata(), local())
                .is_empty()
        );
        assert_eq!(
            DEVELOPMENT.data_env(None, Some("D:/models".into()), appdata(), local()),
            [(
                "RAPHAEL_DATA_DIR",
                PathBuf::from("C:/u/Roaming/Raphael Dev")
            )]
        );
    }

    #[test]
    fn each_build_keeps_its_local_files_in_its_own_folder() {
        let local = || Some(OsString::from("C:/u/Local"));
        assert_eq!(
            DEVELOPMENT.local_dir(None, local()),
            Some(PathBuf::from("C:/u/Local/Raphael Dev"))
        );
        assert_eq!(
            RELEASE.local_dir(None, local()),
            Some(PathBuf::from("C:/u/Local/Raphael"))
        );
        assert_eq!(
            DEVELOPMENT.local_dir(Some("".into()), local()),
            Some(PathBuf::from("C:/u/Local/Raphael Dev"))
        );
        for identity in [&DEVELOPMENT, &RELEASE] {
            assert_eq!(
                identity.local_dir(Some("D:/scratch".into()), local()),
                Some(PathBuf::from("D:/scratch"))
            );
        }
        assert_eq!(DEVELOPMENT.local_dir(None, None), None);
        assert_eq!(DEVELOPMENT.local_dir(None, Some("".into())), None);
    }

    #[test]
    fn the_release_changes_no_environment() {
        assert!(
            RELEASE
                .data_env(None, None, Some("C:/r".into()), Some("C:/l".into()))
                .is_empty()
        );
    }
}
