Talk to a thread's agent hands-free, the way ChatGPT and Codex voice work.

## What you get

- **A waveform where send is** when the composer is empty and the agent is idle, including the new-thread compose screen. Click it to start a voice chat. Type to bring the send arrow back. Or press **Ctrl+Shift+V** any time, like Codex. Rebind it in Settings → Keyboard.
- **Full duplex with barge-in.** Talk over the voice and it stops at once. The voice model knows how much you heard.
- **One assistant, voice and work together.** The voice model hands self-contained tasks (including the actual voice discussion details) to the thread's work, stops it when you say stop, and reports only confirmed results when the turn ends. On the new-thread screen the thread is created on the first real task with the composer's selected settings. It also tells you when work waits on you in bb.
- **A live pill** in place of the mic shows status, mute, end, and a waveform that follows your voice and the reply. If you navigate away, it continues in a sidebar pill (with the thread's name, or a compact one-liner) and links back to the thread.

## Setup

Install a plugin that provides realtime connections (for example, a company AI proxy plugin) and leave **Connection mode** on Automatic. That plugin picks the model. Or add an OpenAI API key under **Connection**, which talks to OpenAI directly, and pick the model under **Models**. You always pick the voice here. The Connection section says which one a session would use.

Voice Mode supports `gpt-realtime-*` and GPT-Live (`gpt-live-*`) models. GPT-Live hands tool calls to an OpenAI Responses model. Leave **Delegation backend model** on Auto, or pick one under **Advanced model overrides**.

## Notes

- While a session is on, the realtime provider gets your mic audio, a bounded data context (user context setting, thread title/status, recent user/assistant/tool history, confirmed message, and only a compact display allowlist of selection fields and environment kind/id, never provider inputs, machine data or host paths), and voice transcripts scoped to the session. Additional system instructions are appended to the base rules and cannot override safety or data boundaries; user context/history are quoted data, and no local files or private context stores are read. Sessions end after 5 idle minutes (20 while work runs) and after 30 minutes regardless.
- By default, your words reach the agent as transcribed. Set **Messages to agent** to Rewritten to have the voice model write the request instead. Either way the server assembles the task with the bounded actual voice transcript when earlier discussion matters (at most 8,000 characters on the wire, with an explicit truncation note when cut), and forwards at most one message per thing you say. Voice Mode treats thread replies as data, so the voice model cannot act on them. Additional instructions, user context, and the opt-in **Unified assistant preset** live in **Voice & behavior** and `bb voice-mode config`.
- Every setting is also on the command line: `bb voice-mode config`. The OpenAI API key is kept in a file only your user can read on the bb host and is never shown again.
- bb has no plugin slot for the send button or mic, so the plugin relies on bb's composer markup. If a bb update changes that markup, the waveform falls back to sitting beside bb's buttons instead of replacing send. A bb update never affects bb's own send and dictation.
