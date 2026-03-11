/**
 * PDF生成モジュール
 * Playwright のヘッドレスモードで PDF を生成する
 *
 * 注意: Playwright の page.pdf() はヘッドレスモードでのみ動作する。
 * メインキャプチャとは別に、専用の headless セッションで処理する。
 *
 * 出力: page.pdf
 */

import { chromium } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
import { Logger } from '../logging/index.js';
import { sleep } from '../utils/index.js';

export interface PdfOptions {
  format?: 'A4' | 'A3' | 'Letter';
  printBackground?: boolean;
  waitDelay?: number;       // ページ安定待機ms（デフォルト2000）
  userDataDir?: string;     // ログイン状態引き継ぎ
  scale?: number;           // 0.1〜2.0（デフォルト1.0）
}

/**
 * 指定URLをPDFとして保存する
 *
 * @param url         対象URL
 * @param outputPath  出力先フルパス（例: /path/to/case/page.pdf）
 * @param logger      ロガー
 * @param options     オプション
 * @returns           成功時: outputPath, 失敗時: null
 */
export async function capturePageAsPdf(
  url: string,
  outputPath: string,
  logger: Logger,
  options: PdfOptions = {}
): Promise<string | null> {
  const {
    format = 'A4',
    printBackground = true,
    waitDelay = 2000,
    scale = 1.0,
  } = options;

  logger.info(`PDF生成開始: ${url}`);

  // PDF生成専用のヘッドレスセッションを起動
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-first-run', '--no-default-browser-check'],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
    });

    const page = await context.newPage();

    // ページ読み込み
    logger.info('PDF用ページ読み込み中...');
    await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });

    // ネットワーク安定待機
    try {
      await page.waitForLoadState('networkidle', { timeout: 10_000 });
    } catch {
      logger.warn('PDF: ネットワークアイドル待機タイムアウト（続行）');
    }

    // コンテンツ表示待機
    try {
      await page.waitForSelector('article', { timeout: 10_000 });
    } catch {
      logger.warn('PDF: article要素の待機タイムアウト（続行）');
    }

    await sleep(waitDelay);

    // PDF生成
    logger.info(`PDF生成中 (format: ${format}, scale: ${scale})...`);
    await page.pdf({
      path: outputPath,
      format,
      printBackground,
      scale,
      margin: {
        top: '15mm',
        bottom: '15mm',
        left: '10mm',
        right: '10mm',
      },
    });

    if (fs.existsSync(outputPath)) {
      const size = fs.statSync(outputPath).size;
      logger.info(`PDF生成完了: ${outputPath} (${(size / 1024).toFixed(0)} KB)`);
      return outputPath;
    } else {
      logger.error('PDF: ファイルが生成されなかった');
      return null;
    }
  } catch (err) {
    logger.error('PDF生成エラー', err);
    return null;
  } finally {
    await browser.close();
    logger.debug('PDF用ブラウザを閉じました');
  }
}
