/**
 * archive.today 登録モジュール
 *
 * archive.ph / archive.today / archive.md / archive.is などのミラードメインに
 * 対象 URL のスナップショットを登録する。
 *
 * ===== archive.today について =====
 * - Web ページのテキストおよびグラフィカルコピーを保存する
 * - 元ページが消えても恒久的にアクセス可能な短縮URLを提供する
 * - 保存されたページはスクリプト・アクティブ要素なし（改ざん不能・マルウェアなし）
 * - Web 2.0 サイトにも対応
 * - 証拠保全・引用目的に最適
 *
 * ===== 仕組み =====
 * 1. POST https://archive.ph/submit/ で登録リクエストを送信
 * 2. レスポンスに応じて:
 *    - アーカイブURL が返ればそのまま完了
 *    - WIP (Work In Progress) URL が返ればポーリングして完了を待つ
 *
 * ===== 制限事項 =====
 * - Cloudflare 保護により自動登録がブロックされる場合がある
 * - archive.today は公式 API を提供しておらず、仕様変更の可能性がある
 * - レート制限がかかる場合がある
 */

import { Logger } from '../logging/index.js';

export interface ArchiveTodayResult {
  submittedUrl: string;
  archivedUrl: string | null;
  capturedAtIso: string | null;
  success: boolean;
  error?: string;
}

// ミラードメイン一覧（archive.today のエイリアス）
// archive.md が主流になりつつある（短縮URL形式: https://archive.md/YYYY.MM.DD/...）
const ARCHIVE_DOMAINS = ['archive.ph', 'archive.today', 'archive.md', 'archive.is', 'archive.fo', 'archive.li', 'archive.vn'];
const ARCHIVE_DOMAIN_PATTERN = ARCHIVE_DOMAINS.map(d => d.replace('.', '\\.')).join('|');

const SUBMIT_URL     = 'https://archive.ph/submit/';
const SUBMIT_TIMEOUT = 30_000;   // 送信タイムアウト: 30秒
const POLL_TIMEOUT   = 180_000;  // ポーリング上限: 3分
const POLL_INTERVAL  = 6_000;    // ポーリング間隔: 6秒

const FETCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ja,en-US;q=0.9',
  'Referer': 'https://archive.ph/',
};

/**
 * archive.today に URL を登録する
 *
 * @param url      保全対象URL
 * @param logger   ロガー
 */
export async function submitToArchiveToday(
  url: string,
  logger: Logger,
): Promise<ArchiveTodayResult> {
  logger.info(`archive.today 登録開始: ${url}`);

  // ===== 送信リクエスト =====
  let response: Response;
  try {
    const body = new URLSearchParams({ url, anyway: '1' });
    response = await fetch(SUBMIT_URL, {
      method: 'POST',
      headers: {
        ...FETCH_HEADERS,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
      redirect: 'manual',
      signal: AbortSignal.timeout(SUBMIT_TIMEOUT),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`archive.today リクエストエラー: ${msg}`);
    return { submittedUrl: url, archivedUrl: null, capturedAtIso: null, success: false, error: msg };
  }

  logger.debug(`archive.today レスポンス: HTTP ${response.status}`);

  // ===== Location ヘッダー確認 =====
  const location = response.headers.get('Location');
  if (location) {
    const resolved = location.startsWith('http') ? location : `https://archive.ph${location}`;
    if (isArchivedUrl(resolved)) {
      logger.info(`archive.today 登録完了 (Location): ${resolved}`);
      return { submittedUrl: url, archivedUrl: resolved, capturedAtIso: new Date().toISOString(), success: true };
    }
    if (isWipUrl(resolved)) {
      return pollWip(resolved, url, logger);
    }
  }

  // ===== レスポンスボディを取得 =====
  let text = '';
  try { text = await response.text(); } catch { /* ignore */ }

  // Cloudflare チャレンジ検出
  if (isCloudflareChallenge(text)) {
    const msg = 'Cloudflare 保護によりアクセスが拒否されました。ブラウザから https://archive.ph に直接アクセスして手動登録してください。';
    logger.warn(`archive.today: ${msg}`);
    return { submittedUrl: url, archivedUrl: null, capturedAtIso: null, success: false, error: msg };
  }

  // ===== Refresh ヘッダー確認 =====
  const refresh = response.headers.get('Refresh');
  if (refresh) {
    const m = refresh.match(/\d+\s*;\s*url=(.+)/i);
    if (m) {
      const refreshUrl = m[1].trim();
      if (isArchivedUrl(refreshUrl)) {
        logger.info(`archive.today 登録完了 (Refresh): ${refreshUrl}`);
        return { submittedUrl: url, archivedUrl: refreshUrl, capturedAtIso: new Date().toISOString(), success: true };
      }
      if (isWipUrl(refreshUrl)) {
        return pollWip(refreshUrl, url, logger);
      }
    }
  }

  // ===== ボディから WIP URL を抽出 =====
  const wipMatch = text.match(new RegExp(`https?:\\/\\/(${ARCHIVE_DOMAIN_PATTERN})\\/wip\\/[a-zA-Z0-9]+`));
  if (wipMatch) {
    return pollWip(wipMatch[0], url, logger);
  }

  // ===== meta refresh から WIP または完了 URL を抽出 =====
  const metaMatch = text.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'\s>]+)/i)
    ?? text.match(/content=["'][^"']*url=([^"'\s>]+)[^"']*["'][^>]*http-equiv=["']?refresh/i);
  if (metaMatch) {
    const metaUrl = metaMatch[1].trim();
    if (isArchivedUrl(metaUrl)) {
      logger.info(`archive.today 登録完了 (meta refresh): ${metaUrl}`);
      return { submittedUrl: url, archivedUrl: metaUrl, capturedAtIso: new Date().toISOString(), success: true };
    }
    if (isWipUrl(metaUrl)) {
      return pollWip(metaUrl, url, logger);
    }
  }

  // ===== ボディから完了アーカイブ URL を抽出 =====
  const archivedUrl = extractArchivedUrl(text);
  if (archivedUrl) {
    logger.info(`archive.today 登録完了 (body): ${archivedUrl}`);
    return { submittedUrl: url, archivedUrl, capturedAtIso: new Date().toISOString(), success: true };
  }

  // ===== 失敗 =====
  const msg = `HTTP ${response.status}: アーカイブURLが取得できませんでした。` +
    'archive.today はCloudflare保護やレート制限により自動登録が制限される場合があります。';
  logger.error(`archive.today 登録失敗: ${msg}`);
  return { submittedUrl: url, archivedUrl: null, capturedAtIso: null, success: false, error: msg };
}

// ===== 内部ヘルパー =====

/** WIP ページをポーリングして完了を待つ */
async function pollWip(wipUrl: string, submittedUrl: string, logger: Logger): Promise<ArchiveTodayResult> {
  logger.info(`archive.today: WIPページをポーリング中 ${wipUrl}`);
  const deadline = Date.now() + POLL_TIMEOUT;
  let attempt = 0;

  while (Date.now() < deadline) {
    attempt++;
    await new Promise((r) => setTimeout(r, POLL_INTERVAL));

    let html = '';
    try {
      const res = await fetch(wipUrl, {
        headers: FETCH_HEADERS,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });

      // リダイレクト先が完了 URL かもしれない
      const loc = res.headers.get('Location');
      if (loc && isArchivedUrl(loc)) {
        logger.info(`archive.today 完了 (poll redirect): ${loc}`);
        return { submittedUrl, archivedUrl: loc, capturedAtIso: new Date().toISOString(), success: true };
      }

      html = await res.text();
    } catch {
      logger.debug(`[archive.today poll #${attempt}] リクエスト失敗、リトライ`);
      continue;
    }

    // meta refresh から完了 URL を確認
    const metaMatch = html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'\s>]+)/i)
      ?? html.match(/content=["'][^"']*url=([^"'\s>]+)[^"']*["'][^>]*http-equiv=["']?refresh/i);
    if (metaMatch) {
      const finalUrl = metaMatch[1].trim();
      if (isArchivedUrl(finalUrl)) {
        logger.info(`archive.today 完了 (meta refresh): ${finalUrl}`);
        return { submittedUrl, archivedUrl: finalUrl, capturedAtIso: new Date().toISOString(), success: true };
      }
    }

    // ボディから完了 URL を抽出
    const archivedUrl = extractArchivedUrl(html);
    if (archivedUrl) {
      logger.info(`archive.today 完了 (body): ${archivedUrl}`);
      return { submittedUrl, archivedUrl, capturedAtIso: new Date().toISOString(), success: true };
    }

    logger.debug(`[archive.today poll #${attempt}] まだ処理中…`);
  }

  logger.warn('archive.today: ポーリングタイムアウト');
  return {
    submittedUrl,
    archivedUrl: null,
    capturedAtIso: null,
    success: false,
    error: `タイムアウト: 3分待ちましたが archive.today での処理が完了しませんでした。${wipUrl} を後で確認してください。`,
  };
}

/** archive.today の完了済みスナップショット URL か判定 */
function isArchivedUrl(url: string): boolean {
  const re = new RegExp(`(${ARCHIVE_DOMAIN_PATTERN})\\/[a-zA-Z0-9]{3,}`);
  return re.test(url) && !url.includes('/wip/') && !url.includes('/submit');
}

/** WIP ページ URL か判定 */
function isWipUrl(url: string): boolean {
  return url.includes('/wip/');
}

/** HTML から完了済みアーカイブ URL を抽出 */
function extractArchivedUrl(html: string): string | null {
  const re = new RegExp(`https?:\\/\\/(${ARCHIVE_DOMAIN_PATTERN})\\/[a-zA-Z0-9]{3,}(?![a-zA-Z0-9\\/])`, 'g');
  for (const m of html.matchAll(re)) {
    const u = m[0];
    if (!u.includes('/wip/') && !u.includes('/submit') && !u.endsWith('/')) {
      return u;
    }
  }
  return null;
}

/** Cloudflare チャレンジページか判定 */
function isCloudflareChallenge(html: string): boolean {
  return html.includes('cf-browser-verification')
    || html.includes('cf_chl_opt')
    || html.includes('__cf_chl_')
    || (html.includes('Just a moment') && html.includes('Cloudflare'));
}
