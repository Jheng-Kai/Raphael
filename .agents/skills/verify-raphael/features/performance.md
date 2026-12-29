# Quiet idle and visibility

## Behavior

R-UI-99/100 and R-PERF-03 through R-PERF-08 cover this cross-feature change.
Idle and sleeping slimes retain their resting vector and costume with no animation strips or breathing loop. Sleeping keeps closed eyes.
The pointer turns their eyes and nothing else (R-SLIME-05), and no frame is drawn while it rests. No state draws a droplet or a bubble; no detached elements, keyframes or sampled cel data remain.
Active body motion and finite handover remain. Working needs only 24 cels; a moving slime has one body for each pose and at most four eyes, and its cels keep stepping while the page is busy ([members](members.md)).

`window-visibility.ts` gates interval work independently of focus and refreshes
active consumers once after a hidden-to-visible transition. The real main entry
sets `html[data-window-hidden]` to pause main-window animations and pseudo
elements while hidden, preserving their phase on return. Offscreen slime surfaces
and descendants independently keep `animation: none !important` to avoid
long-thread freezes. The main console logs
`main page: document <visibilityState>` once per visibility event.

The account
menu reads `usage.allowances` through the existing API at each opening (another unit owns how that read refreshes).

Conversation events use bounded trailing refresh windows and cheap local turn
revisions. Older cores have no per-turn update timestamp, so a new wire object
receives a new revision only when a scalar or nested wire value changes. Reply
strings are compared directly rather than serialized. An unchanged keyed patch
skips media, preview, desktop, result, page and layout synchronization.

Scroll affordances and full preview resize/font measurements share one frame.
Rich content retains its MutationObserver code list and finds nearby blocks by
halving; disclosure changes rebuild it. The overlay emblem caps animation-loop
updates at 60 per second while its simulation uses elapsed time.

What was read is not loaded again in front of the owner (R-UI-203). The conversation page keeps the turns of the last 12 conversations it
drew (`rememberThread` in `pages/agent.ts`): opening one again draws them in the same frame and then reads what is new, and only a
conversation never read shows `.ra-wait`. The composer is never hidden. Every waiting effect (`.page-loading`, `.settings-loading`,
`.settings-skeleton`, a `.spin` with a status role) fades in after 0.4 s, so a quick read shows its content alone, and every real wait has
one that moves (`loading.ts`: the lines for a list or a page, a spinner for a small place); clearing the
conversations empties what is kept.

R-PERF-25 and R-PERF-26 cover the two edges the owner drags and the panes they open and close. The list's width and the details
panel's take the last pointer position once per animation frame and include the release position. Their widths are written as `--side-live` and `--panel-live` (`live-size.ts`), custom properties registered as not
inherited and set only on the grid of the panes, the caption strip, a scrim, the panel and its page. A property on the
root or on the page (`--sidebar-width`, `--pa-det`) would be inherited by every element beneath, and each move would restyle the whole window (1,000 to 1,500 elements,
25 to 45 ms, against 1 ms for the layout of the panes, with two frames in three late). Centred columns of the conversation (`.ra-col`, the composer, ask and draft cards) take a lead rounded down to a whole pixel (`--col-lead`), so they move by whole pixels while a pane is dragged. The column and reply limits, including replies between members, round down in units of one screen pixel. Check that 640 CSS px still give 896 screen pixels at 140 % on a 1× display and that a peer reply in 501 CSS px stops at 440 px at 100 %. The dragged widths are even numbers of the screen's own pixels (`evenWidth`, `pixel-grid.ts`, which also gives the columns their unit, `--px`), so all that is centred in the list, the header or the panel
moves by whole pixels too and nothing shakes against its neighbour; look at the header's name, the panel's face, name, role and tabs, the list's foot and the letters of a long reply on a screen of one pixel to the point, at 100 % and at a zoom of 140 % (Ctrl or ⌘ and plus), and on Windows at a display scale of 125 %. On a Mac the window supplies display scale independently of the applied page zoom. On Windows the view reports both together. Move the window between 1× and 2× displays with both panes visible and check that the displayed widths return to even screen pixels without another drag. Grip an edge off centre and zoom while holding it. The grip distance stays fixed in screen pixels. Change display scale with a fractional top margin in the column and check the held line against the new pixel grid. Only the first pointer can resize a pane. Release, cancellation, lost capture and blur remove the shield and stop queued motion. While holding an edge and again just after release, switch members or rooms, leave the page or hide the window. Check that the shield, intrinsic sizes, data-dragging and data-far disappear and no queued frame changes the next conversation. Holding the edge puts one `.edge-shield` over the
window for its cursor and its press (`edge-drag.ts`); it does not set `cursor` and `user-select` on the root. The main pane splits a side thread at 864 px and above, puts room actions below at 819 px and under, and shares a row between dictionary fields at 600 px and under. The main pane is no query container and a turn more than a view away is marked `data-far` while an edge is
held (R-PERF-25, R-PERF-27): check in a conversation of 100 turns that letting go moves nothing through the last frame of layout. Scroll in both directions with the edge held and again during release. The next width and the release keep the newly read line. No visible turn may still have data-far at paint. At the maximum column width, moving an edge without changing the reading area reads no turn boxes. Distant travel galleries and event pictures take their plain height until they approach the view. When the column wraps, only its nearby turns and the binary search for their boundary need measuring. Check readingPixels at zero in the middle and both workMsP95 and releaseMsP95 at 16 ms or less. A narrow window still wraps the ask card. Check at a zoom of 140 % that the line being
read stays on the same pixel while the edge is held and after it is let go, and that scrolling, a new message, Command-F,
the other edge and another member right after a release all behave as they do at rest. Arrows and Enter on either focused edge finish all restoration before the new width takes effect. `resize-probe`
(`scripts/look/resize-probe.mjs`) drags an edge out and back, or toggles a pane, and reports frames, style and layout work, the
elements each write restyled (`recalcElementsPerWrite`), ResizeObserver runs and how the words moved in screen pixels (`wholeSteps` must be zero at the recorded scale, including at 125 %, 140 % and 175 %). It samples the list edge, panel header and centred words after the app's own observers. The probe registers its observer again once the edge is held so it runs after the drag's own.
With `anchor` (R-PERF-27) it also reports how far any text of the conversation reaches past the area between the panes
(`overflowMax`, `hscrollMax`), how far the line the owner reads moves (`anchorDrift`: the distance of a thread at its bottom from its end, otherwise
the top of the first line whole in view), words that jump one way and back in the next frame (`flicker`), how often the column's width changed (`colSteps`), how far its left edge in its pane stood from its centred place in any frame (`leadOff`, at most 1 px) and the
largest change of its width between two frames beyond the pane's own (`colJump`, at most 2 px), the work of each frame up to its layout
(`workMsP95`, `workMsMax`) and, with `shots`, photographs of the window taken while the hand holds the edge. `LOOK_RESIZE_THROTTLE=4` runs it with a CPU four times slower, `LOOK_INVALIDATIONS=1` names
what invalidated the styles, `LOOK_SERIES=1` lists each word's jumps and the line read's top for every frame, and `LOOK_CPUPROFILE=1` lists the script time of the press by function.

## Selected rendered verification

The existing Members, Conversation, Navigation, Automations, Dictation and Settings
maps supply these representative consumers. Use both themes and all three sizes:

```powershell
npm run look -- slime-states slime-gallery slime-liquid-sheet slime-liquid-still slime-parts slime-motion-idle slime-motion-busy slime-motion-moments slime-motion-change slime-characters-at-rest slime-sizes slime-pointer presence-states-sidebar busy-team-thread busy-team-room busy-team-typing busy-team-follow busy-team-anchor thread-new-divider-stays rich-code rich-diagram conversation-chief-up conversation-member-up conversation-room-up dictation-overview dictation-notice cli-account-disconnect-ask overlay-confirm-short-120 overlay-confirm-long-150 --theme both --width 1120,720,1920x1080
```

Pane drags and toggles: `npm run look -- sidebar-resize-smooth sidebar-resize-reading sidebar-resize-busy sidebar-toggle-smooth panel-resize-smooth panel-resize-reading panel-resize-busy panel-toggle-smooth --theme both --width 1120,720,1920x1080`.
The list's scenes skip below 768 px, where it is the rail with no edge. Each scene's report carries the frames and the work behind them.

Run judge against that same selected run. The implementation brief delegates look
and judge to the integrator; unit tests do not establish rendered acceptance.
Compare the same resting characters in the picker, sidebar and group faces; compare
moving presence in private threads and rooms, and latest controls in all three
conversation consumers. No new visual treatment is introduced.

## Native and performance boundaries

In an isolated real WebView2 run, retain console visibility logs while minimizing,
restoring, hiding to tray and returning. Confirm `hidden` is actually reported;
CSS cannot infer complete occlusion if the platform reports `visible`. Leave the
window visible while typing in another app and confirm work keeps moving and
polling. Verify stream lease renewal after a hidden period and the latest control
and reading anchor after returning. This unit does not change Docker polling,
hotkeys, tray suspension or native cursor loops.

No CPU saving percentage is claimed without a real measurement. Existing motion
cost scenes remain available to the integrator. DOM/fake-process tests establish
only offline behavior, not native visibility, lease recovery or design acceptance.
