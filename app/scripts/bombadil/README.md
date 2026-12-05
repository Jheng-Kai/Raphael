# Bombadil checks

Property-based browser tests of the main window, run by hand. Bombadil clicks, types, scrolls the conversation
with the wheel, resizes the window and drags the sidebar edges and the member list at random, and checks after every
step. A conversation covered by another pane or a menu counts as hidden, and a scroll of the wheel is the reader
taking over, so neither is held against the conversation:

- `latestMessageStaysAtBottom`: a conversation that was at its latest message is back at it within 2 seconds after
  a window resize, an edge or member drag, or a new turn.
- `anOpenedConversationShowsItsLatestMessage`: a conversation opened from the member list shows its latest message
  within 3 seconds, or its new-messages line when many turns are unread (R-UI-96).
- `draggingAnEdgeOrAMemberLeavesTheConversationStill`: dragging an edge or a member keeps the same conversation
  open, and a member drag leaves a conversation scrolled up where it was.
- `theAppOpensAConversation`: the window shows an open conversation within 15 seconds of the start, so a page that
  failed to load is a violation instead of a quiet run.
- No uncaught exception or unhandled promise rejection.

## Run

1. Serve the app with the mocked core of the look checks, from `app/`:

   ```sh
   node scripts/bombadil/serve.mjs
   ```

   It listens on `127.0.0.1:5199` (`BOMBADIL_PORT` changes the port). The page must be opened as `localhost`:
   Chrome treats only `localhost` as a secure context, and the app needs secure-context APIs such as
   `crypto.randomUUID`.

   The first member's conversation holds 30 long turns, so it scrolls. A conversation shorter than the window
   is always at its latest message, and the scroll checks would test nothing.

2. Run Bombadil (macOS or Linux binary, version 0.8.1) from `app/`:

   ```sh
   bombadil browser test http://localhost:5199 scripts/bombadil/spec.ts --time-limit=10m --output-path bombadil-trace
   ```

   Or with Docker on the host network, so that `localhost` inside the container is this machine (Docker Desktop's
   host networking, under Settings > Resources > Network):

   ```sh
   docker run --rm --network host -v "$PWD:/work" -w /work antithesishq/bombadil:0.8.1 browser test --headless --no-sandbox http://localhost:5199 scripts/bombadil/spec.ts --time-limit=10m --output-path bombadil-trace
   ```

3. A violation is printed as an error. `bombadil browser inspect bombadil-trace` shows each step with its
   screenshot (in Docker: add `--network host` and `--no-open`, then open `http://localhost:1073`);
   `bombadil trace bombadil-trace --screenshots <folder>` writes the screenshots out;
   `bombadil browser test --reproduce bombadil-trace http://localhost:5199 scripts/bombadil/spec.ts` replays it.

4. After a change to the properties, break on purpose what one of them guards (for example the at-bottom branch of
   `keepReadingPlace` in `src/main/reading-place.ts`) and run Bombadil: a property that never fails against the
   broken code tests nothing. `--reproduce` replays the actions back to back, without the pauses of the run, so it
   does not repeat a failure that needed time to show.
