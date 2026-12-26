# Changelog

## 0.3.11-rei.16

- Clear stale dictation claims after a tab closes. Preserve live and newly opened tabs, and never replay a blocked click.

## 0.3.11-rei.15

- Coordinate the microphone across Voice Mode windows and threaded native dictation without changing BB core or browser audio APIs. A Voice Mode start (button or shortcut) asks the previous Voice Mode in any window to release the microphone and waits for its teardown; a failed or timed-out release keeps the microphone blocked with an error.
- The first native dictation click while a Voice Mode is active only releases it, with a hint to click again; the second reaches BB unchanged. While native recording is active, new Voice Mode connections are blocked with a clear message. Native recording is never stopped, replayed, cancelled, downloaded or submitted by this guard; no audio, transcript or thread identifiers cross the coordination channel.
- Native starts made by shortcuts are detected once BB's recording controls appear; the guard stops only our Voice Mode then. Releases wait for a late microphone permission/capture and page unload stops local voice. Existing settings, audio scheduling, realtime models and UI styling are unchanged. Dictation control detection remains tied to BB's composer markup and needs live regression checks after BB upgrades.

## 0.3.11-rei.14

- Add bounded, privacy-safe startup measurements and `bb voice-mode timings [--json]`: local preflight/teardown, browser WebSocket, backend reads and connection metadata, each upstream handshake/retry, session configuration, READY, player setup, microphone permission/device acquisition and capture setup, and the transition to listening/speaking. Monotonic browser/server clocks are kept separate. The latest ten records stay in memory until plugin reload; numeric summaries are retained in plugin logs.
- Keep audio initialization order, authorization, mute, interruption, cue timing and UI unchanged. No startup speedup is claimed: real device measurements are needed before choosing an optimization. Diagnostics failures cannot break capture/teardown; late upstream-open events from a replaced/closed socket are ignored.

## 0.3.11-rei.13

- Connecting now shows only small particles moving clockwise on a circular path, without the sphere. Once the session is ready, the low-poly sphere grows from the centre over 420ms while the loader fades into its normal orbiting particles. This transition does not delay audio readiness. Errors retain the red sphere; reduced motion uses static loader dots and an immediate sphere, with no growth animation. Layout, click-to-stop, mute and exit animation are unchanged.

## 0.3.11-rei.12

- Retain the last voice-panel frame for 300 ms after the session stops: show a short orb press/rebound, then fade and lower the panel. Audio/microphone teardown begins immediately; the visual exit does not keep the session running. Repeated activations during the exit are ignored, and restarting cancels the old exit timer. Reduced motion uses a short opacity-only fade.
- Desktop new-thread screens now host the voice panel in its own layout row above the composer, with a 14px gap. The input moves below the panel instead of being covered by a clamped overlay. The row is removed on close, desktop/mobile resize or binding to an existing thread. Mobile retains the floating layout, existing threads retain their centred overlay and stable scroll reserve.
- Resume the cue AudioContext from the stop gesture as well as start. Wait for a suspended/interrupted context to resume before scheduling notes against its clock, recreate closed contexts, and discard obsolete pending connect cues when disconnect supersedes them. Sound S1 and its volume are unchanged.

## 0.3.11-rei.11

- Keep the voice panel on screen on the new-thread compose screen: its composer is tall and sits mid-screen, so anchoring the panel above the composer's top edge pushed it off the top. The panel offset is now clamped so its top stays at least 12px from the viewport top (measured with the panel's own height, re-measured via ResizeObserver); on a thread docked at the bottom nothing changes.


## 0.3.11-rei.10

- Centre the voice panel over the chat column instead of the whole window: bb's sidebar pushes the thread and its composer right of the window centre, so the panel looked off-centre. `VoiceStage` now measures the composer's left/right edges and shifts the panel by half the difference between its left and right margins (`--vm-composer-left` / `--vm-composer-right`), and re-measures on composer and thread-pane resize (sidebar collapse) and window resize. Mobile/centred composers are unchanged (offset 0).


## 0.3.11-rei.9

- Replace the scaling CSS orb with a low-poly 3D sphere drawn on a small 2D canvas (`voice-orb.tsx`; subdivided icosahedron, 80 even triangles — round silhouette, no outline, soft specular). It spins clockwise from left to right (around the vertical axis like a planet): slow in silence, fast while someone talks, with small particles orbiting around it (behind and in front of the sphere).
- Mood colours and speed: neutral slate and ~12°/s when silent; warm orange and ~84°/s while the user speaks (mic level above a threshold, held ~420 ms so words do not flicker); cool cyan/indigo and ~64°/s while the voice model speaks; red and nearly still on error. Muted listening stays neutral.
- Tap feedback P1: the orb presses in with a spring on pointer down and bounces back on release, plus a soft highlight; no vibration. Reduced motion draws one still sphere (colour still follows state, no spin/particles/bounce); hidden tabs pause the loop; the loop runs continuously otherwise.
- Add synthesized connect/disconnect sound cues (set S1, `sounds.ts`): warm rising two-note sine bloop on connect (D5→A5), darker, quieter falling triangle pair on disconnect (E5→A4), low-passed, no audio files; primed on the start click for browser autoplay rules. New **Sound cues** setting (`sounds`, default on) in Voice & behavior and `bb voice-mode config`.
- Unchanged: non-modal panel above the composer, 68px mic toggle, status/hint/caption, click-through layer, scroll reserve, and click-to-end behaviour.


## 0.3.11-rei.8

- Fix scroll jitter at the bottom of the chat while the voice panel is open. The reserved trailing padding was keyed on bb's `[data-scroll-attached]` attribute, which bb adds only while the thread is at the bottom and removes as soon as you scroll away: near the bottom the padding (and content height) switched on and off, so the scroll position bounced. The plugin now marks the scroll content element itself (`data-voice-mode-content`, found as the sibling before `[data-scroll-footer]`) and keeps the padding stable whether or not bb considers the thread attached. The prototype page also has a fixed height now so an auto-height preview host cannot grow in a loop as the reserve changes.


## 0.3.11-rei.7

- Reserve trailing space in the thread's scroll content while the voice panel is visible, sized to the panel height plus its gap to the composer, so scrolling to the very bottom shows the last messages fully above the panel instead of under it. Works on bb's `[data-page-scroll-viewport]` / `[data-scroll-attached]` content, re-measured with `ResizeObserver` when the panel or composer changes height and cleared on unmount. Non-modal behavior, orb, mute controls and the panel's position above the input are unchanged.


## 0.3.11-rei.6

- Make the microphone mute/unmute button larger: 68px with a 28px icon (was 46px / 20px; 60px / 25px on narrow screens), about 1.5x. The panel's column gap is slightly tighter (8px) to keep it compact; the orb is unchanged and the panel still sits 14px above the composer.


## 0.3.11-rei.5

- The voice stage is no longer a full-screen modal. It is now a compact translucent panel just above the composer, measured from the composer form's top edge (so it never covers the input and follows the input as it grows), with the orb and mic toggle inside. The layer ignores pointer events, so the thread above stays visible, scrollable, selectable and clickable — only the orb and the mic button take clicks. Removed the dialog semantics and the autofocus (the panel no longer steals focus from the thread). Status, hints, captions, mute states and the orb animation are unchanged.

## 0.3.11-rei.4

- Replace the live bottom pill (waveform bars, "Listening" text, mute and end) with a full-screen voice stage: one centered orb that swells and lifts with the live audio level (your mic while you talk, the voice model's voice while it speaks), a microphone toggle below it, and a tap on the orb to end the voice chat. The orb turns blue while the model speaks, greys out and settles while your mic is muted, and the status line spells out "Listening · microphone muted" / "Speaking · microphone muted". Error captions show in the stage and a tap on the orb dismisses them. Keyboard focus lands on the orb when the stage opens; reduced-motion and hidden-tab behavior match the old waveform. The sidebar/widget shown while the thread is off screen is unchanged.

## 0.3.11-rei.3

- Keep the optional `[Voice Mode]` tag, replace the English task wrapper with readable conversation data, and contribute standing handoff/authority rules through BB agent instructions instead of repeating them in visible requests.
- Add `speechSensitivity` (Low / Medium / High) to settings and CLI. One preset tunes local buffered-playback barge-in and Realtime server VAD; enable near-field Realtime noise reduction. Restart voice chat to apply; GPT-Live only supports the local part.

## 0.3.11-rei.2

- Label rewritten task text as an assistant draft, not authoritative user wording. Actual user transcripts take precedence over summaries and voice replies for spelling, spacing, names, numbers, paths, constraints and authorization.

## 0.3.11-rei.1 (unified voice fork)

- Start full-duplex voice chat from the new-thread compose screen (expanded and compact/mobile, plus Ctrl+Shift+V): selection (project/environment/provider/model, plus optional reasoning/permission when the composer provides them) is validated and used to create the thread once on the first real delegated task; no placeholder agent turn, no duplicate spawn on retry/double start, failures surfaced, session cleanup preserved.
- Add `additionalInstructions` and `userContext` settings (UI textareas with explicit Save and opt-in **Insert Unified assistant preset**, plus `bb voice-mode config`). Instructions append after base rules and cannot override safety, confirmation, permission or data-boundary rules; user context and bounded thread history (from public SDK timeline) are quoted data, with no local file reads.
- Server-side delegated task assembly includes the bounded actual voice transcript (scoped per session, ordered by utterance/response identity, exact names/paths/numbers preserved within an 8,000-character wire budget with explicit truncation notice), including for `messageText: rewritten`; "сделай как обсудили" now arrives self-contained. Agent handoff only happens on a tool call authorized by user speech.
- Only allowlisted selection fields and a compact environment kind/id reach the realtime provider; provider inputs, machine data and host paths stay server-side for validated thread spawn.
- Unify voice and work as one first-person assistant: base instructions, tool descriptions, statuses and confirmations avoid routing narration while keeping accepted vs completed vs failed honesty; agent results reach voice only as confirmed-data updates, and stale output is not reported while work runs.

## 0.3.10

A second polish pass on the settings page (#19).

- Put **Connection** first so setup status and next steps are immediately visible, and report detected plugins honestly (`Plugin detected: <name>`) instead of implying a tested live connection.
- Match bb's native Configuration card background and border tokens across all three sections, drop redundant section subtitles, and shorten the everyday control descriptions.
- Keep the connection-plugin install guide collapsed by default in Automatic mode (still expanded in Plugin-only mode), distinguish saving vs replacing an existing OpenAI API key, and state Automatic fallback behavior plainly.
- Stop showing a misleading missing-model warning or auto-expanding **Advanced model overrides** when a model catalog request fails.
- Add 2 px keyboard focus outlines, associate descriptions with controls, and keep collapsed override summaries visible at narrow widths.

## 0.3.9

A redesigned settings page (#18).

- Replace bb's flat Configuration form with three sections that share one look: **Voice & behavior**, **Connection** and **Models**. Labels are plain words, each row has one line of help, and the page follows bb's theme.
- Show at the top of Connection what a session would use right now: the connection plugin found, your OpenAI API key, or "Not configured".
- Show only what the chosen connection mode uses. Plugin-only mode hides the API key, key-only mode hides the connection plugins, and automatic mode tucks away whichever one you do not need. The connection plugins, with a Copy button on each install command, moved into this section.
- Keep the realtime voice model up front and fold the transcription and delegation models under **Advanced model overrides**, which opens by itself when one is customized or missing from the live catalog.
- Keep the OpenAI API key in a file only your user can read (mode `0600`) in the plugin's data directory, instead of bb's settings. The settings page and `bb voice-mode config` can save or remove it and never show it. On bb versions without a plugin directory (before 0.52) the key stays in bb's secret setting.
- Add `bb voice-mode config`, `config set <key> <value>` and `config unset <key>` for every setting, the three models and the API key. It replaces `bb plugin config voice-mode`.
- Move settings saved by an earlier version over by themselves on the first load. Nothing needs to be set again.

## 0.3.8

Fixes from a bug hunt against bb 0.52 (#17).

- Float the away-from-thread pill when the sidebar is collapsed. bb keeps a collapsed sidebar in the DOM at full width (inert and invisible in Rail mode, off the left edge in List mode), and the pill was placed inside it, out of sight and out of reach, while the session kept listening.
- Put the pill above the sidebar footer in List mode, where the footer is part of the sidebar body, instead of below Settings.
- Find bb's dictation mic under every label it takes: with a microphone warning or an unsupported browser it is no longer "Start voice input", and it then stayed on screen beside the live pill.
- Leave bb's send button alone while it is sending a message or uploading a file, instead of flashing the waveform over its spinner.
- Clear "waiting for you" once you answer the agent's question in bb. bb sends no event for that, so the session kept reporting a question as open: messages were announced as queued behind it, and the session ended after 5 idle minutes instead of waiting for the agent.
- Stop announcing a turn you stopped by voice as a finished one.
- Always close the upstream voice connection when a session ends, even if the browser socket is already closing, and start the idle timer only once the socket opens.
- Make `stop()` and the next `start()` wait for a teardown in progress, so two runs never hold the microphone at once, and put the pill away when a restart is cancelled while it waits.
- Compact composer: follow the composer form in the DOM, so the button appears when the form mounts late and goes when it leaves, and stop warning during an ordinary thread switch.
- Model settings: reload the model lists when the connection or the API key changes, ignore answers that arrive out of order, keep a failed read of your saved choices on screen, and retry it from Refresh models.
- Stop the waveform animating when it has nothing to show: muted, under reduced motion, or in a hidden tab.
- Hold the waveform button's transitions for two frames, so they cannot start before its first paint.

## 0.3.7

Fixes from a bug hunt across the composer, the session lifecycle and the realtime backend (#16).

- Stop the waveform button painting as a square box, a send arrow or a double button for a frame on thread switch, composer mount and session start. Its look is copied before first paint and its transitions are held until it has painted once.
- Put the pill straight into the sidebar, in the chosen widget style, when you leave a live thread. The previous thread's pill no longer slides closed inside the next thread's composer.
- Show an error that happens while you are away from the thread in the sidebar pill, and clear it, instead of leaving it stale in the thread.
- Keep bb's dictation mic visible on touch devices in an empty composer, and re-read the waveform's size when the composer changes width.
- Compact composer: send an unhosted session to the floating pill, and host the button only when there is exactly one compact composer and one compact form.
- Give each `start()` its own run: a double start opens one socket, a `stop()` during connect cancels it, and an old cleanup cannot clobber a restarted session.
- Show an error when the socket closes before READY instead of going quiet (#15).
- Release the mic if capture setup fails after permission is granted, and resume suspended audio contexts.
- Stop assistant transcript deltas releasing the barge-in latch.
- Retry or release a refused `response.create` instead of blocking later spoken updates.
- Fall back to the API key in auto mode when the catalog plugin cannot list models.

## 0.3.6

- Keep queued voice playback interruptible during quiet PCM pauses: `JitterBuffer` tracks the last queued sample above the silence threshold, `Player` exposes `hasQueuedSpeech`, and `VoiceSession` gates local barge-in on `player.playing || player.hasQueuedSpeech` without changing the Speaking pill or latching on trailing silence (#14).

## 0.3.5

- Buffer assistant PCM playback through an `AudioWorklet` jitter buffer (with a `ScriptProcessorNode` fallback) so uneven packet delivery plays smoothly without losing barge-in or GPT-Live silent-frame filtering. Thanks to Ainur Minibaev (#12).
- Remove vendor-specific provider routing and settings labels: Voice Mode now prefers the active `realtimeConnection` plugin's `models.list` catalog (falling back to any other catalog plugin), retries once without a `model` override if a strict provider rejects it, and uses provider-neutral copy (#11).
- Update `@get-bb/plugin-sdk` to `0.6.157` (matching bb 0.50.1) and `hono` to `^4.13.16` while keeping `engines.bbPluginSdk` at `>=0.6.132` (#13).

## 0.3.4

- Pin the connection plugin install commands in settings and the README to exact tags (Realtime Gateway `v0.1.1`, `codex-realtime/v0.1.0`). bb treats a tag as pinned, so `bb plugin update` no longer follows new releases of those repositories.

## 0.3.3

- Say to update the connection plugin when it is installed but too old to list models. Shopify AI before 0.6.0 provides `realtimeConnection` without `models.list`, and the model pickers used to say to install it.

## 0.3.2

- Stop returning the previous task's output from `get_agent_status` while the agent is active or starting. The reply says work is still in progress.
- Say the user needs to answer or approve in bb when an interaction is pending, without the latest message.
- Tell the voice to acknowledge a sent task and wait for its result, and not to treat a pending result as missing project context.

## 0.3.1

- Copy a custom legacy realtime model setting to the picker on first start. Keep any saved picker selection.

## 0.3.0

- Add GPT-Live (`gpt-live-*`, protocol `openai-live`) support. Voice Mode connects to `wss://api.openai.com/v1/live/sessions` with an OpenAI API key, or to the URL that a `realtimeConnection` plugin returns.
- Delegate GPT-Live tool calls to an OpenAI Responses model. Pick it in the new **Delegation backend model** setting, or leave it on Auto to use the fastest live OpenAI model (`luna`, `nano`, `mini`, then `fast`). No model ID is hardcoded.
- Drop the silent PCM16 frames that GPT-Live streams while idle, so the pill returns to listening and idle timeouts count only real speech.
- Send agent turn results to GPT-Live as `session.commentary.append`, truncated to 900 characters. Agent output never enters the instructions and never triggers tools.
- Close GPT-Live sessions with `session.close` and fall back to closing the socket after 1.5 seconds.
- Add `api` to `VoiceModelOption`, `delegationModel` to `VoiceModelSelection`, and the `delegation` scope to `models.list`. Stored selections without `delegationModel` still load.
- Keep the `openai-realtime` protocol unchanged.

## 0.2.2

- Accept `groupLabel` and `latestModelsOnly` from `shopify-ai` `models.list` and propagate them through `voiceModeRpcContract["models.list"]` to settings.
- Group model pickers into `<optgroup>` sections by `groupLabel` (falling back to normalized vendor labels) in server order when multiple groups exist.
- Show a muted filter note instead of a destructive error when `latestModelsOnly` hides a retained model.
- Keep `settings.tsx` free of runtime imports from modules that import `@get-bb/plugin-sdk`.

## 0.2.1

- Restore the defaults `gpt-realtime-2` for API key connections, `gpt-4o-mini-transcribe` for input transcription, and the `marin` voice.
- Keep the selected model in each dropdown when the live catalog is empty, unlisted, or offline. The lists still come from live `realtime` and `audio_transcription` catalogs.
- A connection plugin keeps its own model until you pick one in the settings.

## 0.2.0

- Replace hardcoded realtime and transcription model lists with live dropdowns populated from the Shopify AI plugin or OpenAI.
- Scope the sidebar DOM observer once mounted and replace deprecated Zod URL and Web Audio APIs.
- Target `@get-bb/plugin-sdk@0.6.132`, `zod@4.6.7`. The source repository continues to use `tsc` for typechecking.
