# Bombadil checks

Property-based browser tests of the main window, run by hand. Bombadil clicks, types, scrolls, resizes the window
and drags the sidebar edges and the member list at random, and checks after every step:

- `latestMessageStaysAtBottom`: a conversation that was at its latest message is back at it within 2 seconds after
  a window resize, an edge or member drag, or a new turn.
- `anOpenedConversationShowsItsLatestMessage`: a conversation opened from the member list shows its latest message
  within 3 seconds.
- `draggingAnEdgeOrAMemberLeavesTheConversationStill`: dragging an edge or a member keeps the same conversation
  open, and a member drag leaves a conversation scrolled up where it was.
- No uncaught exception or unhandled promise rejection.

## Run

1. Serve the app with the mocked core of the look checks, from `app/`:

   ```sh
   node scripts/bombadil/serve.mjs
   ```

   It listens on port 5199 on every interface (`BOMBADIL_PORT` changes the port).

2. Run Bombadil (macOS or Linux binary, version 0.8.1) from `app/`:

   ```sh
   bombadil browser test http://localhost:5199 scripts/bombadil/spec.ts --time-limit=10m --output-path bombadil-trace
   ```

   Or with Docker, where the host is `host.docker.internal`:

   ```sh
   docker run --rm -v "$PWD:/work" -w /work antithesishq/bombadil:0.8.1 browser test --headless http://host.docker.internal:5199 scripts/bombadil/spec.ts --time-limit=10m --output-path bombadil-trace
   ```

3. A violation is printed as an error. `bombadil browser inspect bombadil-trace` shows each step with its
   screenshot; `bombadil browser test --reproduce=bombadil-trace http://localhost:5199 scripts/bombadil/spec.ts`
   replays it.
