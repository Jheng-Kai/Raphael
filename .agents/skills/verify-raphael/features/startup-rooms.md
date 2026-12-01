# Startup rooms

R-PERF-13: the sidebar's first room snapshot cannot depend on a readiness event.
`createRoomsSection` retries the real room and roster reads after 100, 250, 500,
1000 and at most 2000 ms, until its first successful snapshot, including an empty
list. Detached sidebars stop retries. Success stops the startup timer; steady
state remains event-driven. A hidden-to-visible transition re-reads the snapshot
through the existing visibility gate. No page, setting, layout or migration changes.

The shell waits for a compatible `core.hello` before admitting calls or publishing
ready on first start or after a restart (R-START-09). `main_events` subscribes to
the supervisor's events and replays current readiness once for an already-ready
core. First start and successful restarts reach the same CoreReady consumers.
Notifications from a starting core reach existing subscribers in arrival order
just after its readiness event. The startup queue drops the oldest notification
when full and is discarded when the handshake fails, the core is replaced or it
refuses to open the database. Failures use the restart budget and its existing
unavailable notice. A refusal to open a newer database still reaches the startup
update screen (R-START-08). Optional core maintenance remains deferred. Buffered
replies and notifications from a replaced core are discarded.

R-START-10: before applying pending migrations, the core runs SQLite quick check
and writes a recovery point next to the database with the SQLite backup API. The core clears unfinished recovery drafts at startup and, while database work
runs, repeats its database notice every few seconds only while the work moves (a
statement running, a batch of backup pages copied, a migration step finished); the shell
restarts its handshake deadline on each one and on the notice that the work ended, so a core that is alive but stuck, or
stops reporting, is timed out. A failed backup
prevents migration. While it is written, a database lock, an I/O error, an interrupted
copy or a low-memory error is retried through the restart budget; a full disk, a
read-only or unopenable backup location, or any file error of the backup shows the
startup screen saying that no recovery copy could be saved.
Raphael keeps the three latest recovery points per schema version. A fresh empty
database needs no backup. If integrity or migration
fails, the startup notice shows the database path and localized recovery steps,
including the latest backup path when available. The same screen offers the signed
update action. File access errors, I/O and disk errors, and database locks, also during a
migration, use the restart budget: the core exits and the shell restarts it. During a migration only a file error of the
database's own folder or a disk condition does; any other file error of the migration's own code shows the recovery screen. The core, handshake and window
tests cover this path through a failed migration and a corrupt database.

R-START-14: opening a database at the current schema reads no whole file. Quick
check runs only before a migration or after a doubt, and a write-ahead log is read
in place: the core takes the committed schema from the file header and the page-one
images that the log's current generation committed (`_wal_versions`). On a 294 MB
database with a 47 MB log this took 43 ms, where copying both took 357 ms and quick
check 821 ms, more with a large search index. The whole file is checked about eight
seconds after start-up on a thread of its own (`check_integrity_later`), and the
check stops when the core closes. A failed check logs an error and leaves
`<database>.integrity-doubted`; the next start checks before opening and shows the
recovery screen if it fails again, and a passing check removes the marker.

R-START-15: start-up makes only the member homes that have no `SOUL.md` yet
(`sync_homes(existing_later=True)`). The others wait for `members.start` after the
grace: `_sync_homes_later` reads each member and its skills on the loop and writes
the home on a worker thread, again when the member or its skills changed meanwhile.
`_delete` waits for the write of that member's home, and `aclose` for the one under
way. On a synthetic team of 24 members with two skills each, building the members
service took 193 ms (569 ms the first time) and now takes 2 ms; the time grows with
the skills' files, which were all read, and each home's path, walked for links, and
more on a cold disk.

R-PERF-32: the window draws its last view before the core answers. `api.ts` `core`
answers the roster, the rooms, a member's conversations and a conversation's newest
page from `startup-snapshot.ts` (local storage under the app's version, no
pictures, 24 newest, 800,000 characters each) until the first answer of any core call or a CoreReady; the core
is not asked for those reads meanwhile, so the sidebar's first room snapshot
(R-PERF-13) succeeds at once and its retries never start. Every CoreReady consumer
reads again, and the conversation page reads its newest page whole (not a delta
from the kept page). If a window drew from what was kept and no CoreReady arrives
within 1.5 s of the first answer, `api.ts` delivers one. Settings are never served
from what was kept, so the database recovery and newer-data screens still come
from `settings.get`'s error; the owner's face and name are drawn from their own
kept copy meanwhile. R-PERF-33: pictures come from `picture-store.ts` (IndexedDB,
one entry per slot with its revision) before the core is asked, so neither the
kept roster nor a fresh one waits for a picture already seen.

The reads the first window makes once the core answers no longer hold its loop with
file, PortAudio or credential-store calls. R-PERF-34: overlapping `members.skills.list`
calls for one member and skill revision share one scan (`_skill_detail_reads` in
`capabilities.py`); the next call reads the files again. R-PERF-35: `audio.devices`
resolves the automatic microphone on a thread. R-PERF-36: `brains.cli` and
`usage.allowances` look for the CLI programs, sign-ins and model files on threads
(`discovery.py`, `allowances.py`). R-PERF-37: `connectors.status` reads the vault on a
thread, and the calendar overview reads `connectors.views()` instead of calling the
router.

R-START-12: when the log names a newer schema, the start-up check reads a private
copy in the system's temporary folder (`raphael-schema-*`). Its removal is tried
again for about 1.5 s, because Windows keeps a deleted file in its folder while
security software or the indexer holds it (`WinError 145`, the folder is not empty);
a copy that still cannot be removed is left with a warning and the core starts.
Before, that error ended the core and the shell restarted it, so calls made in that
second failed with "the core is not running". R-START-13: the core's stderr is
UTF-8 whatever the system code page, so a localized error reads in the shell's log.

R-PERF-28: the composer's folder button (and the + menu's add-folder row, which
asks it) shows once settings are read. A failed first read is retried with the
room list's backoff until the first answer, and every CoreReady reads again, so a
read made while the core restarted no longer hides the button until some setting
changes. R-PERF-29: a member's own folders (`local_folders`, asked on every reach
check and library view) no longer resolve every project folder; a gone folder or a
sleeping drive no longer stalls `members.library`. Neither does asking whether the
engine runs (`available`, from the idle monitor and the time zone refresh).

Manual launch must not suspend the main webview before its first successful show.
The shared show path resumes before showing and marks the successful first show;
subsequent minimize/hide behavior retains R-PERF-11. Explicit --autostart can still
sleep while staying in the tray. This is a structural safeguard: whether the owner
incident actually suspended before first show is not established by offline tests.

## Offline verification

From app/:

```powershell
node node_modules/vitest/vitest.mjs run scripts/look/native/native.test.mjs src/main/group-chats.test.ts --configLoader runner --maxWorkers=1
```

The room tests reproduce failed initial room/roster reads without CoreReady,
successful empty-list termination, detached sidebar termination and return from
hidden state. Native runner tests cover twenty independent launch plans,
request-versus-completion evidence and pre-CDP page instrumentation.
Rust webview_power tests protect manual startup and explicit autostart; commands
tests protect CoreReady's wire shape, the restarted-core mapping and the startup
notice. The `core_process` sidecar tests cover notifications immediately before
and after hello on first start and restart, a full startup queue, incompatible
versions, RPC errors, timeouts, stale replies and notifications, and the newer-data
refusal. The core's `test_main_startup.py` and `test_startup_latency.py` cover the
refusal router and deferred maintenance.

## Integrator-owned native acceptance

Build a fresh isolated debug bundle offline as documented in app/scripts/look/README.md,
then run from app/:

```powershell
npm.cmd run native -- startup-rooms
```

The runner uses the existing native workflow, real main entry/core/SQLite and fake
brain. Every launch has its own data and WebView2 directory and seeded three rooms.
Ten normal launches use first_run::start, without a CDP reload or viewport change.
Ten slow launches additionally delay core startup by three seconds and fail the
first rooms.list once through debug-native-only switches. The fault injection is
deliberate recovery coverage, not evidence that the owner's original failure was
caused by that same RPC error or by a three-second delay.

An initialization script records initial visibility, visibility transitions,
CoreReady page delivery, room rows and early errors/toasts. Native traces record
inactive/active requests, skipped pre-show suspension, suspension requests and
completion/decline, first successful show and successful core hello. Report fields
distinguish a suspension request from actual successful suspension. Unknown page
delivery/visibility remains null when the probe is unavailable.

Each launch requires a visible native main window, all three persisted room rows
within five seconds of first show/core readiness, and no runtime errors. Keep
report.json, startupCounts (ten expected per variant), per-launch startup evidence,
app.log/native.log, screenshots, contact sheets and read-only SQLite snapshots.
Compare a pre-fix control retaining this journey/instrumentation/fault injection
with the fixed bundle; record failures and successes separately by variant. A
missing startup probe or incompatible old bundle is a prerequisite failure, not a
reproduction of missing sidebar rooms.

This scoped task forbids native windows and network calls. Native before/after
counts, actual suspension order, selected look images and judge remain unverified
until the integrator runs them. Offline red/green is not native acceptance.
