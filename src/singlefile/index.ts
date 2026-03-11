/**
 * SingleFile モジュール
 * single-file-cli を使って、CSS・画像・フォントをすべて埋め込んだ
 * 自己完結型HTMLファイルを生成する
 *
 * 出力: page_single.html
 * → Chrome/Firefox でオフライン表示可能、元のデザインで見える
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { Logger } from '../logging/index.js';
import { sleep } from '../utils/index.js';

export interface SingleFileOptions {
  userDataDir?: string;   // ログイン状態引き継ぎ
  waitDelay?: number;     // キャプチャ前の追加待機ms（デフォルト3000）
  viewport?: { width: number; height: number };
  blockScripts?: boolean; // trueにすると --block-scripts=true を渡してJS完全除去（静的スナップショット）
}

/**
 * SingleFile CLI のバイナリパスを解決する
 */
function resolveSingleFileBin(): string {
  // npm install で入った .bin を使う
  const localBin = path.resolve('node_modules/.bin/single-file');
  if (fs.existsSync(localBin)) return localBin;
  // グローバルインストール済みの場合
  return 'single-file';
}

/**
 * SingleFile に渡すブラウザ実行パスを取得する
 * システム Chrome が存在すればそちらを優先する（Playwright Chromium は
 * single-file-cli との組み合わせで exit code 13 になる問題があるため）
 */
function getChromiumPath(): string {
  // macOS: システム Chrome を優先
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (fs.existsSync(macChrome)) return macChrome;

  // Linux: google-chrome / chromium-browser など
  const linuxCandidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
  ];
  for (const p of linuxCandidates) {
    if (fs.existsSync(p)) return p;
  }

  // フォールバック: Playwright 管理の Chromium
  try {
    return chromium.executablePath();
  } catch {
    return '';
  }
}

/**
 * SingleFile CLI を呼び出して自己完結型HTMLを保存する
 *
 * @param url         対象URL
 * @param outputPath  出力先フルパス（例: /path/to/case/page_single.html）
 * @param logger      ロガー
 * @param options     オプション
 * @returns           成功時: outputPath, 失敗時: null
 */
export async function captureSingleFile(
  url: string,
  outputPath: string,
  logger: Logger,
  options: SingleFileOptions = {}
): Promise<string | null> {
  const { userDataDir, waitDelay = 3000, viewport = { width: 1440, height: 900 }, blockScripts = false } = options;

  const binPath = resolveSingleFileBin();
  const chromiumPath = getChromiumPath();
  const outputDir = path.dirname(outputPath);
  const outputFilename = path.basename(outputPath);

  logger.info(`SingleFile キャプチャ開始: ${url}`);
  logger.info(`出力先: ${outputPath}`);

  const args: string[] = [
    url,
    outputFilename,
    // ブラウザ設定
    `--browser-executable-path=${chromiumPath}`,
    '--browser-headless=true',
    `--browser-width=${viewport.width}`,
    `--browser-height=${viewport.height}`,
    // ロード待機
    '--browser-wait-until=networkIdle',
    `--browser-wait-delay=${waitDelay}`,
    '--browser-wait-until-fallback=true',
    // 出力
    `--output-directory=${outputDir}`,
    // 埋め込み設定（全リソースを含める）
    '--compress-content=false',
    '--block-videos=false',
  ];

  // JS完全除去モード（証拠提出用静的スナップショット）
  if (blockScripts) {
    args.push('--block-scripts=true');
  }

  // ログイン状態引き継ぎ
  if (userDataDir) {
    args.push(`--browser-user-data-dir=${userDataDir}`);
    logger.info(`SingleFile: プロファイル使用 ${userDataDir}`);
  }

  logger.debug(`SingleFile コマンド: ${binPath} ${args.slice(0, 4).join(' ')} ...`);

  return new Promise((resolve) => {
    const proc = spawn(binPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: process.cwd(),
    });

    const stdout: string[] = [];
    const stderr: string[] = [];

    proc.stdout?.on('data', (d) => {
      const line = d.toString().trim();
      if (line) { stdout.push(line); logger.debug(`[single-file] ${line}`); }
    });

    proc.stderr?.on('data', (d) => {
      const line = d.toString().trim();
      if (line) { stderr.push(line); logger.debug(`[single-file stderr] ${line}`); }
    });

    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(outputPath)) {
        const size = fs.statSync(outputPath).size;
        logger.info(`SingleFile 完了: ${outputPath} (${(size / 1024 / 1024).toFixed(1)} MB)`);
        resolve(outputPath);
      } else {
        logger.error(`SingleFile 失敗 (exit code: ${code})`);
        if (stderr.length > 0) logger.error(`  stderr: ${stderr.slice(-3).join(' | ')}`);
        // ファイルが存在する場合は部分成功とみなす
        if (fs.existsSync(outputPath)) {
          logger.warn('SingleFile: ファイルは存在するが終了コードが非0');
          resolve(outputPath);
        } else {
          resolve(null);
        }
      }
    });

    proc.on('error', (err) => {
      logger.error(`SingleFile 起動エラー: ${err.message}`);
      resolve(null);
    });

    // タイムアウト（3分）
    setTimeout(() => {
      logger.warn('SingleFile タイムアウト（180秒）、プロセス終了');
      proc.kill();
      resolve(null);
    }, 180_000);
  });
}
