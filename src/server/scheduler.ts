/**
 * 差分監視スケジューラー
 *
 * サーバー起動時に開始し、バックグラウンドで定期チェックを行う。
 * 各ケースの manifest.monitor.enabled / nextCheckAt を見て
 * 期限が来たケースだけ runDiffCheck() を呼ぶ。
 *
 * ポーリング間隔: 15分ごと（軽量）
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ManifestSchema } from '../types/index.js';
import { runDiffCheck, shouldStopMonitor } from '../monitor/index.js';

const POLL_INTERVAL_MS = 15 * 60 * 1000; // 15分ごとにチェック対象を探す

let _timer: ReturnType<typeof setInterval> | null = null;
let _getCasesBaseDir: (() => string) | null = null;

/**
 * スケジューラーを起動する（startServer から呼ぶ）
 */
export function startScheduler(getCasesBaseDir: () => string): void {
  if (_timer) return; // 二重起動防止
  _getCasesBaseDir = getCasesBaseDir;

  console.log('[scheduler] 差分監視スケジューラー起動（ポーリング間隔: 15分）');

  // 起動直後に1回チェック（次回は POLL_INTERVAL_MS 後）
  void runPendingChecks();
  _timer = setInterval(() => { void runPendingChecks(); }, POLL_INTERVAL_MS);
}

/**
 * スケジューラーを停止する
 */
export function stopScheduler(): void {
  if (_timer) {
    clearInterval(_timer);
    _timer = null;
    console.log('[scheduler] 差分監視スケジューラー停止');
  }
}

// ===== 内部処理 =====

async function runPendingChecks(): Promise<void> {
  const _casesBaseDir = _getCasesBaseDir?.() ?? '';
  if (!_casesBaseDir || !fs.existsSync(_casesBaseDir)) return;

  const now = new Date();
  const entries = fs.readdirSync(_casesBaseDir, { withFileTypes: true });
  const pending: string[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(_casesBaseDir, entry.name, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;

    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestSchema;
      const cfg = manifest.monitor;
      if (!cfg || !cfg.enabled) continue;
      if (!cfg.nextCheckAt) continue;

      // nextCheckAt が現在時刻を過ぎていたら実行
      if (new Date(cfg.nextCheckAt) <= now) {
        pending.push(entry.name);
      }
    } catch {
      // 壊れた manifest は無視
    }
  }

  if (pending.length === 0) return;

  console.log(`[scheduler] チェック対象: ${pending.length}件 — ${pending.join(', ')}`);

  for (const caseId of pending) {
    try {
      console.log(`[scheduler] チェック開始: ${caseId}`);
      const check = await runDiffCheck(caseId, _casesBaseDir as string);
      const emoji = resultEmoji(check.result);
      console.log(`[scheduler] チェック完了: ${caseId} → ${emoji} ${check.result}`);

      // 終了条件チェック（runDiffCheck 内で manifest を更新済みだが二重チェックとして）
      const manifestPath = path.join(_casesBaseDir, caseId, 'manifest.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestSchema;
      if (manifest.monitor && shouldStopMonitor(manifest.monitor, check.result)) {
        manifest.monitor.enabled = false;
        manifest.monitor.nextCheckAt = null;
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
        console.log(`[scheduler] 監視終了条件到達: ${caseId}`);
      }
    } catch (err) {
      console.error(`[scheduler] チェックエラー: ${caseId}`, err);
    }
  }
}

function resultEmoji(result: string): string {
  switch (result) {
    case 'unchanged':  return '✅';
    case 'changed':    return '⚠️';
    case 'deleted':    return '🗑️';
    case 'locked':     return '🔒';
    case 'suspended':  return '🚫';
    case 'error':      return '❌';
    default:           return '❓';
  }
}
