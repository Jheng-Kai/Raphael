# Phone access

## Sub-features

R-REMOTE-01 through R-REMOTE-18 cover pairing, removal, sleep prevention, private and group messages, search, member profiles, routines, delivered files, one-time answers, streaming dictation, the member computer viewer, shared preferences, model choices, fast mode, plan usage, pages and reports, tasks, side chats, the lines between messages, exchanges, secret cards, message actions and the contract examples. The phone app itself is a repository of its own and reads the link crate and its examples from here.

## How to get to it (user POV)

Open Settings and select Phone between Safety and About. Enable the connection; the sleep switch and the paired phones appear only while it is on. With no phone paired, Pair a phone is the card's button; afterwards it is the + beside the section title, and each phone says Connected or when it was last seen. The ⋯ of a phone removes it after asking again. Pair a phone opens one dialog: the QR code with a ring over its remaining time and Copy pairing code, then the asking phone's name with Deny and Allow, then Connected, after which it closes onto the new row. Closing it, leaving the pane or closing the window cancels the pairing. An expired code renews itself while the window is visible.

## Verification

`app/src/main/phone-settings.test.ts` exercises the page states, removal, both decisions, expiry, every way of closing and reduced motion; `app/src-tauri/src/remote/tests.rs` covers the online state and the copied code. Run the link crate and shell remote module tests offline. The path test cuts its loopback datagram forwarder while a local relay remains available. Check the private history projection, question marks, receipt persistence and seal with the core tests named in the rules. On a test build check the QR with an independent scanner, focus gating, a phone locked while its pairing question is open, last seen time, and revocation during a picture request.

Ask a member for an HTML page with a field and for a report, in a conversation, a group and a side chat. Open each on the paired phone from its card and from the library. Type into the page, follow a link and scroll, then reopen it on both devices. Update the page and check that the phone shows the new revision. In a report, filter a table, change a group, press a chart and check a narrow screen in light and dark. The phone's report drawing is built with `npm run report:phone -- <folder>`.

## Gotchas

A relay can change after pairing. Resolve the endpoint key again. Events announce changes and a resync asks for fresh state. A slow reader cannot block the window. The schedule and phone switches hold separate requests on the same power worker. A paired phone can decide on a local command once when it sees the full command and folder. Check that a stale digest, changed descriptor or mixed batch cannot take a decision and that file ranges require a visible delivery and current authority.

Create two teams, leave one empty, rename and reorder them, move a member and delete its team. Each change sends `members.changed` and the phone reads `members.list` again. Compare the order with the sidebar. Only the ID, name and position of each team and the member's group ID cross the link. Sources and team instructions stay on the computer. Pin and hide a room and check both flags in `rooms.list` and its place on the phone.

On the paired phone, search for a phrase and open its private turn or room thread. Check replies, reactions and stop. Open a member, change the face, pause a schedule and read a file in parts. The phone shares downloaded bytes with its own share sheet. Speak into the composer and check that the words are editable and unsent. Cancelling while the computer transcribes leaves no result. The examples in `app/src-tauri/link/contract` are checked against the gate and the core.

Check permission.facts against the window for a command, a file, delivery fields, repeated changes, a mixed batch and warnings. The phone uses the same area, action, place and value keys as approval.ts. Answer once from each end and let one approval expire. In history, expand each settled line at after_seq. A cancellation leaves no line. A masked or shortened preview never substitutes for the action digest.

Search for two separated words and open a hit near the start of the conversation. Reconcile stored IDs across all pages after deleting a reply or a whole room on the computer. During dictation, repeat an acknowledged piece, then disconnect during recognition. Check the next offset on reconnect and replay from the beginning if the session ended. A hidden or shortened pending value leaves only the invitation to open the computer.

Check viewer_available in conversations.list before opening the member computer from the active conversation on a paired phone. Listing leaves the screen stream closed. Watch a still screen, then move the pointer, zoom and send a message while the screen changes. Only the newest complete picture should be waiting. Take control and compare with the window's owner. Hold a key and a mouse button, hand back, change the target or close the phone connection. Both must be released. An old frame and a preview cannot take input. Check both the member desktop and a selected browser tab.

With Settings open, change the owner name on the paired phone and then in the window. Disconnect the phone, edit again and reconnect. Check the latest name and that the two devices keep their own appearance. Choose a member model and thinking level in the composer. Check an unavailable choice cannot connect a provider.

Start, skip, like and dismiss ideas in Tasks. Open a running task, its own conversation and a completed result. Check an answer routes to the waiting step. Open a private side chat from a quote, reply and check the count. Mark a group unread. Search for a routine or a file from a later library page. Check a removed delivery cannot be read again.

Hand work to a colleague, start a helper, let a member answer another and leave a command running. Compare the lines and their places with the window, before and after the work ends. Open the helper's page and the exchange. History shows names, states, counts and times. Open a line in a conversation, between the main and side chats and in a group. Compare the words and file names with the window. A note has no reply and a member's own private work stays out. Queue two messages, take one back and send the other now. Edit the last message, ask again and page through its versions. Change it on the computer first and check the phone's older edit is refused. Repeat in a side chat with a picture attached. In a group open the board and a file of the report, change the first responder and the roles.

Ask for a key, login or bot token. Compare the cards in the conversation, exchange, room and thread. Open the guide, close a waiting card, retry a failed save and reconnect after saving. Check that the work resumes once and the value never appears in history. Connection forms, sign-in pages, payment and pairing still need the computer.

Compare the paired phone's usage with the window's: each program's windows and credits and the OpenRouter spend, with and without a key limit. ChatGPT is not listed. Opening the usage on the phone starts no program; asking for a live read does. Switch fast mode on the phone and watch the bolt in the window's composer, then switch it in the window and check the phone. Try a model without fast mode.
