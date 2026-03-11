/**
 * 共通ユーティリティ
 */

import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';

/**
 * ケースIDを自動生成する（YYYYMMDD_XXX形式）
 */
export function generateCaseId(): string {
  const now = new Date();
  const date = now.toISOString().slice(0, 10).replace(/-/g, '');
  const random = randomBytes(2).toString('hex').toUpperCase();
  return `${date}_${random}`;
}

/**
 * 現在時刻をローカル時刻文字列で返す
 */
export function localTimeString(): string {
  return new Date().toLocaleString('ja-JP', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  });
}

/**
 * 現在時刻をUTC ISO8601で返す
 */
export function utcNow(): string {
  return new Date().toISOString();
}

/**
 * XのURLからpostIDを抽出する
 * 例: https://x.com/username/status/1234567890
 */
export function extractPostId(url: string): string | null {
  const match = url.match(/\/status\/(\d+)/);
  return match ? match[1] : null;
}

/**
 * XのURLからハンドルを抽出する
 * 例: https://x.com/username/status/1234567890 → username
 */
export function extractHandle(url: string): string | null {
  // プロフィールURL: https://x.com/username
  // 投稿URL: https://x.com/username/status/...
  const match = url.match(/(?:x\.com|twitter\.com)\/([^/?#]+)/);
  if (!match) return null;
  const handle = match[1];
  // 特殊パスを除外
  if (['home', 'explore', 'notifications', 'messages', 'i', 'search'].includes(handle)) {
    return null;
  }
  return handle;
}

/**
 * XのURLかどうかを確認する
 */
export function isXUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'x.com' || parsed.hostname === 'twitter.com';
  } catch {
    return false;
  }
}

/**
 * twitter.com URLをx.comに正規化する
 */
export function normalizeXUrl(url: string): string {
  return url.replace('twitter.com', 'x.com');
}

/**
 * ハンドルからプロフィールURLを生成する
 */
export function profileUrl(handle: string): string {
  const cleanHandle = handle.startsWith('@') ? handle.slice(1) : handle;
  return `https://x.com/${cleanHandle}`;
}

/**
 * ファイルサイズを取得する（エラー時はnull）
 */
export function getFileSize(filePath: string): number | null {
  try {
    return statSync(filePath).size;
  } catch {
    return null;
  }
}

/**
 * 文字列を安全なファイル名に変換する
 */
export function sanitizeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100);
}

/**
 * 待機する（msミリ秒）
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Nullableな数値を文字列に変換する（null → "不明"）
 */
export function formatCount(n: number | null): string {
  if (n === null) return '不明';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toString();
}

/**
 * テキストを省略する
 */
export function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen) + '…';
}
