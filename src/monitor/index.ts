/**
 * 差分監視モジュール
 *
 * 同一URLの再チェックを行い、投稿削除・鍵化・凍結・内容変化を検知する。
 * 手動チェック（ダッシュボードの「今すぐチェック」）と
 * 自動スケジューラー（scheduler.ts）の両方から呼ばれる。
 *
 * 成果物: cases/<caseId>/monitor_log.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import type {
  ManifestSchema,
  MonitorCheck,
  MonitorLog,
  MonitorConfig,
  DiffChange,
} from '../types/index.js';
import { Logger } from '../logging/index.js';

// ページの状態シグナル
const DELETED_SELECTORS = [
  'text=このポストは存在しません',
  'text=This Post was deleted',
  'text=Something went wrong',
  '[data-testid="error-detail"]',
];

const LOCKED_SELECTORS = [
  'text=ツイートは非公開です',
  'text=Tweets are protected',
  "text=これらのツイートは非公開です",
];

const SUSPENDED_SELECTORS = [
  'text=アカウントが凍結されています',
  'text=Account suspended',
  'text=このアカウントは現在利用できません',
];

const CHECK_TIMEOUT = 20_000; // 20秒

// ===== 公開API =====

/**
 * 指定ケースの差分チェックを実行する
 *
 * - 軽量再キャプチャ（フルではない）
 * - manifest の内容と比較
 * - monitor_log.json に結果を追記
 * - 変化があれば変化内容を返す（新規フルキャプチャは呼び出し元が判断）
 */
export async function runDiffCheck(
  caseId: string,
  casesBaseDir: string,
): Promise<MonitorCheck> {
  const caseDir = path.join(casesBaseDir, caseId);
  const manifestPath = path.join(caseDir, 'manifest.json');
  const logPath = path.join(caseDir, 'run.log');
  const logger = new Logger(logPath);

  const checkedAt = new Date().toISOString();

  if (!fs.existsSync(manifestPath)) {
    const check = makeCheck(checkedAt, 'error', [], null, 'manifest.json が見つかりません');
    await appendMonitorCheck(caseDir, caseId, '', check);
    return check;
  }

  let manifest: ManifestSchema;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestSchema;
  } catch (err) {
    const check = makeCheck(checkedAt, 'error', [], null, `manifest.json の読み込み失敗: ${String(err)}`);
    await appendMonitorCheck(caseDir, caseId, '', check);
    return check;
  }

  logger.info(`[monitor] 差分チェック開始: ${manifest.sourceUrl}`);

  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();

    // ページ遷移（軽量: domcontentloaded まで待つ）
    await page.goto(manifest.sourceUrl, {
      waitUntil: 'domcontentloaded',
      timeout: CHECK_TIMEOUT,
    });

    // JS レンダリング待ち（短め）
    await page.waitForTimeout(3_000);

    // 状態チェック
    const stateResult = await detectPageState(page);
    if (stateResult !== 'alive') {
      const result = stateResult as MonitorCheck['result'];
      const check = makeCheck(checkedAt, result, [], null, null);
      await appendMonitorCheck(caseDir, caseId, manifest.sourceUrl, check);
      updateMonitorLastChecked(manifest, manifestPath, checkedAt, result);
      logger.info(`[monitor] 状態変化検知: ${result}`);
      return check;
    }

    // 主要フィールド抽出（軽量版）
    const current = await extractKeyFields(page);
    const changes = compareFields(manifest, current);

    const result: MonitorCheck['result'] = changes.length > 0 ? 'changed' : 'unchanged';
    const check = makeCheck(checkedAt, result, changes, null, null);
    await appendMonitorCheck(caseDir, caseId, manifest.sourceUrl, check);
    updateMonitorLastChecked(manifest, manifestPath, checkedAt, result);

    if (changes.length > 0) {
      logger.info(`[monitor] 変化検知 (${changes.length}件): ${changes.map(c => c.field).join(', ')}`);
    } else {
      logger.info('[monitor] 変化なし');
    }

    return check;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('[monitor] チェック中にエラー', err);
    const check = makeCheck(checkedAt, 'error', [], null, msg);
    await appendMonitorCheck(caseDir, caseId, manifest?.sourceUrl ?? '', check);
    return check;
  } finally {
    await browser?.close();
  }
}

/**
 * monitor_log.json を読み込む（なければ空の MonitorLog を返す）
 */
export function loadMonitorLog(caseDir: string, caseId: string, sourceUrl: string): MonitorLog {
  const logPath = path.join(caseDir, 'monitor_log.json');
  try {
    if (fs.existsSync(logPath)) {
      return JSON.parse(fs.readFileSync(logPath, 'utf-8')) as MonitorLog;
    }
  } catch {
    // 壊れていたら再作成
  }
  const now = new Date().toISOString();
  return { sourceUrl, caseId, checks: [], createdAt: now, updatedAt: now };
}

/**
 * monitor_log.json に1件のチェック結果を追記する
 */
export async function appendMonitorCheck(
  caseDir: string,
  caseId: string,
  sourceUrl: string,
  check: MonitorCheck,
): Promise<void> {
  const log = loadMonitorLog(caseDir, caseId, sourceUrl);
  log.checks.push(check);
  log.updatedAt = new Date().toISOString();
  fs.writeFileSync(
    path.join(caseDir, 'monitor_log.json'),
    JSON.stringify(log, null, 2),
    'utf-8',
  );
}

/**
 * MonitorConfig のデフォルト値（初回有効化時に使う）
 */
export function defaultMonitorConfig(): MonitorConfig {
  const now = new Date().toISOString();
  return {
    enabled: true,
    interval: '6h',
    endCondition: 'afterDays',
    endAfterDays: 7,
    startedAt: now,
    lastChecked: null,
    nextCheckAt: calcNextCheckAt(now, '6h'),
  };
}

/**
 * 次回チェック予定日時を計算する
 */
export function calcNextCheckAt(from: string, interval: MonitorConfig['interval']): string {
  const ms: Record<MonitorConfig['interval'], number> = {
    '6h':  6  * 60 * 60 * 1000,
    '12h': 12 * 60 * 60 * 1000,
    '24h': 24 * 60 * 60 * 1000,
    '7d':  7  * 24 * 60 * 60 * 1000,
  };
  return new Date(new Date(from).getTime() + ms[interval]).toISOString();
}

/**
 * 監視が終了条件を満たしているか判定する
 */
export function shouldStopMonitor(config: MonitorConfig, latestResult?: MonitorCheck['result']): boolean {
  if (!config.enabled) return false;

  if (config.endCondition === 'afterDetection' && latestResult && latestResult !== 'unchanged') {
    return true;
  }

  if (config.endCondition === 'afterDays' && config.endAfterDays && config.startedAt) {
    const started = new Date(config.startedAt).getTime();
    const elapsed = Date.now() - started;
    const limitMs = config.endAfterDays * 24 * 60 * 60 * 1000;
    if (elapsed >= limitMs) return true;
  }

  return false;
}

// ===== 内部ヘルパー =====

async function detectPageState(page: import('playwright').Page): Promise<'alive' | 'deleted' | 'locked' | 'suspended'> {
  const url = page.url();

  // アカウント凍結
  for (const sel of SUSPENDED_SELECTORS) {
    try {
      const el = page.locator(sel).first();
      if (await el.count() > 0) return 'suspended';
    } catch { /* ignore */ }
  }

  // 鍵アカウント
  for (const sel of LOCKED_SELECTORS) {
    try {
      const el = page.locator(sel).first();
      if (await el.count() > 0) return 'locked';
    } catch { /* ignore */ }
  }

  // 投稿削除
  for (const sel of DELETED_SELECTORS) {
    try {
      const el = page.locator(sel).first();
      if (await el.count() > 0) return 'deleted';
    } catch { /* ignore */ }
  }

  // URL が 404 ページへリダイレクトされた場合
  if (url.includes('/404') || url.includes('notfound')) return 'deleted';

  return 'alive';
}

interface KeyFields {
  displayName: string | null;
  handle: string | null;
  postText: string | null;
  postId: string | null;
}

async function extractKeyFields(page: import('playwright').Page): Promise<KeyFields> {
  return page.evaluate(function () {
    var articles = Array.from(document.querySelectorAll('article'));
    if (articles.length === 0) {
      return { displayName: null, handle: null, postText: null, postId: null };
    }
    var article = articles[0];

    var textEl = article.querySelector('[data-testid="tweetText"]');
    var postText: string | null = textEl ? (textEl.textContent || '').trim() : null;

    var userNameEl = article.querySelector('[data-testid="User-Name"]');
    var displayName: string | null = null;
    var handle: string | null = null;
    if (userNameEl) {
      var spans = Array.from(userNameEl.querySelectorAll('span'));
      for (var i = 0; i < spans.length; i++) {
        var t = (spans[i].textContent || '').trim();
        if (!t) continue;
        if (t.startsWith('@') && !handle) handle = t;
        else if (!displayName && !t.startsWith('@')) displayName = t;
      }
    }

    var postId: string | null = null;
    var pLinks = Array.from(article.querySelectorAll('a[href*="/status/"]'));
    if (pLinks.length > 0) {
      var pm = (pLinks[0] as HTMLAnchorElement).href.match(/\/status\/(\d+)/);
      if (pm) postId = pm[1];
    }

    return { displayName, handle, postText, postId };
  });
}

function compareFields(manifest: ManifestSchema, current: KeyFields): DiffChange[] {
  const changes: DiffChange[] = [];

  if (current.displayName !== null && current.displayName !== manifest.targetAccountDisplayName) {
    changes.push({
      field: 'displayName',
      previous: manifest.targetAccountDisplayName,
      current: current.displayName,
      type: 'modified',
    });
  }

  if (current.handle !== null && current.handle !== manifest.targetAccountHandle) {
    changes.push({
      field: 'handle',
      previous: manifest.targetAccountHandle,
      current: current.handle,
      type: 'modified',
    });
  }

  if (current.postText !== null && current.postText !== manifest.mainPostText) {
    changes.push({
      field: 'postText',
      previous: manifest.mainPostText,
      current: current.postText,
      type: 'modified',
    });
  }

  return changes;
}

function makeCheck(
  checkedAt: string,
  result: MonitorCheck['result'],
  changes: DiffChange[],
  newCaseId: string | null,
  errorMessage: string | null,
): MonitorCheck {
  return { checkedAt, result, changes, newCaseId, errorMessage };
}

function updateMonitorLastChecked(
  manifest: ManifestSchema,
  manifestPath: string,
  checkedAt: string,
  lastResult: MonitorCheck['result'],
): void {
  if (!manifest.monitor) return;

  const config = manifest.monitor;
  config.lastChecked = checkedAt;
  config.nextCheckAt = calcNextCheckAt(checkedAt, config.interval);

  // 終了条件チェック
  if (shouldStopMonitor(config, lastResult)) {
    config.enabled = false;
    config.nextCheckAt = null;
  }

  try {
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
  } catch { /* ignore */ }
}
