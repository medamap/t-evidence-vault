/**
 * Wayback Machine (Internet Archive) 登録モジュール
 *
 * Save Page Now API v2 を使って対象URLをウェイバックマシンに登録する。
 *
 * API: POST https://web.archive.org/save/
 *   Authorization: LOW <access_key>:<secret_key>
 *
 * ===== 証拠保全上の重要な注意点 =====
 * Wayback Machine は同一URL・同一内容のキャプチャを内部で重複排除する場合がある。
 * その場合、返ってくるタイムスタンプが「今回の取得時刻」ではなく
 * 「過去のスナップショットの時刻」になる。
 *
 * この実装では:
 * 1. ジョブステータスをポーリングして実際のタイムスタンプを取得
 * 2. 自ツールのキャプチャ時刻との乖離を計算・記録
 * 3. 乖離が大きい場合は警告を発する（証拠として注意が必要）
 */

import { Logger } from '../logging/index.js';

export interface WaybackResult {
  submittedUrl: string;
  archivedUrl: string | null;    // https://web.archive.org/web/YYYYMMDDHHMMSS/...
  timestamp: string | null;      // YYYYMMDDHHmmss 形式（Wayback 側のキャプチャ時刻）
  capturedAtIso: string | null;  // ISO8601 形式に変換したキャプチャ時刻
  isNewCapture: boolean | null;  // 今回のために新規取得されたか（既存流用でないか）
  ageSeconds: number | null;     // 本ツールのキャプチャ時刻との差（秒）
  freshness: 'fresh' | 'recent' | 'stale' | null;  // 鮮度判定
  success: boolean;
  error?: string;
}

export interface WaybackOptions {
  /** Internet Archive S3 アクセスキー（https://archive.org/account/s3.php で取得） */
  accessKey?: string;
  /** Internet Archive S3 シークレットキー */
  secretKey?: string;
}

const SAVE_API = 'https://web.archive.org/save/';
const STATUS_API = 'https://web.archive.org/save/status/';
const SUBMIT_TIMEOUT_MS = 30_000;    // 送信タイムアウト: 30秒
const POLL_TIMEOUT_MS   = 120_000;   // ポーリング上限: 2分
const POLL_INTERVAL_MS  = 5_000;     // ポーリング間隔: 5秒

// 鮮度の閾値（証拠保全の観点）
const FRESH_THRESHOLD_SEC  =  5 * 60;  // 5分以内 → fresh（今回新規取得）
const RECENT_THRESHOLD_SEC = 60 * 60;  // 60分以内 → recent（最近のスナップショット）
// それ以上 → stale（かなり前のスナップショット、証拠として要注意）

/**
 * YYYYMMDDHHmmss → Date に変換する
 */
function parseWaybackTimestamp(ts: string): Date | null {
  const m = ts.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (!m) return null;
  return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
}

/**
 * タイムスタンプの鮮度を評価する
 * @param waybackDate  Wayback 側のキャプチャ日時
 * @param referenceMs  比較基準となる時刻（ms）。通常は本ツールのキャプチャ開始時刻
 */
function assessFreshness(
  waybackDate: Date,
  referenceMs: number,
): { ageSeconds: number; freshness: 'fresh' | 'recent' | 'stale'; isNewCapture: boolean } {
  const ageSeconds = Math.round((referenceMs - waybackDate.getTime()) / 1000);
  const freshness = ageSeconds <= FRESH_THRESHOLD_SEC
    ? 'fresh'
    : ageSeconds <= RECENT_THRESHOLD_SEC
      ? 'recent'
      : 'stale';
  return {
    ageSeconds,
    freshness,
    isNewCapture: ageSeconds <= FRESH_THRESHOLD_SEC,
  };
}

/**
 * job_id のステータスをポーリングして完了を待つ
 * 成功時: { status: 'success', timestamp, ... }
 * タイムアウト時: null
 */
async function pollJobStatus(
  jobId: string,
  authHeader: string,
  logger: Logger,
): Promise<{ timestamp: string } | null> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let attempt = 0;

  while (Date.now() < deadline) {
    attempt++;
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));

    let statusJson: Record<string, unknown> = {};
    try {
      const res = await fetch(`${STATUS_API}${jobId}`, {
        headers: { 'Authorization': authHeader, 'Accept': 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      statusJson = await res.json() as Record<string, unknown>;
    } catch {
      logger.debug(`[Wayback poll #${attempt}] リクエスト失敗、リトライ`);
      continue;
    }

    const status = statusJson['status'];
    logger.debug(`[Wayback poll #${attempt}] status=${String(status)}`);

    if (status === 'success') {
      const ts = statusJson['timestamp'];
      if (typeof ts === 'string') {
        logger.info(`Wayback ジョブ完了 (job_id: ${jobId}, timestamp: ${ts})`);
        return { timestamp: ts };
      }
    }

    if (status === 'error') {
      const msg = typeof statusJson['exception'] === 'string'
        ? statusJson['exception']
        : 'ジョブがエラー終了';
      logger.error(`Wayback ジョブエラー: ${msg}`);
      return null;
    }
    // status === 'pending' | 'running' → 続けてポーリング
  }

  logger.warn(`Wayback ポーリングタイムアウト (job_id: ${jobId})`);
  return null;
}

/**
 * Wayback Machine に URL を登録する
 *
 * @param url          保全対象URL
 * @param logger       ロガー
 * @param options      認証情報
 * @param referenceMs  鮮度比較の基準時刻（ms）。省略時は呼び出し時点
 */
export async function submitToWayback(
  url: string,
  logger: Logger,
  options: WaybackOptions = {},
  referenceMs: number = Date.now(),
): Promise<WaybackResult> {
  const { accessKey, secretKey } = options;

  if (!accessKey || !secretKey) {
    const msg = 'Internet Archive のAPIキーが必要です。\n' +
      '  https://archive.org/account/s3.php でアクセスキーを取得し、\n' +
      '  wayback-setup コマンドで Keychain に登録してください。';
    logger.error(`Wayback Machine: ${msg}`);
    return { submittedUrl: url, archivedUrl: null, timestamp: null, capturedAtIso: null,
             isNewCapture: null, ageSeconds: null, freshness: null, success: false, error: msg };
  }

  logger.info(`Wayback Machine 登録開始: ${url}`);
  const authHeader = `LOW ${accessKey}:${secretKey}`;

  // ===== Save Page Now リクエスト =====
  let response: Response;
  try {
    const body = new URLSearchParams({
      url,
      capture_outlinks: '0',
      capture_screenshot: '0',
    });
    response = await fetch(SAVE_API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json',
        'Authorization': authHeader,
      },
      body: body.toString(),
      signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
      redirect: 'manual',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`Wayback Machine リクエストエラー: ${msg}`);
    return { submittedUrl: url, archivedUrl: null, timestamp: null, capturedAtIso: null,
             isNewCapture: null, ageSeconds: null, freshness: null, success: false, error: msg };
  }

  logger.debug(`Wayback Machine レスポンス: HTTP ${response.status}`);

  // ===== レスポンス解析 =====

  // ---- パターン1: 302/301 リダイレクト ----
  if (response.status === 302 || response.status === 301) {
    const location = response.headers.get('Location');
    if (location) {
      return resolveFromLocation(location, url, referenceMs, logger, 'redirect');
    }
  }

  // ---- パターン2: 200 OK + Content-Location ----
  const contentLocation = response.headers.get('Content-Location');
  if (contentLocation) {
    return resolveFromLocation(contentLocation, url, referenceMs, logger, 'Content-Location');
  }

  // ---- パターン3: JSON ボディ ----
  let json: Record<string, unknown> = {};
  let responseText = '';
  try {
    responseText = await response.text();
    json = JSON.parse(responseText) as Record<string, unknown>;
  } catch {
    /* JSON でない場合は無視 */
  }
  logger.debug(`Wayback レスポンスボディ: ${responseText.slice(0, 300)}`);

  // 非同期ジョブとして受理 → ポーリングで実タイムスタンプを取得
  if (typeof json['job_id'] === 'string') {
    const jobId = json['job_id'] as string;
    logger.info(`Wayback Machine: 非同期ジョブ受理 (job_id: ${jobId})、完了待機中...`);

    const jobResult = await pollJobStatus(jobId, authHeader, logger);
    if (jobResult) {
      const archivedUrl = `https://web.archive.org/web/${jobResult.timestamp}/${url}`;
      return resolveFromTimestamp(jobResult.timestamp, archivedUrl, url, referenceMs, logger);
    }
    // ポーリングタイムアウト → ワイルドカードURLで記録（鮮度不明）
    const guessedUrl = `https://web.archive.org/web/*/${url}`;
    logger.warn('Wayback Machine: タイムスタンプ不明（ポーリングタイムアウト）、ワイルドカードURLを記録');
    return {
      submittedUrl: url,
      archivedUrl: guessedUrl,
      timestamp: null,
      capturedAtIso: null,
      isNewCapture: null,
      ageSeconds: null,
      freshness: null,
      success: true,
      error: 'ジョブタイムアウトのためタイムスタンプ不確定。' +
             `${guessedUrl} で最新スナップショットを確認してください。`,
    };
  }

  // ---- パターン4: HTML レスポンスから既存アーカイブURLを抽出 ----
  if (responseText.includes('web.archive.org/web/')) {
    const m = responseText.match(/https?:\/\/web\.archive\.org\/web\/(\d{14})\/https?:\/\/[^\s"'<>]+/);
    if (m) {
      logger.info(`Wayback Machine: HTML から既存アーカイブを検出: ${m[0]}`);
      return resolveFromTimestamp(m[1], m[0], url, referenceMs, logger);
    }
  }

  // ---- エラー処理 ----
  const statusExt = typeof json['status_ext'] === 'string' ? json['status_ext'] as string : '';

  // X.com はポリシーにより Wayback Machine への登録が拒否されている（error:blocked-url）
  const isBlockedUrl = statusExt === 'error:blocked-url'
    || statusExt.includes('blocked');

  const isBlockedByRobots = !isBlockedUrl && (
    responseText.includes('robots.txt') ||
    responseText.includes('excluded') ||
    statusExt.includes('robot')
  );

  const errorMsg = isBlockedUrl
    ? 'このサイトはWayback Machineへの登録が拒否されています（ポリシーによりアーカイブ不可）'
    : isBlockedByRobots
    ? 'robots.txt の設定によりWayback Machineが収集を制限しています'
    : typeof json['message'] === 'string' ? json['message']
    : statusExt || `HTTP ${response.status} (アーカイブURLが取得できませんでした)`;

  logger.error(`Wayback Machine 登録失敗: ${errorMsg}`);
  return { submittedUrl: url, archivedUrl: null, timestamp: null, capturedAtIso: null,
           isNewCapture: null, ageSeconds: null, freshness: null, success: false, error: errorMsg };
}

// ===== 内部ヘルパー =====

function resolveFromLocation(
  location: string,
  submittedUrl: string,
  referenceMs: number,
  logger: Logger,
  source: string,
): WaybackResult {
  const archivedUrl = location.startsWith('http')
    ? location
    : `https://web.archive.org${location}`;
  const tsMatch = location.match(/\/web\/(\d{14})\//);
  const timestamp = tsMatch ? tsMatch[1] : null;
  logger.info(`Wayback Machine 登録完了 (${source}): ${archivedUrl}`);
  return resolveFromTimestamp(timestamp, archivedUrl, submittedUrl, referenceMs, logger);
}

function resolveFromTimestamp(
  timestamp: string | null,
  archivedUrl: string,
  submittedUrl: string,
  referenceMs: number,
  logger: Logger,
): WaybackResult {
  if (!timestamp) {
    return {
      submittedUrl, archivedUrl, timestamp: null, capturedAtIso: null,
      isNewCapture: null, ageSeconds: null, freshness: null, success: true,
    };
  }

  const waybackDate = parseWaybackTimestamp(timestamp);
  if (!waybackDate) {
    return {
      submittedUrl, archivedUrl, timestamp, capturedAtIso: null,
      isNewCapture: null, ageSeconds: null, freshness: null, success: true,
    };
  }

  const capturedAtIso = waybackDate.toISOString();
  const { ageSeconds, freshness, isNewCapture } = assessFreshness(waybackDate, referenceMs);

  // 鮮度に応じてログ出力
  if (freshness === 'fresh') {
    logger.info(`Wayback スナップショット: ✅ 新規取得 (${timestamp}, 約${ageSeconds}秒前)`);
  } else if (freshness === 'recent') {
    const mins = Math.round(ageSeconds / 60);
    logger.warn(`Wayback スナップショット: ⚠️  既存流用 (${timestamp}, 約${mins}分前のキャプチャ)`);
  } else {
    const hours = Math.round(ageSeconds / 3600);
    logger.warn(`Wayback スナップショット: ❌ かなり古い (${timestamp}, 約${hours}時間前)` +
                ' — 証拠として使用する場合は注意が必要です');
  }

  return { submittedUrl, archivedUrl, timestamp, capturedAtIso, isNewCapture, ageSeconds, freshness, success: true };
}
