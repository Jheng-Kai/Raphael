# Third-party notices

`app/src/main/transcript-window.ts` adapts the centered focus range from OpenMausBot `src/lib/transcript-window.ts` (Apache-2.0; license retained in `Apache-2.0.txt`).

## OpenBot demonstrations (MIT)

The owner demonstration lifecycle in `computer/teaching.py` was informed by
OpenBot `server/src/demonstrations/draft.ts`, `recording.ts` and `routes.ts`:
ordered bounded recording, explicit review before publication, private input
omission, and reuse through ordinary skills and routines. Raphael implements its
own noVNC input recording, member-brain draft and existing skill editor.
Upstream: https://github.com/CopilotKit/OpenBot. Copyright (c) 2026 CopilotKit.
The upstream MIT permission and copyright are retained in `core/packaging/licenses/OpenBot-MIT.txt`.
## NousResearch/hermes-agent (MIT)

Configured capability dispatch in `services/generation.py`, `generation_tools.py`
and `brain/providers/clients.py` was informed by `tools/image_generation_tool.py`
and `tools/video_generation_tool.py`: expose supported input types, require an
explicit configured model and keep provider-specific generation behind one tool
table. Raphael uses its own provider registry, bounded HTTP, attachments and
background cancellation. No Hermes provider plugin or additional credentials are bundled.

`core/src/raphael_core/computer/local_patterns.py` adapts `DANGEROUS_PATTERNS`
from NousResearch/hermes-agent `tools/approval.py` (the pattern definitions are in
`tools/approval_detection.py` at revision `c419cf7c`), with additional Windows
forms. Upstream: https://github.com/NousResearch/hermes-agent.
The upstream copyright and MIT license are reproduced in
`core/packaging/licenses/hermes-agent-MIT.txt`. Pattern matching is best effort; Raphael's
owner confirmation gate remains authoritative.

Raphael is MIT licensed. The following separately licensed work is used for the
optional Docker desktop and conversation pages. No OpenMausBot `enterprise/` code is included.

## OpenMausBot (Apache-2.0)

OpenMausBot
Copyright 2026 Milind Soni and OpenMausBot contributors

Upstream: https://github.com/milind-soni/OpenMausBot, revision
`f9191b5384b9900b2371696336439ae5ad6e0117`. The Apache-2.0 license is reproduced in
`core/packaging/licenses/Apache-2.0.txt`.

Modified ports and adaptations, with upstream file names:

- `core/src/raphael_core/computer/host_browser.py`: the permission table
  (`PERMISSIONS`, from `server/browser/cdp/targets.ts`, without clipboard-write), the
  authenticator with no passkey (`NO_PASSKEY`, from `server/browser/cdp/passkeys.ts`)
  and the handling of HTTP sign-in prompts (Fetch interception of document requests,
  a proxy's refused, an unanswered one cancelled after 5 minutes, from
  `server/browser/cdp/auth.ts`), written in Python for Raphael's own CDP client and
  owner view.

- `core/src/raphael_core/computer/datasets.py` and `dataset_runtime.py` were
  informed by `server/data/tools.ts`: named DuckDB tables, CSV/Excel/Parquet import,
  bounded SQL results and chart-file delivery. Raphael runs its own Python helper
  through the existing member `vm_exec`, with workspace-only paths and first-use
  dependencies; no `enterprise/` code or separate host database service is used.

- `core/src/raphael_core/agent/pages.py`: Python adaptation of the HTML limits,
  bounded revision history, CDN CSP allowlist and document preamble handling from
  `shared/app.ts`, `shared/app-frame/csp.ts`, `shared/app-frame/document.ts`
  and `server/chat-apps.ts`. Helper messages and MCP resource/visibility handling
  in `integrations/client.py`, `integrations/service.py` and `connectors/mcp.py`
  follow the contracts in `shared/app-frame/bridge.ts` and `server/chat-apps-mcp.ts`.
  Raphael uses its own loopback HTTP origin, storage and existing permission gate.
- `core/src/raphael_core/computer/image/Dockerfile`: port of
  `server/container-computer.ts::managedImageDockerfile()`, including image,
  wheel and font pins, profile preparation and supervisord startup. Paths and
  labels use Raphael's namespace.
- `core/src/raphael_core/computer/vm.py`: adapted Docker lifecycle, hardening,
  health and exec contracts from `server/container-computer.ts` and
  `server/container-limits.ts`; idle/control concepts from
  `server/computer-idle.ts` and `server/computer-control.ts`. SSH transport validation
  and loopback viewer forwards in `computer/vm.py` and `computer/ssh_tunnel.py`
  adapt `server/vps-computer.ts` and `server/vps-ssh.ts`; Raphael uses the owner's
  existing SSH configuration and does not read or copy private keys.
- `core/src/raphael_core/computer/vm_bridge.py`: adapted ping, schema and
  owner-control bridge concepts from `server/container-mcp.ts` and
  `server/mcp-bridge.ts`. Python implementation for Raphael's existing gate.
  Root-schema normalization follows `server/mcp-tool-schema.ts`.
- `core/src/raphael_core/computer/driver_schemas.json`: the input schemas, with their
  parameter descriptions, that `cua-driver` 0.37.0 lists for the tools Raphael offers,
  captured from the driver in Raphael's computer image (Cua Driver, MIT, below). Which
  tools are offered follows OpenMausBot's selection.

- `core/src/raphael_core/members/skill_github.py`: the way a skill source is read as the files of one pinned commit,
  written in Python after `server/skill-fetch.ts` and `server/skill-folder.ts` (a commit named first, a folder listing,
  each file downloaded from the raw host and checked against the hash the listing names, the `tree`, `blob` and raw link
  forms, skills.sh pages matched to a skill by the slug of its folder or of the name in its document, generated folders
  left out), with Raphael's own refusals, causes and reference handling.

- `core/src/raphael_core/computer/vm_tools.py`: Python adaptation of the desktop
  lease and workspace-file tool contracts from `server/local-vm-lease.ts` and
  `server/drivers/agents-catalog.ts`, integrated with Raphael's tool gate.

These files are offered under Apache-2.0; unchanged upstream notices, if any,
remain applicable. OpenMausBot's license grants no trademark rights.

## Hermes Agent: context compression (MIT)

Upstream: https://github.com/NousResearch/hermes-agent, revision `c419cf7c`.

`core/src/raphael_core/worker/context.py` is adapted from `agent/context_compressor.py`
(the per-tool result summaries, the refused-call summary, deduplication, tool-pair repair, boundary
alignment, the static fallback summary, the cooldown ladder and anti-thrash),
`agent/turn_overflow.py` and `agent/model_metadata.py` (telling an overflow from an output cap, and
reading a provider's limits from its error) and `agent/usage_anchor.py` (real usage plus an estimate
of what came since). The result limit in `core/src/raphael_core/worker/guards.py` follows
`tools/budget_config.py`. Its checkpoint template is rewritten for Raphael, and also draws on
opencode (https://github.com/anomalyco/opencode, `packages/core/src/session/compaction.ts`, revision
`bf544cd4`, MIT, Copyright (c) 2025 opencode).

MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Cua Driver and desktop image (MIT)

Upstream: https://github.com/trycua/cua

The Dockerfile installs the pinned `cua-driver` 0.37.0 Linux wheel and checks its
SHA-256. The base image is pinned by digest. The upstream MIT license is retained
in the image/package; redistribution must preserve it.

## Software a computer's image installs when it is built

Raphael ships a Dockerfile, not an image: each owner's machine builds its own. From image
layer 8 that build installs, on amd64, Google Chrome from Google's own repository
(https://dl.google.com/linux/chrome/deb/, signed with Google's key). Google Chrome is
Google's proprietary software under Google's terms of service; Raphael does not
redistribute it. The build also installs Debian packages under their own licences (git,
wget, zip, unzip, jq, ripgrep, npm, sqlite3, poppler-utils, build-essential, less, nano,
tree, file) and Debian's `fonts-noto-cjk` and `fonts-noto-color-emoji` (SIL Open Font
License 1.1); their notices are the packages' own under /usr/share/doc in the image.

## noVNC (MPL-2.0)

Upstream: https://github.com/novnc/noVNC

The pinned Cua desktop image includes noVNC. Raphael proxies its `/vnc.html`,
styles and unmodified RFB modules through a loopback bridge. The bridge replaces
the standalone page's script entry with Raphael's own bootstrap in
`core/src/raphael_core/computer/viewer.py`; the container files are unchanged.
The original page copyright comments and image license/source notices remain.
Source is available at the upstream URL. No noVNC JavaScript is copied into
Raphael's frontend.

## Noto Sans CJK JP (SIL OFL-1.1)

Upstream: https://github.com/notofonts/noto-cjk

The image installs the pinned Noto Sans CJK JP Regular font. Its pinned OFL-1.1
license is installed at `/usr/local/share/licenses/noto-cjk/OFL.txt` in the image.

## Hermes Agent: retries and failure kinds (MIT)

Upstream: https://github.com/NousResearch/hermes-agent, revision `c419cf7c`.

- `core/src/raphael_core/retry_utils.py`: adapted from `agent/retry_utils.py`
  (`parse_retry_after_seconds`, the "resets in" / "retry after" grammar behind
  `reset_delay_from_message`, `jittered_backoff`, `provider_retry_after_seconds`).
  Its Z.AI schedule is left out.
- `core/src/raphael_core/failures.py`: the words that tell a spent quota from a throttle, a
  context that does not fit and a filtered prompt come from the pattern tables of
  `agent/error_classifier.py`, narrowed to the general kinds.
- `core/src/raphael_core/brain/streams.py`: how long a silent stream may stay silent follows
  the stale-stream timeouts of `agent/chat_completion_helpers.py` and
  `agent/reasoning_timeouts.py`.


## Hermes Agent, delegated sub-workers (MIT)

Upstream: https://github.com/NousResearch/hermes-agent, revision `0431192d`. No code is copied.
`core/src/raphael_core/agent/delegate.py` and the sub-worker path of `background/service.py` follow the design of
`tools/delegate_tool.py`, `delegate_tool_toolsets.py` and `delegate_tool_child_run.py`: a tool that takes one task or a
batch, children that get only a goal and context, one level of nesting, a fixed set of tools a child never has
(delegation, questions to the user, memory writes, messages out, scheduling) and a structured result for each child. Raphael
runs them on its own background runner, gate and providers, with its own limits.
The upstream copyright and MIT license are reproduced in `core/packaging/licenses/hermes-agent-MIT.txt`.

## Hermes Agent, memory files (MIT)

Upstream: https://github.com/NousResearch/hermes-agent, revision `c419cf7c`.

Modified ports, with upstream file names:

- `core/src/raphael_core/memory/store.py`: bounded curated memory files, whole-entry and substring matching,
  atomic batches checked on their final result, the over-limit note that teaches consolidation and the per-turn
  retry cap, from `tools/memory_tool_store.py`.
- `core/src/raphael_core/memory/growth.py`: the `memory_update` tool description, from `MEMORY_SCHEMA` in
  `tools/memory_tool.py`.
- `core/src/raphael_core/memory/scan.py`: injection and exfiltration patterns, from `tools/threat_patterns.py`.
- `core/src/raphael_core/bots/homes.py`: the separate lock file around a read-modify-write, from
  `tools/memory_tool_store.py`.

MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

# Rich content dependency notices

Mermaid 11.12.2 is MIT; highlight.js 11.11.1 is BSD-3-Clause. Both load lazily.

The lockfile adds 125 package paths, with no unrelated version changes.
Transitive declared licences: MIT, Apache-2.0, ISC, BSD-3-Clause, (MPL-2.0 OR Apache-2.0), MIT (verified in installed license file), Unlicense.
For package versions and licences, see app/package-lock.json.

## Mermaid

The MIT License (MIT)

Copyright (c) 2014 - 2022 Knut Sveidqvist

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## highlight.js

BSD 3-Clause License

Copyright (c) 2006, Ivan Sagalaev.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

* Neither the name of the copyright holder nor the names of its
  contributors may be used to endorse or promote products derived from
  this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.


# Hermes Agent (MIT)

Durable owner admission in `core/src/raphael_core/agent/inbox.py` adapts
`hermes_state_runtime.py`; consumed and leftover tickets in `worker/owner_input.py`
adapt `agent/interrupt_control.py`; active-turn steering in `agent/cli/drivers.py`
adapts `agent/transports/codex_app_server_session.py`, all at revision `c419cf7c`.
Copyright (c) 2025 Nous Research. Admission uses a single-process FIFO.
The MIT license follows below.

The Discord admission/gateway behavior in `core/src/raphael_core/messaging/channels/discord.py`
draws on `tools/discord_tool.py` and `plugins/platforms/discord/adapter.py`; guest file checkpoints
in `core/src/raphael_core/computer/checkpoints.py` draw on `tools/checkpoint_manager.py` and
`agent/tool_executor.py`, all at Hermes revision `c419cf7c` under the MIT license below.
Private login references in `core/src/raphael_core/computer/logins.py` and the fill bridge in
`computer/vm_tools.py` draw on OpenMausBot `server/drivers/agents-catalog.ts` and
`server/drivers/agents-call.ts` at `f9191b5`, under the Apache-2.0 notice above.

The shared owner vault in `computer/vault_entries.py` extends those private-reference and fill contracts with Raphael's own metadata, member grants, metadata-only legacy migration, transient CSV previews, contact/card filling and mandatory single-use payment approval; no additional upstream code or dependency is bundled.

Owner input at loop boundaries in `core/src/raphael_core/worker/owner_input.py`
and Telegram attachment delivery in `core/src/raphael_core/messaging/channels/telegram.py`
are adapted from Hermes Agent revision `c419cf7c`, respectively
`agent/agent_runtime_helpers.py`, `gateway/session_busy_controls.py` and
`plugins/platforms/telegram/adapter.py`. Copyright (c) Nous Research and contributors.
The MIT license is retained in `core/packaging/licenses/hermes-agent-MIT.txt`.

Hermes Agent
Copyright (c) 2025 Nous Research

Upstream: https://github.com/NousResearch/hermes-agent, revision `c419cf7c`.

Adapted for the tool loop of the background worker and the in-process API loop, with upstream file names.
Each adapted file carries a one-line attribution; upstream paths and revisions are recorded here:

- `core/src/raphael_core/worker/tool_guardrails.py`: from `agent/tool_guardrails.py` (the identical-call
  streak, the repeating-cycle detection, the failure counters, the failure-tolerant tools, the progress
  reset and the unattended hard stop).
- `core/src/raphael_core/worker/repetition_guard.py`: from `agent/repetition_guard.py`.
- `core/src/raphael_core/worker/stall_guards.py`: the end-of-reply pattern from
  `agent/agent_runtime_helpers.py` and the continuation notes from `agent/conversation_loop.py`.

The MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Handy (MIT)

The hotkey service layout and clipboard/paste implementation adapt Handy's
`src-tauri/src/shortcut/handy_keys.rs`, `src-tauri/src/paste_tx/windows.rs`,
`src-tauri/src/paste_tx/mod.rs` and `src-tauri/src/input.rs`.
Upstream: https://github.com/cjpais/Handy, revision
`9e57a0d7929fcc6417ea0d6e54c1b57f62635edd`.
The pinned release component text is also retained in
`app/scripts/release-licenses/handy-9e57a0d-LICENSE.txt`.
The original paste design notes also credit OpenWhispr for releasing held
modifiers before pasting and selecting a per-program paste chord.

MIT License

Copyright (c) 2025 CJ Pais

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Simple Icons (CC0-1.0)

The single-path service marks in `app/src/main/service-icons.ts` use Simple Icons
16.35.0 (https://simpleicons.org). Slack uses Simple Icons 13.21.0 artwork supplied
by the maintainer. OpenRouter, Brave and SearXNG paths were checked identical to
the upstream develop files on 2026-10-23. The pinned source, component usage and
CC0 text remain in `app/scripts/release-licenses/manifest.json` and
`app/scripts/release-licenses/simple-icons-16.35.0-LICENSE.txt`.
The marks are trademarks of their owners, who do not sponsor or endorse Raphael.

## Files that carry adapted code

Each file below holds code adapted from the named project and changed for Raphael, and names that project and its
license in one line that points here.

milind-soni/OpenMausBot (Apache-2.0):

- `app/src/main/transcript-window.ts`
- `core/src/raphael_core/agent/pages.py`
- `core/src/raphael_core/computer/dataset_runtime.py`
- `core/src/raphael_core/computer/datasets.py`
- `core/src/raphael_core/computer/host_browser.py`
- `core/src/raphael_core/computer/image/Dockerfile`
- `core/src/raphael_core/computer/logins.py`
- `core/src/raphael_core/computer/ssh_tunnel.py`
- `core/src/raphael_core/computer/vm.py`
- `core/src/raphael_core/computer/vm_bridge.py`
- `core/src/raphael_core/computer/vm_catalog.py`
- `core/src/raphael_core/computer/vm_tools.py`
- `core/src/raphael_core/connectors/mcp.py`
- `core/src/raphael_core/integrations/client.py`
- `core/src/raphael_core/integrations/service.py`
- `core/src/raphael_core/members/skill_github.py`

CopilotKit/OpenBot (MIT):

- `core/src/raphael_core/computer/teaching.py`

NousResearch/hermes-agent (MIT):

- `core/src/raphael_core/agent/cli/drivers.py`
- `core/src/raphael_core/agent/inbox.py`
- `core/src/raphael_core/bots/homes.py`
- `core/src/raphael_core/brain/providers/clients.py`
- `core/src/raphael_core/brain/streams.py` (with anomalyco/opencode, MIT)
- `core/src/raphael_core/computer/checkpoints.py`
- `core/src/raphael_core/computer/local_patterns.py`
- `core/src/raphael_core/failures.py`
- `core/src/raphael_core/memory/compression.py`
- `core/src/raphael_core/memory/growth.py`
- `core/src/raphael_core/memory/scan.py`
- `core/src/raphael_core/memory/store.py`
- `core/src/raphael_core/messaging/channels/discord.py`
- `core/src/raphael_core/messaging/channels/slack.py`
- `core/src/raphael_core/messaging/channels/telegram.py`
- `core/src/raphael_core/retry_utils.py`
- `core/src/raphael_core/services/generation.py`
- `core/src/raphael_core/services/generation_tools.py`
- `core/src/raphael_core/services/web_backends.py`
- `core/src/raphael_core/worker/context.py` (with anomalyco/opencode, MIT)
- `core/src/raphael_core/worker/guards.py`
- `core/src/raphael_core/worker/owner_input.py`
- `core/src/raphael_core/worker/repetition_guard.py`
- `core/src/raphael_core/worker/stall_guards.py`
- `core/src/raphael_core/worker/tool_guardrails.py`
- `core/tests/agent/test_retry_utils.py`
