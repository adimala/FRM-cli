# Error Logging Plan — `frm` CLI

**Status:** Plan only — nothing implemented.  
**Scope:** Append-only structured error log, classification, scrubbing, rotation, and a `frm errors` read command.  
**File count:** 2 new files, 1 modified.

---

## 1. Log Format

Each log entry is a single JSON object written on one line (JSONL). The file is
`~/.frm/errors.jsonl` — one entry per failure, newest entries at the bottom.

### TypeScript interface

```ts
// src/errorLog.ts

export type ErrorClass =
  | 'network'      // FrmError, no HTTP status — fetch threw (connection refused, timeout, etc.)
  | 'frm-api'      // FrmError with HTTP status — endpoint returned error payload or non-2xx
  | 'config'       // missing FRM_URL / FRM_AUTH_TOKEN / SF_API_URL
  | 'user-input'   // bad CLI args, --target missing, etc.
  | 'runtime';     // anything else

export interface ErrorLogEntry {
  /** ISO-8601 UTC timestamp. */
  ts: string;
  /** Commander command name, e.g. "plan", "factory", "coord". Undefined if parse failed. */
  command: string | undefined;
  /** Classified error type. */
  class: ErrorClass;
  /** Scrubbed error message (host/token redacted). */
  message: string;
  /** Scrubbed stack trace. Omitted for user-input and config errors (not useful). */
  stack?: string;
  /** HTTP status code, if the error came from an HTTP response. */
  httpStatus?: number;
  /** FRM endpoint path, if available (e.g. "/getFactory"). */
  endpoint?: string;
  /** Wall-clock duration of the command in ms, from preAction hook to die/catch. */
  durationMs: number | undefined;
  /** Process exit code used. */
  exitCode: number;
}
```

**Rationale for JSONL:** one entry per line; safe to `fs.appendFileSync`; trivially
`tail`-able and parseable with `JSON.parse` per line. No schema migration needed when
fields are added — readers just ignore unknown fields.

**No argv field:** raw argv leaks chat message content, player names, and potentially
server addresses. Log only the command *name* and whether key options were present
(already captured as `command` + `endpoint`). This is a deliberate privacy decision —
see Section 7.

---

## 2. Log File Location

```
~/.frm/errors.jsonl
```

Use `os.homedir()` from Node's `os` module, not a cwd-relative path. The `.frm-cache/`
directory already exists per project (factory-map cache), but errors are global to the
tool installation and should survive across project directories.

The directory `~/.frm/` is created with `mkdirSync(..., { recursive: true })` on first
write. On Windows this resolves to `C:\Users\<user>\.frm\errors.jsonl`.

---

## 3. Integration Point

### Why `die()` is the canonical hook

`die()` is called from ~20 places in `cli.ts` for every fatal exit path. It calls
`process.exit()` directly, bypassing the `.catch()` at line 785. The `.catch()` itself
ends with `die(...)` (lines 787/789), so `die()` is the single convergence point for
all failures. Instrumenting `die()` captures everything.

### Instrumentation sketch

**New module-level context object in `cli.ts`:**

```ts
// Near the top of cli.ts, after imports.
// Stash per-invocation context; written by preAction hook, read by die().
const _ctx = {
  command: undefined as string | undefined,
  startedAt: undefined as number | undefined,
};
```

**`preAction` hook (captures command name + start time):**

```ts
// After `const program = new Command(...)` definition, before any .command() calls.
program.hook('preAction', (_thisCmd, actionCmd) => {
  _ctx.command = actionCmd.name();
  _ctx.startedAt = Date.now();
});
```

**Updated `die()` — now calls `appendErrorLog` before exiting:**

```ts
function die(msg: string, code = 1, errClass?: ErrorClass): never {
  process.stderr.write(`Error: ${msg}\n`);
  appendErrorLog({
    command: _ctx.command,
    class: errClass ?? 'user-input',  // die() without an error obj = user-input
    message: msg,
    durationMs: _ctx.startedAt !== undefined ? Date.now() - _ctx.startedAt : undefined,
    exitCode: code,
  });
  process.exit(code);
}
```

**Updated `.catch()` — passes the full Error to a separate helper:**

```ts
program.parseAsync().catch((err) => {
  if (err instanceof FrmError) {
    const msg = `[${err.endpoint}] ${err.message}`;
    appendErrorLog({
      command: _ctx.command,
      class: classifyError(err),
      message: msg,
      stack: err.stack,
      httpStatus: err.status,
      endpoint: err.endpoint,
      durationMs: _ctx.startedAt !== undefined ? Date.now() - _ctx.startedAt : undefined,
      exitCode: 1,
    });
    die(msg);  // die() will attempt to log again — prevent double-logging with a flag
  }
  const msg = err?.message ?? String(err);
  appendErrorLog({
    command: _ctx.command,
    class: classifyError(err),
    message: msg,
    stack: err?.stack,
    durationMs: _ctx.startedAt !== undefined ? Date.now() - _ctx.startedAt : undefined,
    exitCode: 1,
  });
  die(msg);
});
```

**Double-logging guard:** The `.catch()` handler currently calls `die()` at the end.
After instrumenting both, `die()` would log a second time. Fix with a module-level
`let _logged = false;` flag: `appendErrorLog` sets it after first write; die() skips
logging if already set. This is simpler than restructuring the catch handler.

### Optional: capture commander parse errors

Commander's own parse errors (unknown command, missing required option) print directly
and call `process.exit` before the `.catch()` is reached. To capture these:

```ts
program.exitOverride();  // converts commander's process.exit() to thrown CommanderError
```

`CommanderError` from commander is then caught by the `.catch()` and classified as
`user-input`. This is **optional** — commander already prints a helpful message; logging
it provides pattern data for "which flags are most mistyped" analysis. The
`exitOverride()` call goes immediately after `new Command('frm')`.

---

## 4. Error Classification

Implemented as `classifyError(err: unknown): ErrorClass` in `src/errorLog.ts`.

```ts
import { FrmError } from './client.js';
import { CommanderError } from 'commander';

export function classifyError(err: unknown): ErrorClass {
  if (err instanceof FrmError) {
    // status undefined = fetch() threw (network, timeout, ECONNREFUSED)
    // status set = HTTP error or FRM {error:...} payload
    return err.status === undefined ? 'network' : 'frm-api';
  }
  if (err instanceof CommanderError) {
    return 'user-input';
  }
  if (err instanceof Error) {
    const msg = err.message;
    if (
      msg.startsWith('FRM_URL not set') ||
      msg.startsWith('FRM_AUTH_TOKEN not set') ||
      msg.startsWith('SF_API_URL not set')
    ) {
      return 'config';
    }
  }
  return 'runtime';
}
```

**`die()` call sites with inline classification:**  
Most `die()` calls in `cli.ts` are user-input errors (bad args, --target missing, etc.).
The updated `die()` signature accepts an optional `errClass` parameter that defaults to
`'user-input'`. The handful of `die()` calls that indicate config issues (e.g.
`die('SF_API_URL not set ...')`) should pass `'config'` explicitly. There are 3 such
calls in `cli.ts` (lines 689, 708, and the `login` command).

**Summary table:**

| Condition | Class |
|---|---|
| `FrmError`, `status === undefined` | `network` |
| `FrmError`, `status` set | `frm-api` |
| `CommanderError` (via `exitOverride`) | `user-input` |
| `Error` with config-missing message | `config` |
| `die()` called directly | `user-input` (default) |
| Anything else | `runtime` |

---

## 5. Log Rotation / Size Management

Strategy: **single-rotation on write** — check size before appending; if over threshold,
rename to `errors.jsonl.1` (overwriting any previous `.1`), then write fresh.

```ts
const LOG_PATH = path.join(os.homedir(), '.frm', 'errors.jsonl');
const LOG_MAX_BYTES = 512 * 1024; // 512 KB

function rotateIfNeeded(): void {
  try {
    const stat = statSync(LOG_PATH);
    if (stat.size > LOG_MAX_BYTES) {
      renameSync(LOG_PATH, LOG_PATH + '.1');
    }
  } catch {
    // File doesn't exist yet — first write; no rotation needed.
  }
}
```

Total bounded disk use: ~1 MB (two files, 512 KB each). No external deps, no cron job,
no daemon required. The rotation is synchronous (required — see below).

**Why synchronous I/O is required:** `process.exit()` in `die()` terminates the process
immediately, aborting all in-flight async I/O. `fs.appendFileSync` with append mode
(`'a'`) is the only safe way to guarantee the entry is flushed before exit. This
applies to both `appendFileSync` and `renameSync`.

---

## 6. `frm errors` Read Command

### Behavior

Reads `~/.frm/errors.jsonl` (and optionally `.jsonl.1` for the prior rotation), parses
line-by-line, applies filters, returns JSON to stdout via `out()`.

### Options

```
frm errors
  --last <n>        Return last N entries (default 50)
  --command <name>  Filter by command name (exact match)
  --class <class>   Filter by error class: network | frm-api | config | user-input | runtime
  --since <iso>     Filter entries at or after this ISO timestamp (e.g. 2026-05-01)
```

### Output shape

```ts
interface ErrorsCommandOutput {
  logPath: string;          // absolute path to log file
  totalInLog: number;       // total entries in log (before filters)
  count: number;            // entries returned after filters
  entries: ErrorLogEntry[]; // filtered + sliced entries, oldest-first
}
```

### Implementation sketch (`src/commands/errors.ts`)

```ts
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { ErrorLogEntry, ErrorClass } from '../errorLog.js';

export interface ErrorsOpts {
  last?: number;
  command?: string;
  class?: ErrorClass;
  since?: string;
}

export function readErrors(opts: ErrorsOpts = {}): ErrorsCommandOutput {
  const logPath = path.join(os.homedir(), '.frm', 'errors.jsonl');
  if (!existsSync(logPath)) {
    return { logPath, totalInLog: 0, count: 0, entries: [] };
  }
  const lines = readFileSync(logPath, 'utf8')
    .split('\n')
    .filter(Boolean);
  const all: ErrorLogEntry[] = lines.flatMap((l) => {
    try { return [JSON.parse(l) as ErrorLogEntry]; } catch { return []; }
  });
  const sinceMs = opts.since ? new Date(opts.since).getTime() : undefined;
  let filtered = all.filter((e) => {
    if (opts.command && e.command !== opts.command) return false;
    if (opts.class && e.class !== opts.class) return false;
    if (sinceMs && new Date(e.ts).getTime() < sinceMs) return false;
    return true;
  });
  const total = all.length;
  const n = opts.last ?? 50;
  filtered = filtered.slice(-n);
  return { logPath, totalInLog: total, count: filtered.length, entries: filtered };
}
```

### Registration in `cli.ts`

```ts
program.command('errors')
  .description('Show recent CLI error log entries from ~/.frm/errors.jsonl')
  .option('--last <n>', 'Return last N entries (default 50)', '50')
  .option('--command <name>', 'Filter by command name')
  .option('--class <class>', 'Filter by error class: network | frm-api | config | user-input | runtime')
  .option('--since <iso>', 'Filter entries since ISO date (e.g. 2026-05-01)')
  .action((opts) => {
    out(readErrors({
      last: num(opts.last, 50),
      command: opts.command as string | undefined,
      class: opts.class as ErrorClass | undefined,
      since: opts.since as string | undefined,
    }));
  });
```

Note: `frm errors` does not require `cfg()` — it reads a local file. No FRM_URL needed.

---

## 7. Privacy / Scrubbing

The log must not contain: server IP/host, FRM auth token, SF API token, player names,
or chat message content.

### Scrubbing function

```ts
// src/errorLog.ts

export function scrubMessage(msg: string, cfg?: { url?: string; token?: string; sfApiToken?: string }): string {
  let s = msg;
  if (cfg?.url) {
    try {
      const host = new URL(cfg.url).host;  // e.g. "192.168.1.100:8080"
      s = s.replaceAll(host, '<frm-host>');
    } catch {}
  }
  if (cfg?.token) s = s.replaceAll(cfg.token, '<token-redacted>');
  if (cfg?.sfApiToken) s = s.replaceAll(cfg.sfApiToken, '<sf-token-redacted>');
  return s;
}
```

### What is redacted

| Data | Where it appears | Redaction |
|---|---|---|
| FRM host + port | `FrmError.message` (URL in fetch error), `cfg.url` | Replace `new URL(cfg.url).host` with `<frm-host>` |
| FRM auth token | Potentially in error messages if leaked | Replace verbatim string with `<token-redacted>` |
| SF API token | Same | Replace with `<sf-token-redacted>` |
| Player names | In `--from <player>` or chat args | **Not logged at all** — argv is never written to the log |
| Chat message content | `frm chat <message...>` | Same — argv not logged |

**Argv is never logged.** The `command` field in the log entry is just the command
name (e.g. `"chat"`, `"plan"`), not its arguments. This avoids accidentally logging
player names, factory labels, chat messages, or item names that users may consider
sensitive.

### Where scrubbing is applied

The `appendErrorLog` function in `src/errorLog.ts` accepts an optional `cfg` parameter
and calls `scrubMessage` on `message` and `stack` fields before writing. The caller
passes `cfg` when available (i.e. when `getConfig()` succeeded). For config errors
(where `cfg()` failed), no URL/token exists to scrub anyway.

---

## 8. `src/errorLog.ts` — Full Module Outline

This is the only new non-command module. It encapsulates all log I/O.

```ts
// src/errorLog.ts
import { appendFileSync, mkdirSync, statSync, renameSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export type ErrorClass = 'network' | 'frm-api' | 'config' | 'user-input' | 'runtime';

export interface ErrorLogEntry { /* ... as defined in Section 1 ... */ }

export function classifyError(err: unknown): ErrorClass { /* ... Section 4 ... */ }

export function scrubMessage(msg: string, cfg?: ...): string { /* ... Section 7 ... */ }

const LOG_DIR = path.join(os.homedir(), '.frm');
const LOG_PATH = path.join(LOG_DIR, 'errors.jsonl');
const LOG_MAX_BYTES = 512 * 1024;

function rotateIfNeeded(): void { /* ... Section 5 ... */ }

export interface AppendErrorLogOpts {
  command: string | undefined;
  class: ErrorClass;
  message: string;
  stack?: string;
  httpStatus?: number;
  endpoint?: string;
  durationMs: number | undefined;
  exitCode: number;
}

export function appendErrorLog(opts: AppendErrorLogOpts, cfg?: { url?: string; token?: string; sfApiToken?: string }): void {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    rotateIfNeeded();
    const entry: ErrorLogEntry = {
      ts: new Date().toISOString(),
      command: opts.command,
      class: opts.class,
      message: scrubMessage(opts.message, cfg),
      stack: opts.stack ? scrubMessage(opts.stack, cfg) : undefined,
      httpStatus: opts.httpStatus,
      endpoint: opts.endpoint,
      durationMs: opts.durationMs,
      exitCode: opts.exitCode,
    };
    appendFileSync(LOG_PATH, JSON.stringify(entry) + '\n', { encoding: 'utf8', flag: 'a' });
  } catch {
    // Log failure must never crash the CLI — swallow silently.
  }
}
```

All I/O is wrapped in try/catch. A failure to write the log should never surface to
the user.

---

## 9. Files to Create / Modify

| File | Action | Purpose |
|---|---|---|
| `src/errorLog.ts` | **Create** | `ErrorLogEntry` type, `classifyError`, `scrubMessage`, `appendErrorLog`, rotation logic |
| `src/commands/errors.ts` | **Create** | `readErrors()` function for the `frm errors` subcommand |
| `src/cli.ts` | **Modify** | Import `appendErrorLog`/`classifyError` from `errorLog`; add `_ctx` + `preAction` hook; update `die()` signature; update `.catch()` handler; register `errors` command; optionally add `program.exitOverride()` |

Total: **2 new files, 1 modified file.**

No new npm dependencies. All I/O uses Node's built-in `fs` and `os` modules.

---

## 10. Decision Rationale Summary

| Decision | Rationale |
|---|---|
| Synchronous I/O (`appendFileSync`, `renameSync`) | `process.exit()` terminates async I/O mid-flight; sync is the only safe option |
| JSONL format | Append-safe, tail-friendly, no parser complexity, forward-compatible |
| `~/.frm/errors.jsonl` | Home-stable across project directories; not tied to cwd like `.frm-cache/` |
| `die()` as single integration point | It's the true convergence point for all exits — `.catch()` always ends in `die()`, so instrumenting both double-logs without the `_logged` guard |
| No argv logging | Privacy by default — argv contains player names, chat content, server addresses |
| 512 KB + single rotation | Bounded to ~1 MB total; no cron, no daemon, no complexity |
| `--last 50` default for `frm errors` | Enough for pattern analysis without overwhelming output |
| `program.exitOverride()` as optional | Adds coverage for commander parse errors at the cost of slightly different error formatting; worth enabling but not blocking |
