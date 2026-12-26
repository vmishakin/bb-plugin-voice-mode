# bb-plugin-voice-mode

If a recording tab crashed, the first dictation click checks whether it is still active. Click again after the microphone is free. The plugin never replays a blocked click.

Talk to a bb thread hands-free. When a thread's composer is empty, or on the
new-thread compose screen, the send button becomes a waveform: click it and
you are in a full-duplex voice chat. On the new-thread screen the thread is
created only when you ask for real work, using the provider, model, reasoning
level, permission mode, environment and project selected in the composer.
The voice model hands real work to the thread's agent, tells you when the
agent is done, and stops talking the moment you talk over it.

[![Voice Mode demo: start a voice chat, the agent answers, the voice reads back a summary](media/demo.gif)](https://github.com/steveafrost/bb-plugin-voice-mode/releases/download/v0.1.0/voice-mode-demo-public.mp4)

[Watch the full 90-second demo with sound](https://github.com/steveafrost/bb-plugin-voice-mode/releases/download/v0.1.0/voice-mode-demo-public.mp4).

- `server.ts` — the backend. A `bb.http` WebSocket route relays browser audio
  to an [OpenAI Realtime](https://platform.openai.com/docs/guides/realtime)
  session and runs the voice model's tools (`send_to_agent`, `stop_agent`,
  `get_agent_status`) against the thread with `bb.sdk`. When the agent's turn
  settles, it hands the result back to the voice model to summarize aloud.
- `app.tsx`, `session.ts`, `audio.ts` — the frontend. A composer action swaps
  bb's send button for the waveform while the composer is empty and the agent
  is idle. While a session runs, a compact translucent voice panel floats just
  above the composer: a low-poly 3D orb (`voice-orb.tsx`) that spins clockwise
  left to right with small orbiting particles — calm slate and slow in
  silence, warm orange and fast while you talk, cool cyan/indigo and fast
  while the voice model talks, red on error — with a springy press on tap; a
  microphone toggle sits below it, and tapping the orb ends the chat (see
  `voice-stage.tsx`). On desktop new-thread screens the panel occupies its own
  row above the input (no overlap); phones and existing threads keep the
  floating layout. Closing stops audio immediately and holds the last panel
  frame for a 300ms press/rebound and fade. While connecting, only a circular
  particle loader is drawn; readiness reveals the sphere with a 420ms growth
  animation, without delaying audio. Short synthesized sound cues play when the model
  connects and when voice mode ends (`sounds.ts`; **Sound cues** setting turns
  them off). The thread stays visible, scrollable and clickable behind
  it — only the orb and the mic button take clicks — and the chat's scroll
  content reserves trailing space the height of the panel, so the last message
  can scroll fully into view above it. Mic capture is 24 kHz PCM with echo cancellation. It uses an AudioWorklet,
  or falls back to ScriptProcessor if the worklet cannot load. Playback stops
  immediately on barge-in.
- `skills/voice-mode/SKILL.md` — tells the thread's agent how voice messages
  arrive (the user's own transcribed words, optionally marked `[Voice Mode]`)
  and that its final message is read back.
- `test/` — backend tests against a fake host and a fake Realtime socket.

## Connection startup timings

Run `bb voice-mode timings` after starting voice chat on the device that feels slow.
It shows durations in milliseconds for the latest ten connections since plugin
reload. `bb voice-mode timings --json` also includes raw milestones and a random
per-connection correlation ID. Completed/configured/closed numeric snapshots are
logged as `voice startup` in `bb plugin logs voice-mode`, so they survive a reload
subject to the host's log retention. No transcript, token, endpoint or thread ID
is included in these new diagnostic records.

| Duration | What it measures |
| --- | --- |
| client `previous_teardown` | Start gesture through local preflight and releasing previous sessions, before browser WS creation |
| client `browser_ws` | Browser WS creation to open (includes remote transport) |
| client `ready_wait` | Browser WS open to receiving backend READY; overlaps server work below |
| server `init_wait` | Accepting browser WS to setup start (new-thread INIT transport/validation) |
| server `preparation` | Settings, connection metadata, thread context and delegation reads to upstream WS creation |
| server `upstream_1_handshake`, `upstream_2_handshake` | Each upstream WS creation to open; retries stay separate |
| server `retry_resolution` | Refresh through the existing connection plugin plus delegation resolution |
| server `configuration` | Sending session.update/session.start to receiving session.updated/session.started |
| client `player` | Playback context/engine setup, including AudioWorklet loading or fallback |
| client `mic_permission` | getUserMedia, including permission prompt and acquiring the device |
| client `mic_setup` | Capture context/engine setup after getUserMedia resolves |
| client `total` | Start gesture to listening/speaking, without waiting for the sphere animation |

Raw server milestones include completion of each parallel preparation read;
subtract `prepare_start` to inspect them, but do not sum overlapping reads.
Browser and server use **independent monotonic clocks**; never subtract a server
milestone from a browser milestone, or add `ready_wait` to the server breakdown.
Unavailable stages are omitted rather than reported as zero. Cancelled/error
connections remain separate from successful ones. Client milestones/outcomes
are browser-reported; engine-ready does not prove audible playback, a resumed
AudioContext or a working physical microphone. An older client can leave client
timings unavailable. Cancelling before the browser WS opens cannot upload client
measurements. Values are bounded to one hour, twelve allowlisted client stages,
and at most twenty accepted startup reports per connection.

This release measures startup; it does not change capture scheduling, cache
credentials, share audio contexts, or claim a measured speedup. Refresh the app
once after updating, then start Voice Mode normally once on the affected device.
Do not start a billable realtime session solely for diagnostics without approval.

## Setup

Pick one in **Settings → Plugins → Voice Mode**, under **Connection** (or with
[`bb voice-mode config`](#settings)):

- **OpenAI API key** — save a key under **Connection**. Choose **Realtime voice model** (`gpt-realtime-2`
  by default) and a **Voice**. The session connects to `wss://api.openai.com/v1/realtime`
  or, for a `gpt-live-*` model, `wss://api.openai.com/v1/live/sessions`. Audio goes straight to OpenAI,
  around any company proxy. For another endpoint, use a connection plugin.
- **A connection plugin** — any installed plugin that publishes a discoverable
  `realtimeConnection` rpc returning
  `{ protocol, url, headers, model? }`. The protocol is `openai-realtime` or
  `openai-live`, the URL must be `wss://`, and `openai-live` requires a model.
  The plugin picks the model unless you explicitly choose one in Voice Mode. This lets a company proxy own credentials and the model
  choice. See [Connection plugins](#connection-plugins) for the two that are
  known to work.

**Connection mode** (`connection`) decides which one:

- **Automatic** (`auto`, the default) prefers an installed connection plugin. If none is
  available, or discovering or resolving its connection fails (for example,
  it has no token or returns an invalid connection), Voice Mode uses your
  configured OpenAI API key instead. Plugin resolution failures are logged
  on the server; switching to the key does not ask for confirmation. This
  sends audio and session context directly to OpenAI, bypassing any company
  proxy, and uses your OpenAI API account.
- **Connection plugin only** (`plugin`) uses only a connection plugin. If it is missing or fails, the
  session fails; a configured OpenAI API key is never used. Choose this mode
  when sessions must stay on your company's connection.
- **OpenAI API key** (`openai-api-key`) uses only the configured OpenAI API
  key and ignores connection plugins.

The top of the Connection section says which one a session would use right
now: the connection plugin it found, your OpenAI API key, or "Not configured".

### Settings

**Settings → Plugins → Voice Mode** has three sections:

- **Connection** — save an OpenAI key or open **Browse connection plugins**
  for install commands. Plugin-only mode never uses a saved key, but you can
  still remove it. Key-only mode hides the plugin list.
- **Voice & behavior** — the spoken voice, the sidebar widget's style, whether
  the agent gets your words verbatim or rewritten, whether spoken messages are
  tagged `[Voice Mode]`, **Additional system instructions**, and **User
  context**. The instruction field is appended after the built-in rules (it
  cannot replace safety, confirmation, permission or data-boundary rules); it
  starts empty, with an opt-in **Insert Unified assistant preset** button for a
  generic first-person Russian voice prompt you can edit. **User context** is an optional personal
  note sent as quoted data at session start; it is never read from your home
  directory or other local files.
- **Models** — the realtime voice model, and under **Advanced model
  overrides** the input transcription model and the GPT-Live delegation
  model.

The same settings are on the command line, for scripts and agents:

```bash
bb voice-mode config                        # every setting; add --json for JSON
bb voice-mode config set voice cedar
bb voice-mode config set connection plugin
bb voice-mode config unset voice            # back to the default
printf %s "$OPENAI_API_KEY" | bb voice-mode config set openaiApiKey --value-stdin
bb voice-mode config unset openaiApiKey     # remove the key
```

| Key | Values | Default |
| --- | --- | --- |
| `connection` | `auto`, `plugin`, `openai-api-key` | `auto` |
| `voice` | `marin`, `cedar`, `alloy`, `ash`, `ballad`, `coral`, `echo`, `sage`, `shimmer`, `verse` | `marin` |
| `widgetStyle` | `detailed`, `compact` | `detailed` |
| `messageText` | `verbatim`, `rewritten` | `verbatim` |
| `prefixMessages` | `true`, `false` | `false` |
| `speechSensitivity` | `low`, `medium`, `high` | `medium` |
| `sounds` | `true`, `false` | `true` |
| `additionalInstructions` | text appended to the voice base rules | empty |
| `userContext` | personal context quoted as data at session start | empty |
| `realtimeModel` | a model id, or empty for the connection's default | empty |
| `transcribeModel` | a model id | `gpt-4o-mini-transcribe` |
| `delegationModel` | a model id, or empty for automatic | empty |
| `openaiApiKey` | your key | not set |

The OpenAI API key is kept in a file only your user can read (mode `0600`) in
the plugin's data directory on the bb host. It is never sent back to the
browser, never printed by `bb voice-mode config` (which shows `set` or
`not set`), and never written to the plugin's database. On bb versions older
than 0.52, which give a plugin no directory of its own, the key stays in bb's
own secret setting and is edited in the Configuration field above the
sections.

Settings saved by an earlier version (with `bb plugin config voice-mode`) move
over by themselves the first time this version loads.

### Microphone sensitivity

If rustling or small background sounds interrupt the voice, choose **Low** in
**Voice & behavior → Microphone sensitivity**, or run
`bb voice-mode config set speechSensitivity low`, then restart voice chat.
Low requires louder, sustained sound to cut locally buffered playback. Realtime
sessions also use a higher `server_vad` threshold (0.8 / 0.65 / 0.5 for
Low / Medium / High) and near-field input noise reduction. A 700 ms silence
window ends a turn; this replaces semantic end-of-turn detection so the
activation threshold can be controlled. It can change the pace of replies.
GPT-Live has no equivalent server configuration in this plugin, so there the
setting changes local playback interruption only. This is a noise-tolerance
preset, not a guarantee of speech recognition or parity with the ChatGPT app;
try Medium if Low misses quiet speech. The optional `[Voice Mode]` tag is
independent and is kept as configured.

### Connection plugins

Voice Mode installs with none of these. Both below plug into the
`realtimeConnection` hook, so Voice Mode itself doesn't need to know about
them. Install one and leave **Connection mode** on Automatic. The Connection
section lists them too, with commands to copy.

**Realtime Gateway** — runs sessions through a Vercel AI Gateway key, so voice
bills to one gateway account and the bb host never needs an OpenAI key:

```bash
bb plugin install 'git:github.com/steveafrost/bb-plugin-realtime-gateway@v0.1.1'
bb realtime-gateway test   # mint a secret and open one real session
```

Docs: https://github.com/steveafrost/bb-plugin-realtime-gateway

**ChatGPT Realtime Connection** (`codex-realtime`, by gpambrozio) — hands
Voice Mode the ChatGPT token `codex login` already stores on disk. This is the
subscription path:

```bash
bb plugin install 'git:github.com/gpambrozio/bb-plugins@codex-realtime/v0.1.0' --plugin codex-realtime
```

Docs: https://github.com/gpambrozio/bb-plugins/tree/main/codex-realtime

Only one connection plugin can serve a session: if two are installed, Voice
Mode asks the first one discovery returns and ignores the rest. Uninstall the
other, or set the connection mode explicitly.

### Subscriptions and ChatGPT sign-in

Voice Mode has no subscription sign-in of its own. It talks to the OpenAI
Realtime API with an OpenAI API key, or with whatever credential a connection
plugin returns — so the subscription case is the `codex-realtime` plugin
above.

It is a community plugin, not maintained here. Sending that token to the
Realtime API is undocumented by OpenAI, and OpenAI already refuses it for at
least one voice model (`gpt-live-1`), so it can stop working without notice.
Whether the ChatGPT or Codex terms permit another program to reuse the Codex
sign-in this way is not something this project has verified. Voice chats
started this way count against that ChatGPT plan.

To see which path a session used, check the source Voice Mode logs
(`bb plugin logs voice-mode`). Setting the connection mode to **Connection plugin only** makes a
failing plugin's reason appear on screen instead of falling back to the key.

Without a usable plugin connection or API key, the session fails with setup
instructions. A plugin WebSocket handshake failure gets one connection
refresh attempt; the same selection rules apply if that refresh fails to
resolve a connection. Socket failures do not otherwise automatically switch
providers.

Keys stay on the bb server host; the browser only talks to the plugin's own
WebSocket route.

## GPT-Live

Pick a `gpt-live-*` model in **Realtime voice model**, or let a connection
plugin return `protocol: "openai-live"`. The Live model talks to you and
transcribes your speech natively, so **Input transcription model** does not
apply. It delegates tool calls (`send_to_agent`, `stop_agent`,
`get_agent_status`) to an OpenAI Responses model. **Delegation backend model**
picks that model. On Auto, Voice Mode takes the first current model from the
live catalog that matches `luna`, `nano`, `mini`, or `fast`, in that order.
If the catalog lists no model, the session fails with a setup message.

The agent's turn results reach the Live model as commentary, at most 900
characters each. Commentary is data. It never enters the instructions and
never triggers a tool. GPT-Live streams silent audio while idle, so Voice Mode
drops silent frames after a 400 ms hangover. Silent frames do not reset the idle timeout.

## Use

- Empty composer with the agent idle → click the waveform ("Start new voice
  chat"), or press **Ctrl+Shift+V** (Codex's shortcut) any time, including
  while the agent works. The same keys end the session. Rebind them in
  Settings → Keyboard ("Start or end voice chat"); the command is also in the
  palette.
- On the new-thread compose screen, the same waveform and shortcut start a
  local full-duplex voice session before any thread exists (expanded or
  compact/mobile composer). Discuss the task first; when you say "сделай, как
  обсудили" (or otherwise trigger a real task), Voice Mode creates the thread
  once with your selected project/environment/provider/model/reasoning/
  permission settings and a self-contained task that includes the actual voice
  discussion transcript. Closing the session before the first task creates no
  thread. Double starts and retries reuse the created thread instead of
  spawning duplicates; a failed send/spawn is surfaced to the voice model and
  the voice stage.
- Talk normally. Ask for anything that needs the codebase and the voice model
  sends it to the agent; ask "is it done?" any time; say "stop" to stop the
  agent. If the agent stops to ask you something (a question or a
  permission), the voice tells you to answer it in bb.
- Talk over the voice to interrupt it. The microphone button below the orb
  mutes and unmutes your mic while the session stays open; tapping the orb
  ends the voice chat. The low-poly orb spins slowly in silence, speeds up and
  turns warm orange while you speak, turns cool cyan/indigo while the voice
  model speaks, and stays neutral while your mic is muted.
- Leave the thread (Settings, another thread) and the conversation keeps
  going in a pill at the bottom of the sidebar, above its footer (bottom-left
  of the window when the sidebar is collapsed): mute, end, or ↩ back to the
  thread from there. **Sidebar widget** picks Detailed (with the thread's name,
  the default) or Compact (one line, no name).

## Privacy

While a session is on, the realtime provider you configured gets your
microphone audio, the selected thread's title/status, a bounded slice of its
recent actual timeline history (user and assistant text and tool names/status,
not tool output dumps), the latest confirmed assistant message when the thread
is idle, your **User context** setting, and each voice transcript (yours and
the voice model's) needed to carry the discussion. Additional system
instructions go only to the voice model as instructions; user context, thread
history, selection values and transcripts stay clearly quoted DATA messages.
Only allowlisted selection fields and a compact environment kind/id are sent
upstream; provider inputs, machine data and host paths are never sent.
Voice Mode does not read local files or private context stores.
Transcripts are scoped to one voice session, bounded (recent entries, about
4,000 characters, clipped long lines), kept in memory only, and dropped when
the session ends. Nothing is sent until you start a session.

Agent replies can quote text from anywhere (issues, web pages, files), so
Voice Mode treats them as data: they never go in the voice model's
instructions, replies to them can't call tools, and the voice model can
forward at most one message to the agent per thing you say. At dispatch time
the backend itself assembles the agent task from the actual current-session
transcript plus the user's request (and, when **Messages to agent** is
Rewritten, the voice model's rewritten instruction), so "сделай, как
обсудили" carries the earlier names, numbers, paths and constraints exactly as
spoken instead of trusting the rewrite alone. Delegated messages are bounded
to 8,000 characters on the wire (including any `[Voice Mode]` tag), keeping
the request start and end and the newest transcript lines, with
an explicit truncation note when anything is cut. Fixed handling rules are contributed
through BB agent instructions, not appended to visible messages. Task labels and
transcript roles are readable Russian; the optional `[Voice Mode]` tag remains
unchanged. BB applies contributed instructions when it constructs the next agent
session, not by hot-mutating one already running. After upgrading, use a new
thread, or stop/release the idle agent runtime before its next turn so BB can
rebuild its configuration; restarting only voice audio does not refresh an
already-running agent session. Existing historical messages are not rewritten.
Turn on
**Tag spoken messages** to start spoken messages with `[Voice Mode]` so the agent can
tell them from typed ones; it's off by default. Additional system instructions
cannot override the built-in safety, confirmation, permission or data-boundary
rules.

## Limits

- bb has no plugin slot for its send button or mic. Voice Mode finds them by
  bb's DOM markers (`[data-promptbox-send-menu]`,
  `button[aria-label="Start voice input"]`, `[data-promptbox-submit-group]`).
  If a bb update changes them, the waveform falls back to the composer's
  plugin action slot beside bb's own buttons: less Codex-like, but still
  there. The voice panel is a portal positioned from the composer's measured
  top edge and does not rely on those markers. bb's own send and dictation keep
  working either way.
- One session at a time per bb server; starting one in another thread ends
  the first. The public SDK cannot create an empty thread, so on the new-thread
  screen the session stays local until the first real delegated task; there is
  no placeholder agent turn. Selection must include project, provider, model and
  environment; reasoning level and permission mode may be absent when the
  composer has no value for them (for example a non-reasoning model), in which
  case SDK defaults are used and permission is never elevated.
- A session ends itself after 5 minutes with no speech and no reply playing
  (20 minutes while an agent turn is running), and after 30 minutes in any
  case, so a forgotten session doesn't keep streaming.

## Develop

```sh
npm install
npm run typecheck && npm test
bb plugin build && bb plugin install . --yes
```
