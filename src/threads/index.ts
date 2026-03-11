/**
 * スレッド管理モジュール
 *
 * スレッドは casesBaseDir/threads.json に保存する。
 * 各スレッドは { id, name, createdAt } を持つ。
 * 案件との紐付けは manifest.json の threadId フィールドで管理する。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ThreadRecord } from '../types/index.js';

function getFilePath(casesBaseDir: string): string {
  return path.join(casesBaseDir, 'threads.json');
}

export function loadThreads(casesBaseDir: string): ThreadRecord[] {
  try {
    const fp = getFilePath(casesBaseDir);
    if (fs.existsSync(fp)) {
      return JSON.parse(fs.readFileSync(fp, 'utf-8')) as ThreadRecord[];
    }
  } catch { /* 壊れたファイルは無視 */ }
  return [];
}

function saveThreads(casesBaseDir: string, threads: ThreadRecord[]): void {
  if (!fs.existsSync(casesBaseDir)) {
    fs.mkdirSync(casesBaseDir, { recursive: true });
  }
  fs.writeFileSync(getFilePath(casesBaseDir), JSON.stringify(threads, null, 2), 'utf-8');
}

export function createThread(casesBaseDir: string, name: string): ThreadRecord {
  const threads = loadThreads(casesBaseDir);
  const thread: ThreadRecord = {
    id: 'th_' + crypto.randomBytes(4).toString('hex'),
    name: name.trim(),
    createdAt: new Date().toISOString(),
  };
  threads.push(thread);
  saveThreads(casesBaseDir, threads);
  return thread;
}

export function updateThread(
  casesBaseDir: string,
  threadId: string,
  name: string,
): ThreadRecord | null {
  const threads = loadThreads(casesBaseDir);
  const thread = threads.find((t) => t.id === threadId);
  if (!thread) return null;
  thread.name = name.trim();
  saveThreads(casesBaseDir, threads);
  return thread;
}

export function removeThread(casesBaseDir: string, threadId: string): boolean {
  const threads = loadThreads(casesBaseDir);
  const idx = threads.findIndex((t) => t.id === threadId);
  if (idx === -1) return false;
  threads.splice(idx, 1);
  saveThreads(casesBaseDir, threads);
  return true;
}
