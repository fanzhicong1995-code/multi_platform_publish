import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { UPLOAD_MAX_BYTES } from './media.ts';

export function loadEnvFile(file = path.resolve('.env')): void {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function readOrCreateSecret(file: string): string {
  if (fs.existsSync(file)) {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 16) return existing;
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  return secret;
}

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  uploadsDir: string;
  sessionSecret: string;
  schedulerIntervalMs: number;
  serveStatic: boolean;
  uploadMaxBytes: number;
}

export function loadConfig(): AppConfig {
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const fromEnv = process.env.SESSION_SECRET?.trim();
  if (fromEnv && fromEnv.length < 16) {
    throw new Error('SESSION_SECRET 至少需要 16 个字符。');
  }
  const port = Number(process.env.PORT || 3780);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT 不合法。');
  }
  const interval = Number(process.env.SCHEDULER_INTERVAL_MS || 2000);
  return {
    port,
    host: '127.0.0.1',
    dataDir,
    uploadsDir,
    sessionSecret: fromEnv || readOrCreateSecret(path.join(dataDir, 'session-secret')),
    schedulerIntervalMs: Number.isFinite(interval) && interval >= 500 ? interval : 2000,
    serveStatic: process.env.SERVE_STATIC === '1',
    uploadMaxBytes: UPLOAD_MAX_BYTES,
  };
}
