---
name: broadcast
description: Send an in-game chat message visible to every player on the Satisfactory dedicated server. Use when the user asks to "tell everyone", "broadcast", "announce", "notify the server". Can also format common notifications (status digest, brownout warning, ping accompaniment).
disable-model-invocation: true
model: inherit
effort: low
---

# broadcast

Send a chat message to every player in the running game via `frm chat`.

## When to use

- User asks: "tell everyone…", "broadcast…", "announce…", "let the team know…"
- Paired with a ping when the user asks for both ("ping the train and let everyone know").
- Periodic status digests if the user explicitly sets one up (e.g. "every 30 min broadcast power headroom").

## Workflow

1. **Compose the message.** Keep it short — in-game chat truncates at ~256 chars. One line is best.

2. **Send it.**
   ```
   frm chat "<message>"
   ```

3. **Tell the user what was sent**, one line: `Sent: "<message>"`.

## Standard message templates

These are starting points — adapt to the actual data, don't send literally.

**Status digest** (after `frm status`):
> 🏭 [HHMM] Pwr {gen}/{load} GW · Top starved: {item1} {pct}%, {item2} {pct}% · Idle: {n}

**Brownout warning** (when headroom < 10% or fuse risk):
> ⚡ Power utilization {pct}% — {circuit} approaching capacity. Pause overclocks if able.

**Train alert** (when `Derailed || PendingDerail`):
> 🚂 Train "{name}" {status} near {nearest_station}. Pinging location.

**Ping accompaniment** (paired with `frm ping`):
> 📍 Pinged {target} — check your map.

**Milestone reminder** (from `frm schematics`):
> 🎯 Tier {n} ready to submit at HUB: {parts_summary}.

## Don'ts

- Don't broadcast unprompted. The user must ask.
- Don't broadcast diagnostic noise ("starvation detected on circuit 4") that nobody can act on without context.
- Don't @mention or impersonate players.
- Don't repeat identical messages within a few minutes — players will mute the channel. If a condition persists, say so once and stop.
- Don't include the FRM auth token, internal IDs, or anything from `.env` in the message.

## Quoting and shells

- Avoid embedded double-quotes — escape them or use a single-quoted message body. Both PowerShell and Bash handle simple double-quoted args.
- If the message contains a `$`, PowerShell will interpret it as a variable; use single quotes or backtick escaping.

## Example

User: "Let everyone know the south fuel plant is down for maintenance."

```
$ frm chat "South fuel plant is offline for maintenance — expect ~3 GW power dip until it's back."
```

Reply:
> Sent: "South fuel plant is offline for maintenance — expect ~3 GW power dip until it's back."
