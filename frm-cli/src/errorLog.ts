import { appendFileSync, mkdirSync, statSync, renameSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { FrmError } from './client.js';
import { CommanderError } from 'commander';

export type ErrorClass = 'network' | 'frm-api' | 'config' | 'user-input' | 'runtime';

export interface ErrorLogEntry {
  /** ISO-8601 UTC timestamp. */
  ts: string;
  /** Commander command name (e.g. "factory", "coord"). Undefined if parse failed. */
  command: string | undefined;
  class: ErrorClass;
  /** Scrubbed error message (host/token redacted). */
  message: string;
  /** Scrubbed stack trace. Omitted for user-input and config errors. */
  stack?: string;
  /** HTTP status code, if the error came from an HTTP response. */
  httpStatus?: number;
  /** FRM endpoint path, if available (e.g. "/getFactory"). */
  endpoint?: string;
  /** Wall-clock duration of the command in ms, from preAction hook to die/catch. */
  durationMs: number | undefined;
  exitCode: number;
}

export function classifyError(err: unknown): ErrorClass {
  if (err instanceof FrmError) {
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

export function scrubMessage(msg: string, cfg?: { url?: string; token?: string; sfApiToken?: string }): string {
  let s = msg;
  if (cfg?.url) {
    try {
      const host = new URL(cfg.url).host;
      s = s.replaceAll(host, '<frm-host>');
    } catch {}
  }
  if (cfg?.token) s = s.replaceAll(cfg.token, '<token-redacted>');
  if (cfg?.sfApiToken) s = s.replaceAll(cfg.sfApiToken, '<sf-token-redacted>');
  return s;
}

const LOG_DIR = path.join(os.homedir(), '.frm');
const LOG_PATH = path.join(LOG_DIR, 'errors.jsonl');
const LOG_MAX_BYTES = 512 * 1024;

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

export function appendErrorLog(
  opts: AppendErrorLogOpts,
  cfg?: { url?: string; token?: string; sfApiToken?: string }
): void {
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
