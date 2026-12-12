# Releasing Raphael

This page is for the people who publish releases. To run Raphael from source, follow
[Build from source](../README.md#build-from-source).

## The release workflow

The release workflow is started by hand. It builds and verifies the Windows installer and the Apple silicon disk
image, with dependency notices and checksums. It starts only when a CI run has passed every layer on the same
commit, so the test suites run once, in CI. When no pull request did that for the commit, or its run skipped a
layer, run CI by hand on the commit first. Publishing requires the explicit `publish` input and a build of `main`
or a tag.

With both updater keys, the builders sign the Windows installer and Mac `.app.tar.gz`
with the release version. The Mac job verifies the archive against the public key and
checks the version inside the app. Publication collects both signatures in one
`latest.json`. If either key is absent, both installers still ship. The Windows job
warns once and records the skipped feed in `BUILD-INFO.txt`.

## One-time updater key setup

On Windows, install the locked dependencies in `app` and sign in to GitHub CLI with
permission to set Actions secrets for `Jheng-Kai/Raphael`. From the repository root run
the following command and enter a password at the hidden prompt.

```powershell
powershell -NoProfile -ExecutionPolicy RemoteSigned -File .\app\scripts\updater-key.ps1
```

The script creates the encrypted Tauri key in `%USERPROFILE%\.raphael-updater\` and uploads
`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` and
`RAPHAEL_UPDATER_PUBLIC_KEY` through standard input. If an upload fails, rerun with
`-UploadExisting` and the same password. Back up the private key and password securely.
Losing either prevents installed copies from updating. Use `-Force` only for an
intentional key replacement. Existing copies trust the public key they shipped with.

People on a build without an updater key install the first signed release by hand once
(Windows installer or Mac disk image). Subsequent signed releases are available from
About or through automatic updates. After an ad hoc–signed Mac update, Keychain asks
for access again because macOS sees a new signing identity.

## Building the macOS app by hand

To build the macOS app and disk image on a Mac, as the release workflow does:

```sh
cd Raphael/core
uv python install 3.12.14   # with uv 0.12.11, as in CI, so the notices match this Python build's libraries
uv sync --locked --group packaging
uv run --locked --no-sync python packaging/build.py
uv run --locked --no-sync python packaging/smoke.py --core dist/raphael-core/raphael-core
cd ../app
RAPHAEL_RELEASE_PLATFORM=macos-arm64 node scripts/collect-release-notices.mjs
CI=true APPLE_SIGNING_IDENTITY=- node scripts/tauri.mjs build --config src-tauri/tauri.release.conf.json \
  --config src-tauri/tauri.release.macos.conf.json --config src-tauri/tauri.release-no-updater.conf.json \
  --bundles app,dmg --ci -- --locked
```

The app and the `.dmg` are in `app/src-tauri/target/release/bundle/`. `CI=true` skips laying out the disk
image's Finder window, which needs Automation access to Finder. macOS treats every ad hoc–signed build (`-`)
as a new app, so grant Accessibility again after each rebuild, and remove the old entry first if the keys do not
respond.
