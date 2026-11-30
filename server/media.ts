import fs from 'node:fs';
import path from 'node:path';

export const UPLOAD_MAX_BYTES = 128 * 1024 * 1024;
export const MAX_IMAGES = 9;
export const MAX_VIDEOS = 1;

const MIME_EXT = new Map<string, string>([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['video/mp4', '.mp4'],
  ['video/webm', '.webm'],
  ['video/quicktime', '.mov'],
]);

export function mediaKind(mime: string): 'image' | 'video' | null {
  if (mime.startsWith('image/')) return MIME_EXT.has(mime) ? 'image' : null;
  if (mime.startsWith('video/')) return MIME_EXT.has(mime) ? 'video' : null;
  return null;
}

export function extensionForMime(mime: string): string | null {
  return MIME_EXT.get(mime) ?? null;
}

export function decodeOriginalName(name: string): string {
  const trimmed = name.trim().slice(0, 180) || '未命名';
  const safe = (value: string) => value.replace(/[\\/]/g, '_');
  // 已经是 Unicode（例如浏览器直接给出中文文件名）时不要再按 latin1 转一次。
  if (/[^\u0000-\u00ff]/.test(trimmed)) return safe(trimmed);
  const decoded = Buffer.from(trimmed, 'latin1').toString('utf8');
  if (decoded.includes('\uFFFD')) return safe(trimmed);
  return safe(decoded);
}

export function safeStoredPath(uploadsDir: string, storedName: string): string | null {
  if (!/^[0-9a-f-]{36}\.[a-z0-9]{1,8}$/.test(storedName)) return null;
  const root = path.resolve(uploadsDir);
  const full = path.resolve(root, storedName);
  if (full !== path.join(root, storedName)) return null;
  return full;
}

export function removeFileIfExists(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // 文件可能已被手动删除。
  }
}
