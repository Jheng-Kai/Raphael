# Adapted from milind-soni/OpenMausBot (Apache-2.0), with changes; see core/packaging/licenses/NOTICES.md.
FROM docker.io/trycua/xfce-cua@sha256:274eb636f5cf3fc58f705916ee72b7a701270b3877369d08533a385c5325be9b AS layer14
USER root
COPY desktop/ /opt/raphael-desktop/
RUN set -eux; \
    install -d -o cua -g cua /home/cua/team /home/cua/.config/xfce4/xfconf/xfce-perchannel-xml; \
    install -o cua -g cua /opt/raphael-desktop/xfce4-panel.xml /opt/raphael-desktop/xfce4-desktop.xml /home/cua/.config/xfce4/xfconf/xfce-perchannel-xml/; \
    install -d -o cua -g cua /home/cua/.config/xfce4/panel; \
    for panel in 0 1 2 3 4 5; do \
      for item in '1 browser' '2 files' '3 terminal'; do \
        set -- $item; \
        launcher=$((panel * 3 + $1)); \
        install -d -o cua -g cua "/home/cua/.config/xfce4/panel/launcher-$launcher"; \
        install -o cua -g cua "/opt/raphael-desktop/$2.desktop" "/home/cua/.config/xfce4/panel/launcher-$launcher/"; \
      done; \
    done; \
    install -m 0755 /opt/raphael-desktop/raphael-browser /usr/local/bin/raphael-browser; \
    install -m 0755 /opt/raphael-desktop/raphael-seat-browser /usr/local/bin/raphael-seat-browser; \
    install -m 0755 /opt/raphael-desktop/prepare-desktop /usr/local/bin/prepare-raphael-desktop; \
    install -d -o cua -g cua /home/cua/.local /home/cua/.local/share /home/cua/.local/share/applications /home/cua/.config/autostart; \
    install -o cua -g cua /opt/raphael-desktop/browser.desktop /home/cua/.local/share/applications/raphael-browser.desktop; \
    install -o cua -g cua /opt/raphael-desktop/prepare-desktop.desktop /home/cua/.config/autostart/; \
    printf '[Default Applications]\nx-scheme-handler/http=raphael-browser.desktop\nx-scheme-handler/https=raphael-browser.desktop\ntext/html=raphael-browser.desktop\n' > /home/cua/.config/mimeapps.list; \
    chown cua:cua /home/cua/.config/mimeapps.list; \
    for app in pulseaudio xfce4-pulseaudio-plugin; do \
      printf '[Desktop Entry]\nType=Application\nName=Disabled audio startup\nHidden=true\n' > "/home/cua/.config/autostart/$app.desktop"; \
    done
COPY THIRD_PARTY_NOTICES.txt /usr/local/share/licenses/raphael/THIRD_PARTY_NOTICES.txt
COPY Apache-2.0.txt /usr/local/share/licenses/raphael/Apache-2.0.txt
RUN set -eux; \
    arch="$(uname -m)"; \
    case "$arch" in \
      x86_64) wheel_url='https://files.pythonhosted.org/packages/3b/b0/97f6d8828b8a6ca3649ad7150ddbc23addde56f014c9bd407876484ecb8d/cua_driver-0.37.0-py3-none-manylinux_2_31_x86_64.whl'; wheel_sha='e530ee36226d99516ef7ec696ba31d516e487ae5e5effdd5e2610c56af3eee19'; wheel_path='/tmp/cua_driver-0.37.0-py3-none-manylinux_2_31_x86_64.whl'; lib_triplet='x86_64-linux-gnu' ;; \
      aarch64|arm64) wheel_url='https://files.pythonhosted.org/packages/dc/33/81e2531353837f80358fbf56629a74f50d7f097af4b5f67626b0afce2d61/cua_driver-0.37.0-py3-none-manylinux_2_31_aarch64.whl'; wheel_sha='1a0103fd7fa5e9d51ee3ce26d502eb4187702282b3f4bcf1e9c09c6ce9f9d558'; wheel_path='/tmp/cua_driver-0.37.0-py3-none-manylinux_2_31_aarch64.whl'; lib_triplet='aarch64-linux-gnu' ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    for ssl_lib in "/lib/$lib_triplet/libssl.so.3" "/lib/$lib_triplet/libcrypto.so.3"; do \
      if [ -e "$ssl_lib" ] && [ ! -s "$ssl_lib" ]; then \
        echo "pinned base image is defective on $arch: $ssl_lib is zero bytes, so curl cannot start — re-pull or replace the base image instead of debugging the wheel download" >&2; \
        exit 1; \
      fi; \
    done; \
    curl -fsSL "$wheel_url" -o "$wheel_path"; \
    echo "$wheel_sha  $wheel_path" | sha256sum -c -; \
    /opt/venv/bin/python -m pip install --no-cache-dir --force-reinstall --no-deps "$wheel_path"; \
    rm -f "$wheel_path"; \
    driver_bin="$(find /opt/venv/lib -path '*/cua_driver/bin/cua-driver' -type f -print -quit)"; \
    test -n "$driver_bin"; \
    install -D -m 0755 "$driver_bin" /usr/local/libexec/raphael/cua-driver; \
    install -d -o cua -g cua -m 0700 /home/cua/workspace; \
    test "$(/usr/local/libexec/raphael/cua-driver --version)" = "cua-driver 0.37.0"
# Install before XFCE starts so the panel and window manager see the font too.
# Noto Sans CJK JP is distributed under the SIL Open Font License 1.1.
RUN set -eux; \
    install -d -m 0755 /usr/local/share/fonts; \
    curl -fsSL 'https://raw.githubusercontent.com/notofonts/noto-cjk/165c01b46ea533872e002e0785ff17e44f6d97d8/Sans/OTF/Japanese/NotoSansCJKjp-Regular.otf' -o /usr/local/share/fonts/NotoSansCJKjp-Regular.otf; \
    echo '68a3fc98800b2a27b371f2fb79991daf3633bd89309d4ffaa6946fd587f375b5  /usr/local/share/fonts/NotoSansCJKjp-Regular.otf' | sha256sum -c -; \
    chmod 0644 /usr/local/share/fonts/NotoSansCJKjp-Regular.otf; \
    install -d -m 0755 /usr/local/share/licenses/noto-cjk; \
    curl -fsSL 'https://raw.githubusercontent.com/notofonts/noto-cjk/165c01b46ea533872e002e0785ff17e44f6d97d8/LICENSE' -o /usr/local/share/licenses/noto-cjk/OFL.txt; \
    echo '6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2  /usr/local/share/licenses/noto-cjk/OFL.txt' | sha256sum -c -; \
    fc-cache -f
RUN printf '%s\n' \
      '#!/bin/sh' \
      'set -eu' \
      'workspace=/home/cua/workspace' \
      'profiles="$workspace/.browser-profiles"' \
      'mkdir -p "$profiles/google-chrome" "$profiles/chromium" "$profiles/mozilla" "$HOME/.config"' \
      'if ! chmod 0700 "$workspace" "$profiles" "$profiles/google-chrome" "$profiles/chromium" "$profiles/mozilla" 2>/dev/null; then' \
      '  for directory in "$workspace" "$profiles" "$profiles/google-chrome" "$profiles/chromium" "$profiles/mozilla"; do' \
      '    test -r "$directory" && test -w "$directory" && test -x "$directory"' \
      '  done' \
      'fi' \
      'migrate_profile() {' \
      '  source="$1"' \
      '  target="$profiles/$2"' \
      '  if [ -d "$source" ] && [ ! -L "$source" ] && [ -z "$(find "$target" -mindepth 1 -print -quit)" ]; then' \
      '    cp -a "$source"/. "$target"/' \
      '  fi' \
      '  rm -rf "$source"' \
      '  ln -s "$target" "$source"' \
      '}' \
      'migrate_profile "$HOME/.config/google-chrome" google-chrome' \
      'migrate_profile "$HOME/.config/chromium" chromium' \
      'migrate_profile "$HOME/.mozilla" mozilla' \
      'find "$profiles" \( -name SingletonLock -o -name SingletonSocket -o -name SingletonCookie -o -name .parentlock -o -name lock -type l \) -delete' \
      > /usr/local/bin/prepare-raphael-workspace.sh \
    && chmod 0755 /usr/local/bin/prepare-raphael-workspace.sh
# A bot's own desktop: a 200 ms (not 800) watch for windows an action opens still sees a browser's popups; no cursor glide; plain logs.
RUN printf '%s\n' \
      '#!/bin/sh' \
      '/usr/local/bin/prepare-raphael-workspace.sh' \
      'attempt=0' \
      'until DISPLAY=:1 xset q >/dev/null 2>&1; do' \
      '  attempt=$((attempt + 1))' \
      '  if [ "$attempt" -ge 45 ]; then echo "X display :1 did not become ready within 45 seconds" >&2; exit 1; fi' \
      '  sleep 1' \
      'done' \
      'overlay_flag=' \
      'if /usr/local/libexec/raphael/cua-driver serve --help 2>&1 | grep -q -- --no-overlay; then overlay_flag=--no-overlay; fi' \
      'exec env CUA_DRIVER_INSTALL_CHANNEL=python_package CUA_DRIVER_RS_TELEMETRY_ENABLED=0 CUA_DRIVER_WINDOW_CHANGE_TIMEOUT_MS=200 CUA_DRIVER_BROWSER_NO_SANDBOX=1 CUA_DRIVER_BROWSER_PROFILE_ROOT=/home/cua/workspace/.browser-profiles/driver NO_COLOR=1 /usr/local/libexec/raphael/cua-driver serve --socket /run/user/1000/raphael-cua.sock --permission-mode standard --grant existing-profile --cursor-reduced-motion on $overlay_flag' \
      > /usr/local/bin/start-raphael-cua-driver.sh \
    && chmod 0755 /usr/local/bin/start-raphael-cua-driver.sh
RUN printf '%s\n' \
      '' \
      '[program:raphael-cua-driver]' \
      'command=/usr/local/bin/start-raphael-cua-driver.sh' \
      'user=cua' \
      'environment=HOME="/home/cua",USER="cua",DISPLAY=":1"' \
      'autorestart=true' \
      'startsecs=2' \
      'stdout_logfile=/var/log/supervisor/cua-driver.log' \
      'stderr_logfile=/var/log/supervisor/cua-driver.error.log' \
      'priority=30' \
      >> /etc/supervisor/supervisord.conf
# The driver's page tools use a root-owned browser. Layer 14 checks both driver candidates; layer 15 keeps Chrome,
# the first candidate. With only SETUID and SETGID available, the browser uses the container as its sandbox.
# A Chromium-family browser opens every new window beside its first, whatever screen the
# pointer is on, and the driver has no tool that moves one: wmctrl puts a member's window on its own screen.
# The desktop draws its picture through gdk-pixbuf, which reads SVG only with librsvg's loader: without it the
# town (five SVG drawings) was never drawn and the desktop stayed one flat colour.
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends chromium tigervnc-scraping-server wmctrl librsvg2-common; \
    rm -rf /var/lib/apt/lists/*; \
    printf 'export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox --test-type"\n' > /etc/chromium.d/raphael-container; \
    chromium --version; \
    test -n "$(find /usr/lib -name 'libpixbufloader-svg.so' -print -quit)"
# What a bot's computer has from its first start. The computer's user may use sudo without a password (the base image
# allows it, and the container keeps SETUID and SETGID, which are left open), but a system package
# added by hand is lost when the computer is made again: what its work is likely to reach for is here. The base
# already has curl, ffmpeg, node and Python 3.13.
# The CJK and emoji fonts are Debian's: until now only the Japanese cut was there, and Chinese was drawn in its shapes.
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends git wget zip unzip jq ripgrep npm sqlite3 poppler-utils build-essential \
      less nano tree file fonts-noto-cjk fonts-noto-color-emoji; \
    rm -rf /var/lib/apt/lists/*; \
    fc-cache -f; \
    git --version; npm --version; rg --version | head -n 1
# Google's own Chrome is the members' browser where Google builds one (amd64): it is what an owner signs in to
# Google with, and it is taken from Google's own repository, signed with Google's key, at the version that is
# current when the image is built. Google built none for arm64 Linux then: layer 14, the last step, takes it there.
RUN set -eux; \
    if [ "$(dpkg --print-architecture)" = amd64 ]; then \
      curl -fsSL https://dl.google.com/linux/linux_signing_key.pub -o /usr/share/keyrings/google-linux.asc; \
      printf 'deb [arch=amd64 signed-by=/usr/share/keyrings/google-linux.asc] https://dl.google.com/linux/chrome/deb/ stable main\n' > /etc/apt/sources.list.d/raphael-google-chrome.list; \
      apt-get update; \
      apt-get install -y --no-install-recommends google-chrome-stable; \
      rm -rf /var/lib/apt/lists/* /etc/apt/sources.list.d/raphael-google-chrome.list; \
      /opt/google/chrome/chrome --version; \
    fi
# What the members' browser keeps, and whose it is, as the browser's own policy: it holds whatever a profile says and
# whether or not the profile could be written. Every member reads the one profile. So the browser is never signed in
# to as a browser and never syncs: an owner who signs in to Google on a page is otherwise offered "Turn on sync",
# and their own saved passwords, history and bookmarks would come down into a profile every member reads. And it
# keeps no password, card or address that is typed into it. Signing in to a site is untouched: that is a cookie.
RUN set -eux; \
    for folder in /etc/opt/chrome/policies/managed /etc/chromium/policies/managed; do \
      install -d -m 0755 "$folder"; \
      printf '%s\n' '{"BrowserSignin": 0, "SyncDisabled": true, "PasswordManagerEnabled": false, "AutofillCreditCardEnabled": false, "AutofillAddressEnabled": false}' > "$folder/raphael.json"; \
      chmod 0644 "$folder/raphael.json"; \
      /usr/bin/python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$folder/raphael.json"; \
    done
# Firefox ESR came with the base image and is no one's browser here: the members' is Google's Chrome (on arm64 from
# layer 14) and the driver's is Chromium where there is no Chrome, so a second browser was only a place an owner
# would sign in for nobody. Purging it also takes its
# alternatives, its menu entry and its mime registrations; what the base put beside it that no package owns (and
# XFCE's own helper entry for it, which only lists it among the applications to prefer) is removed by name.
# The base's own layer still holds the files, so this makes the image no smaller: it removes the browser, not the
# bytes. The two scripts that still named Firefox (the workspace's profile folders, and the last
# fallback of raphael-browser) are patched here, in the image, and not in desktop/ or the step that wrote them:
# any change to desktop/ or to an earlier step makes every step after it run again, and a PC that built layer 9
# would download Chrome and the packages anew. A profile folder an existing workspace already has is the owner's
# and stays.
RUN set -eux; \
    apt-get purge -y --auto-remove firefox-esr; \
    rm -rf /etc/firefox-esr /usr/lib/mozilla /usr/lib/firefox-esr /usr/share/xfce4/helpers/firefox.desktop /home/cua/.mozilla; \
    sed -i -e '/migrate_profile "\$HOME\/\.mozilla" mozilla/d' -e 's# "\$profiles/mozilla"##g' \
      -e 's/ -o -name \.parentlock -o -name lock -type l//' /usr/local/bin/prepare-raphael-workspace.sh; \
    sed -i 's|^exec firefox "\$@"$|echo "raphael-browser: this computer has no browser" >\&2; exit 1|' /usr/local/bin/raphael-browser; \
    sh -n /usr/local/bin/prepare-raphael-workspace.sh; \
    sh -n /usr/local/bin/raphael-browser; \
    test -z "$(grep -il -e mozilla -e parentlock /usr/local/bin/prepare-raphael-workspace.sh || true)"; \
    test -z "$(grep -il firefox /usr/local/bin/raphael-browser /usr/share/applications/mimeinfo.cache || true)"; \
    test -z "$(dpkg-divert --list | grep -i firefox || true)"; \
    test -z "$(dpkg -l | grep -i firefox || true)"; \
    test -z "$(command -v firefox || command -v firefox-esr || true)"; \
    test ! -e /usr/share/applications/firefox-esr.desktop; \
    test -z "$(grep -ril firefox /usr/share/xfce4/helpers || true)"; \
    /usr/lib/chromium/chromium --version
# The desktop says which browser it opens, and each of its ways to a browser opens the computer's own.
# Measured on layer 8: the panel's launcher wore a globe
# named "Browser" over Google Chrome; XFCE's own "Web Browser" named a helper that does not exist and asked which
# application to prefer; the menu's Google Chrome and x-www-browser could not start at all (Chrome's own entry makes
# a sandbox, and nothing in a computer can); the menu's Chromium and Firefox were each a second browser with a
# profile of its own, where an owner signs in for nobody. So: the launcher and the menu's one browser carry the
# browser's own name and mark; the helper, the other browser entries and x-www-browser all start raphael-browser.
# Named here and not in desktop/: which browser there is, is known only once the steps above have run.
RUN set -eux; \
    if [ -x /opt/google/chrome/chrome ]; then name='Google Chrome' icon=google-chrome; else name=Chromium icon=chromium; fi; \
    test -e "/usr/share/icons/hicolor/48x48/apps/$icon.png"; \
    for file in /home/cua/.config/xfce4/panel/launcher-*/browser.desktop /home/cua/.local/share/applications/raphael-browser.desktop; do \
      sed -i -e "s/^Name=.*/Name=$name/" -e "s/^Icon=.*/Icon=$icon/" "$file"; \
      grep -qx "Icon=$icon" "$file"; \
    done; \
    printf '%s\n' '[Desktop Entry]' 'Version=1.0' 'Type=X-XFCE-Helper' "Name=$name" "Icon=$icon" 'StartupNotify=true' \
      'X-XFCE-Binaries=raphael-browser;' 'X-XFCE-Category=WebBrowser' 'X-XFCE-Commands=%B;' 'X-XFCE-CommandsWithParameter=%B "%s";' \
      > /usr/share/xfce4/helpers/raphael-browser.desktop; \
    sed -i 's/^WebBrowser=.*/WebBrowser=raphael-browser/' /home/cua/.config/xfce4/helpers.rc; \
    grep -qx 'WebBrowser=raphael-browser' /home/cua/.config/xfce4/helpers.rc; \
    for entry in google-chrome com.google.Chrome chromium; do \
      if [ -e "/usr/share/applications/$entry.desktop" ]; then \
        printf '%s\n' '[Desktop Entry]' 'Type=Application' "Name=$name" 'Exec=raphael-browser %U' "Icon=$icon" 'Terminal=false' 'NoDisplay=true' \
          > "/home/cua/.local/share/applications/$entry.desktop"; \
      fi; \
    done; \
    chown cua:cua /home/cua/.config/xfce4/helpers.rc /home/cua/.config/xfce4/panel/launcher-*/browser.desktop /home/cua/.local/share/applications/*.desktop; \
    for link in x-www-browser gnome-www-browser; do \
      update-alternatives --install "/usr/bin/$link" "$link" /usr/local/bin/raphael-browser 500; \
    done; \
    test "$(readlink -f /usr/bin/x-www-browser)" = /usr/local/bin/raphael-browser
# The helper is standard library only: Debian's Python runs it without anything from /opt/venv.
# Its X readiness wait also handles supervisor starting before the X socket is ready.
# Without CAP_KILL, supervisor only restarts what exits; the helper ends its own children.
# Nothing may call supervisorctl stop or restart in a computer.
# A program that fails to start startretries times is FATAL for good, because nothing here can start it again:
# the screens are retried for as long as the computer runs.
RUN install -m 0755 /opt/raphael-desktop/start-novnc.sh /usr/local/bin/start-novnc.sh; \
    printf '%s\n' \
      '' \
      '[program:raphael-screens]' \
      'command=/usr/bin/python3 /opt/raphael-desktop/screens.py' \
      'user=cua' \
      'environment=HOME="/home/cua",USER="cua",DISPLAY=":1"' \
      'autorestart=true' \
      'startsecs=2' \
      'startretries=1000000' \
      'stdout_logfile=/var/log/supervisor/screens.log' \
      'stderr_logfile=/var/log/supervisor/screens.error.log' \
      'priority=25' \
      >> /etc/supervisor/supervisord.conf
# Layer 11. Two scripts of the image are
# replaced by the ones in layer11/: raphael-seat-browser, which waited 15 s for a browser's first window and 5 s for it
# to settle where a loaded PC took 13 to 41 s (it now waits a minute and 30 s, by the clock and not by a count of looks),
# and screens.py, which now writes the panels' configuration in the order of dependence (what a panel holds before the
# panel, the list of panels last) and restarts panels that stay empty (a panel was seen 12 px wide for twenty seconds and
# more). They are in layer11/ and not in desktop/ for the reason the step above gives: any change to
# desktop/ or to a step before this one makes every step after it run again, and a PC that built layer 10 would download
# Chrome and the packages anew. desktop/raphael-seat-browser and desktop/screens.py stay as layer 10 had them, byte for
# byte, and are what this step writes over; nothing reads them but this build.
COPY layer11/ /opt/raphael-layer11/
RUN set -eux; \
    install -m 0755 /opt/raphael-layer11/raphael-seat-browser /usr/local/bin/raphael-seat-browser; \
    install -m 0644 /opt/raphael-layer11/screens.py /opt/raphael-desktop/screens.py; \
    sh -n /usr/local/bin/raphael-seat-browser; \
    /usr/bin/python3 -c 'import ast, sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())' /opt/raphael-desktop/screens.py; \
    rm -rf /opt/raphael-layer11
# Layer 12. The members never open tabs; a minimized window could not be found again, and a seat's window could show an empty page whose tab and address
# read data:text/html,<title>raphael-seat-...</title>. A screen is a desktop a person can use. Each panel has a button
# for each window of its own screen beside its three launchers (screens.py writes it for every screen, xfce4-panel.xml
# for the first), so a minimized window comes back. The Browser
# icon is a dock's (raphael-browser): it brings the screen's window of the browser back with a new tab and makes a window
# only when the screen has none. A seat's new window shows the new tab page once it has been found by its marker
# (raphael-seat-browser), and the tabs of one window of the browser are listed, opened and brought to the front through
# the browser's own DevTools port (raphael-browser-tabs), which the members' tab tools use. As with layer 11, these are
# copies in layer12/ written over what the earlier steps installed, so a PC that built layer 11 reruns only this step;
# layer11/ and desktop/ stay byte for byte, and nothing reads their copies of these files but the steps that write them.
COPY layer12/ /opt/raphael-layer12/
RUN set -eux; \
    install -m 0755 /opt/raphael-layer12/raphael-seat-browser /usr/local/bin/raphael-seat-browser; \
    install -m 0755 /opt/raphael-layer12/raphael-browser /usr/local/bin/raphael-browser; \
    install -m 0755 /opt/raphael-layer12/raphael-browser-tabs /usr/local/bin/raphael-browser-tabs; \
    install -m 0644 /opt/raphael-layer12/screens.py /opt/raphael-desktop/screens.py; \
    install -o cua -g cua -m 0644 /opt/raphael-layer12/xfce4-panel.xml /home/cua/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml; \
    sh -n /usr/local/bin/raphael-seat-browser; \
    sh -n /usr/local/bin/raphael-browser; \
    for script in /opt/raphael-desktop/screens.py /usr/local/bin/raphael-browser-tabs; do \
      /usr/bin/python3 -c 'import ast, sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())' "$script"; \
    done; \
    /usr/bin/python3 -c 'import sys, xml.dom.minidom; xml.dom.minidom.parse(sys.argv[1])' /home/cua/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml; \
    test -z "$(grep -il firefox /usr/local/bin/raphael-browser || true)"; \
    rm -rf /opt/raphael-layer12
# Layer 14. Google now builds its Chrome for arm64 Linux as well (its repository lists amd64 and arm64), so the members'
# browser is Google's own Chrome on every computer, as it has been on amd64: the browser an owner signs in to Google
# with, under Google's own name, mark and defaults. The Chrome step above takes it only on amd64; it and every other
# step above stay as they were (a comment is no part of a step), so a PC that built layer 13 runs only this one, and on
# amd64, where Chrome is already there, it does nothing but its checks. Where Chrome is missing it is taken as the amd64
# step takes it (Google's repository, Google's key, the version current at the build) and the desktop is named for it
# again as the layer 9 step names it: the launchers, the menu's one browser, XFCE's Web Browser and the menu's other
# browser entries. raphael-browser, raphael-seat-browser and raphael-browser-tabs (layer 12) take Chrome wherever it is
# installed, and the managed policy above is written for Chrome on every architecture. Debian's Chromium stays: the
# driver takes Google's Chrome first for a browser of its own, as on amd64, and Chromium only where there is none.
# Chromium's profiles are not carried into Chrome: the workspace's preparation (layer14/prepare-raphael-workspace.sh,
# installed only here) removes them once from each workspace, the members' sign-ins with them, and keeps the rest.
COPY layer14/ /opt/raphael-layer14/
RUN set -eux; \
    if [ ! -x /opt/google/chrome/chrome ]; then \
      curl -fsSL https://dl.google.com/linux/linux_signing_key.pub -o /usr/share/keyrings/google-linux.asc; \
      printf 'deb [arch=%s signed-by=/usr/share/keyrings/google-linux.asc] https://dl.google.com/linux/chrome/deb/ stable main\n' "$(dpkg --print-architecture)" > /etc/apt/sources.list.d/raphael-google-chrome.list; \
      apt-get update; \
      apt-get install -y --no-install-recommends google-chrome-stable; \
      rm -rf /var/lib/apt/lists/* /etc/apt/sources.list.d/raphael-google-chrome.list; \
      install -m 0755 /opt/raphael-layer14/prepare-raphael-workspace.sh /usr/local/bin/prepare-raphael-workspace.sh; \
      name='Google Chrome' icon=google-chrome; \
      for file in /home/cua/.config/xfce4/panel/launcher-*/browser.desktop /home/cua/.local/share/applications/raphael-browser.desktop; do \
        sed -i -e "s/^Name=.*/Name=$name/" -e "s/^Icon=.*/Icon=$icon/" "$file"; \
      done; \
      printf '%s\n' '[Desktop Entry]' 'Version=1.0' 'Type=X-XFCE-Helper' "Name=$name" "Icon=$icon" 'StartupNotify=true' \
        'X-XFCE-Binaries=raphael-browser;' 'X-XFCE-Category=WebBrowser' 'X-XFCE-Commands=%B;' 'X-XFCE-CommandsWithParameter=%B "%s";' \
        > /usr/share/xfce4/helpers/raphael-browser.desktop; \
      for entry in google-chrome com.google.Chrome chromium; do \
        if [ -e "/usr/share/applications/$entry.desktop" ]; then \
          printf '%s\n' '[Desktop Entry]' 'Type=Application' "Name=$name" 'Exec=raphael-browser %U' "Icon=$icon" 'Terminal=false' 'NoDisplay=true' \
            > "/home/cua/.local/share/applications/$entry.desktop"; \
        fi; \
      done; \
      chown cua:cua /home/cua/.config/xfce4/panel/launcher-*/browser.desktop /home/cua/.local/share/applications/*.desktop; \
      for link in x-www-browser gnome-www-browser; do \
        update-alternatives --install "/usr/bin/$link" "$link" /usr/local/bin/raphael-browser 500; \
      done; \
    fi; \
    /opt/google/chrome/chrome --version; \
    test -x /usr/bin/google-chrome-stable; \
    test -x /opt/google/chrome/google-chrome; \
    test -e /usr/share/icons/hicolor/48x48/apps/google-chrome.png; \
    for file in /home/cua/.config/xfce4/panel/launcher-*/browser.desktop /home/cua/.local/share/applications/raphael-browser.desktop; do \
      grep -qx 'Name=Google Chrome' "$file"; \
      grep -qx 'Icon=google-chrome' "$file"; \
    done; \
    grep -qx 'Name=Google Chrome' /usr/share/xfce4/helpers/raphael-browser.desktop; \
    grep -qx 'WebBrowser=raphael-browser' /home/cua/.config/xfce4/helpers.rc; \
    for entry in google-chrome com.google.Chrome chromium; do \
      if [ -e "/usr/share/applications/$entry.desktop" ]; then \
        grep -qx 'Exec=raphael-browser %U' "/home/cua/.local/share/applications/$entry.desktop"; \
        grep -qx 'NoDisplay=true' "/home/cua/.local/share/applications/$entry.desktop"; \
      fi; \
    done; \
    test "$(readlink -f /usr/bin/x-www-browser)" = /usr/local/bin/raphael-browser; \
    cmp /etc/opt/chrome/policies/managed/raphael.json /etc/chromium/policies/managed/raphael.json; \
    /usr/bin/python3 -c 'import json,sys; json.load(open(sys.argv[1]))' /etc/opt/chrome/policies/managed/raphael.json; \
    sh -n /usr/local/bin/prepare-raphael-workspace.sh; \
    /usr/lib/chromium/chromium --version; \
    rm -rf /opt/raphael-layer14
LABEL org.raphael.computer="1" \
      org.raphael.computer.driver="0.37.0" \
      org.raphael.computer.base="docker.io/trycua/xfce-cua@sha256:274eb636f5cf3fc58f705916ee72b7a701270b3877369d08533a385c5325be9b" \
      org.raphael.computer.layer="14"

FROM layer14 AS computer-rootfs
# The driver already prefers the root-owned Chrome launcher. The desktop and driver both supply their existing
# no-sandbox flags. Keep the desktop, Python runtimes, and coding tools while letting apt retain their dependencies.
COPY layer15/ /opt/raphael-layer15/
RUN set -eux; \
    install -m 0755 /opt/raphael-layer15/prune-packages.sh /tmp/raphael-prune-packages.sh; \
    /tmp/raphael-prune-packages.sh; \
    rm -rf /tmp/raphael-prune-packages.sh /opt/raphael-layer15; \
    sed -i -e 's/Google Chrome (amd64 images only)/Google Chrome (amd64 and arm64 images)/' \
      -e 's/build-essential, /make, /' /usr/local/share/licenses/raphael/THIRD_PARTY_NOTICES.txt; \
    install -d -m 0700 -o cua -g cua /run/user/1000; \
    install -d -m 1777 /tmp/.X11-unix; \
    install -d /var/log/supervisor; \
    test -s /etc/supervisor/supervisord.conf; \
    supervisord --version

# Copy the merged filesystem, then restore the layer 14 metadata that startup and docker exec both need.
FROM scratch
COPY --from=computer-rootfs / /
ENV PATH=/opt/venv/bin:/usr/local/bin:/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin \
    DEBIAN_FRONTEND=noninteractive \
    HOME=/home/cua \
    DISPLAY=:1 \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus \
    VNC_PORT=5901 \
    NOVNC_PORT=6901 \
    VNC_RESOLUTION=1280x900 \
    VNC_COL_DEPTH=24
WORKDIR /home/cua
USER root
EXPOSE 5901 6901
STOPSIGNAL SIGTERM
CMD ["supervisord", "-n", "-c", "/etc/supervisor/supervisord.conf"]
LABEL org.raphael.computer="1" \
      org.raphael.computer.driver="0.37.0" \
      org.raphael.computer.base="docker.io/trycua/xfce-cua@sha256:274eb636f5cf3fc58f705916ee72b7a701270b3877369d08533a385c5325be9b" \
      org.raphael.computer.layer="15"
