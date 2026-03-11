/**
 * ブラウザ操作モジュール
 * Playwrightを使ったChrome操作
 */

import { chromium, Browser, BrowserContext, Page } from 'playwright';
import { Logger } from '../logging/index.js';
import { sleep } from '../utils/index.js';

export interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
}

export interface BrowserOptions {
  headless?: boolean;
  userDataDir?: string; // 既存ログイン状態を使う場合
  viewport?: { width: number; height: number };
  locale?: string;
  timezoneId?: string;
}

/**
 * Chromiumブラウザセッションを開始する
 */
export async function launchBrowser(
  logger: Logger,
  options: BrowserOptions = {}
): Promise<BrowserSession> {
  const {
    headless = false,
    userDataDir,
    viewport = { width: 1440, height: 900 },
    locale = 'ja-JP',
    timezoneId = 'Asia/Tokyo',
  } = options;

  logger.info(`ブラウザ起動中... (headless: ${headless})`);

  const launchOptions: Parameters<typeof chromium.launchPersistentContext>[1] = {
    headless,
    viewport,
    locale,
    timezoneId,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  };

  let browser: Browser | undefined;
  let context: BrowserContext;

  if (userDataDir) {
    // 既存プロファイルを使う（ログイン状態を引き継ぐ）
    logger.info(`既存プロファイル使用: ${userDataDir}`);
    context = await chromium.launchPersistentContext(userDataDir, launchOptions);
    browser = context.browser() ?? undefined;
  } else {
    // 新規セッション
    browser = await chromium.launch({
      headless,
      args: launchOptions.args,
    });
    context = await browser.newContext({
      viewport,
      locale,
      timezoneId,
    });
  }

  const page = await context.newPage();

  // ブラウザバージョンをログに記録
  const browserVersion = browser?.version() ?? 'persistent context (version unknown)';
  logger.info(`ブラウザバージョン: ${browserVersion}`);

  return { browser: browser as Browser, context, page };
}

/**
 * URLを開いてページが安定するまで待機する
 */
export async function navigateAndWait(
  page: Page,
  url: string,
  logger: Logger
): Promise<boolean> {
  logger.info(`ナビゲート: ${url}`);

  try {
    await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    logger.info('DOMContentLoaded 完了');

    // ネットワークアイドルを待つ（タイムアウトしても続行）
    try {
      await page.waitForLoadState('networkidle', { timeout: 10_000 });
      logger.info('ネットワークアイドル 完了');
    } catch {
      logger.warn('ネットワークアイドル待機タイムアウト（続行）');
    }

    // 遅延読み込みのための追加待機
    await sleep(2_000);

    // X特有の待機: article要素またはエラー表示が出るまで待つ
    try {
      await page.waitForSelector('article, [data-testid="error-detail"]', {
        timeout: 15_000,
      });
      logger.info('コンテンツ要素検出完了');
    } catch {
      logger.warn('article/error要素が見つからなかった（続行）');
    }

    // 追加の安定化待機
    await sleep(1_500);

    return true;
  } catch (err) {
    logger.error('ページナビゲーション失敗', err);
    return false;
  }
}

/**
 * ページを下にスクロールしてコンテンツを読み込む
 */
export async function scrollToLoadContent(
  page: Page,
  logger: Logger,
  scrollCount = 3
): Promise<void> {
  logger.debug(`スクロール開始 (${scrollCount}回)`);
  for (let i = 0; i < scrollCount; i++) {
    await page.mouse.wheel(0, 800);
    await sleep(1_000);
  }
  // 先頭に戻る
  await page.keyboard.press('Home');
  await sleep(500);
  logger.debug('スクロール完了');
}

/**
 * ブラウザセッションを安全に閉じる
 */
export async function closeBrowser(
  session: BrowserSession,
  logger: Logger
): Promise<void> {
  logger.info('ブラウザを閉じています...');
  try {
    await session.context.close();
  } catch (err) {
    logger.warn(`コンテキストのクローズ中にエラー: ${err}`);
  }
  try {
    if (session.browser && session.browser.isConnected()) {
      await session.browser.close();
    }
  } catch (err) {
    logger.warn(`ブラウザのクローズ中にエラー: ${err}`);
  }
  logger.info('ブラウザを閉じました');
}

/**
 * ブラウザバージョンを取得する
 */
export function getBrowserVersion(session: BrowserSession): string | null {
  try {
    return session.browser?.version() ?? null;
  } catch {
    return null;
  }
}
