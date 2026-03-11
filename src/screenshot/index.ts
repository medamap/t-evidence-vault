/**
 * スクリーンショットモジュール
 * 各種スクリーンショットの取得と保存
 */

import { Page } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { Logger } from '../logging/index.js';
import { sleep } from '../utils/index.js';

export interface ScreenshotResult {
  success: boolean;
  filePath: string | null;
  error?: string;
}

/**
 * スクリーンショット保存ディレクトリを確保する
 */
export function ensureScreenshotDir(screenshotDir: string): void {
  fs.mkdirSync(screenshotDir, { recursive: true });
}

/**
 * 001_fullpage.png - ページ全体のスクリーンショット
 */
export async function captureFullPage(
  page: Page,
  screenshotDir: string,
  logger: Logger
): Promise<ScreenshotResult> {
  const filePath = path.join(screenshotDir, '001_fullpage.png');
  logger.info('全画面スクリーンショット取得開始');

  try {
    await page.screenshot({
      path: filePath,
      fullPage: true,
      type: 'png',
    });
    logger.info(`全画面スクリーンショット保存: ${filePath}`);
    return { success: true, filePath };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error('全画面スクリーンショット失敗', err);
    return { success: false, filePath: null, error };
  }
}

/**
 * 002_target_post.png - 対象投稿中心のスクリーンショット
 */
export async function captureTargetPost(
  page: Page,
  screenshotDir: string,
  logger: Logger
): Promise<ScreenshotResult> {
  const filePath = path.join(screenshotDir, '002_target_post.png');
  logger.info('対象投稿スクリーンショット取得開始');

  try {
    // articleまたはメイン投稿要素を探す
    const selectors = [
      'article[data-testid="tweet"]:first-of-type',
      'article:first-of-type',
      '[data-testid="primaryColumn"]',
    ];

    let captured = false;
    for (const selector of selectors) {
      try {
        const el = page.locator(selector).first();
        const count = await el.count();
        if (count > 0) {
          await el.screenshot({ path: filePath, type: 'png' });
          logger.info(`対象投稿スクリーンショット保存 (${selector}): ${filePath}`);
          captured = true;
          break;
        }
      } catch {
        // 次のセレクタを試す
      }
    }

    if (!captured) {
      // フォールバック: ビューポートのみ
      await page.screenshot({ path: filePath, fullPage: false, type: 'png' });
      logger.warn('対象投稿が特定できず、ビューポートで代替');
      return { success: true, filePath };
    }

    return { success: true, filePath };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error('対象投稿スクリーンショット失敗', err);
    return { success: false, filePath: null, error };
  }
}

/**
 * 003_thread_context.png - スレッド文脈のスクリーンショット
 * ページ全体をスクロールしながら分割保存（長いスレッドに対応）
 */
export async function captureThreadContext(
  page: Page,
  screenshotDir: string,
  logger: Logger
): Promise<ScreenshotResult> {
  const filePath = path.join(screenshotDir, '003_thread_context.png');
  logger.info('スレッド文脈スクリーンショット取得開始');

  try {
    // ページ先頭に戻る
    await page.keyboard.press('Home');
    await sleep(500);

    // フルページスクリーンショット（= thread_context として使用）
    await page.screenshot({
      path: filePath,
      fullPage: true,
      type: 'png',
    });
    logger.info(`スレッド文脈スクリーンショット保存: ${filePath}`);
    return { success: true, filePath };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error('スレッド文脈スクリーンショット失敗', err);
    return { success: false, filePath: null, error };
  }
}

/**
 * 004_profile.png - プロフィールページのスクリーンショット
 */
export async function captureProfile(
  page: Page,
  profileUrl: string,
  screenshotDir: string,
  logger: Logger
): Promise<ScreenshotResult> {
  const filePath = path.join(screenshotDir, '004_profile.png');
  logger.info(`プロフィールスクリーンショット取得開始: ${profileUrl}`);

  try {
    // プロフィールページへ移動
    await page.goto(profileUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });

    // プロフィールコンテンツの読み込み待機
    await sleep(2_000);
    try {
      await page.waitForSelector('[data-testid="UserName"], [data-testid="UserDescription"]', {
        timeout: 10_000,
      });
    } catch {
      logger.warn('プロフィール要素の待機タイムアウト（続行）');
    }
    await sleep(1_000);

    // ページ先頭へスクロール（バナー・アバター・名前・bio 全体を映す）
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(500);

    // ビューポートスクリーンショット（プロフィール全体が自然に映る）
    await page.screenshot({ path: filePath, fullPage: false, type: 'png' });
    logger.info(`プロフィールスクリーンショット保存: ${filePath}`);

    return { success: true, filePath };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error('プロフィールスクリーンショット失敗', err);
    return { success: false, filePath: null, error };
  }
}

/**
 * 005_reply_chain.png - 返信チェーンのスクリーンショット
 */
export async function captureReplyChain(
  page: Page,
  screenshotDir: string,
  logger: Logger
): Promise<ScreenshotResult> {
  const filePath = path.join(screenshotDir, '005_reply_chain.png');
  logger.info('返信チェーンスクリーンショット取得開始');

  try {
    // conversationスレッド全体を取得
    const threadEl = page.locator('[data-testid="cellInnerDiv"]').first();
    const count = await threadEl.count();

    if (count > 0) {
      // ビューポートスクリーンショット（スクロール位置はそのまま）
      await page.screenshot({
        path: filePath,
        fullPage: false,
        type: 'png',
      });
    } else {
      await page.screenshot({ path: filePath, fullPage: false, type: 'png' });
    }

    logger.info(`返信チェーンスクリーンショット保存: ${filePath}`);
    return { success: true, filePath };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error('返信チェーンスクリーンショット失敗', err);
    return { success: false, filePath: null, error };
  }
}

/**
 * カスタムスクリーンショット（任意セレクタ）
 */
export async function captureCustom(
  page: Page,
  outputPath: string,
  selector: string | null,
  logger: Logger
): Promise<ScreenshotResult> {
  try {
    if (selector) {
      const el = page.locator(selector).first();
      const count = await el.count();
      if (count > 0) {
        await el.screenshot({ path: outputPath, type: 'png' });
        return { success: true, filePath: outputPath };
      }
    }
    await page.screenshot({ path: outputPath, fullPage: true, type: 'png' });
    return { success: true, filePath: outputPath };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error(`カスタムスクリーンショット失敗 (${outputPath})`, err);
    return { success: false, filePath: null, error };
  }
}
