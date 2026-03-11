/**
 * キャプチャオーケストレーター
 * URLを受け取り、全証拠収集フローを統合する
 */

import fs from 'node:fs';
import path from 'node:path';
import type {
  CaseInfo,
  CaptureResult,
  FileArtifact,
  ArtifactType,
  CaptureError,
} from '../types/index.js';
import { Logger } from '../logging/index.js';
import {
  launchBrowser,
  navigateAndWait,
  scrollToLoadContent,
  closeBrowser,
  getBrowserVersion,
  type BrowserSession,
} from '../browser/index.js';
import {
  extractMainPost,
  extractProfile,
  extractThread,
  extractPageHtml,
  extractPageTitle,
} from '../extractor/index.js';
import {
  ensureScreenshotDir,
  captureFullPage,
  captureTargetPost,
  captureThreadContext,
  captureProfile as captureProfileScreenshot,
  captureReplyChain,
} from '../screenshot/index.js';
import { computeDirectoryHashes, writeHashesFile } from '../hashing/index.js';
import { writeManifest, collectEnvironmentInfo } from '../manifest/index.js';
import { writeSummary } from '../summary/index.js';
import { createCaseArchive } from '../archive/index.js';
import { captureSingleFile } from '../singlefile/index.js';
import { capturePageAsPdf } from '../pdf/index.js';
import { submitToWayback } from '../wayback/index.js';
import { resolveWaybackCredentials } from '../wayback/keystore.js';
import type { WaybackRecord } from '../types/index.js';
import {
  generateCaseId,
  localTimeString,
  utcNow,
  extractHandle,
  normalizeXUrl,
  profileUrl as buildProfileUrl,
  isXUrl,
  getFileSize,
} from '../utils/index.js';

export interface ProgressEvent {
  stage: string;
  message: string;
  percent: number;
}

export interface RunCaptureOptions {
  url: string;
  caseId?: string;
  notes?: string;
  headless?: boolean;
  outputBaseDir?: string;
  userDataDir?: string;   // 既存Chromeプロファイル（ログイン状態引き継ぎ）
  singleFile?: boolean;   // SingleFile による自己完結型HTML
  pdf?: boolean;          // Playwright による PDF
  wayback?: boolean;      // Wayback Machine への自動登録
  waybackAccessKey?: string;  // Internet Archive S3 アクセスキー
  waybackSecretKey?: string;  // Internet Archive S3 シークレットキー
  onProgress?: (event: ProgressEvent) => void;  // SSE 進捗コールバック
}

/**
 * メインキャプチャ処理
 */
export async function runCapture(options: RunCaptureOptions): Promise<CaptureResult> {
  const {
    url: rawUrl,
    caseId: inputCaseId,
    notes,
    headless = false,
    outputBaseDir = 'cases',
    userDataDir,
    singleFile = false,
    pdf = false,
    wayback = false,
    waybackAccessKey,
    waybackSecretKey,
    onProgress,
  } = options;

  // 進捗通知ヘルパー（onProgress 未指定時はノーオプ）
  const progress = (stage: string, message: string, percent: number): void => {
    onProgress?.({ stage, message, percent });
  };

  // URL正規化
  const url = normalizeXUrl(rawUrl);

  // ケースID決定
  const caseId = inputCaseId ?? generateCaseId();
  const capturedAtUtc = utcNow();
  const capturedAtLocal = localTimeString();

  // 出力ディレクトリ構成
  const caseDir = path.resolve(outputBaseDir, caseId);
  const screenshotDir = path.join(caseDir, 'screenshots');
  const textDir = path.join(caseDir, 'text');
  const rawDir = path.join(caseDir, 'raw');
  const archiveDir = path.join(caseDir, 'archive');

  for (const dir of [caseDir, screenshotDir, textDir, rawDir, archiveDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // ロガー初期化
  const logFilePath = path.join(caseDir, 'run.log');
  const logger = new Logger(logFilePath);

  logger.info(`案件ID: ${caseId}`);
  logger.info(`対象URL: ${url}`);
  logger.info(`出力ディレクトリ: ${caseDir}`);
  if (notes) logger.info(`備考: ${notes}`);
  progress('start', `証拠保全を開始します… 案件ID: ${caseId}`, 2);

  const caseInfo: CaseInfo = {
    caseId,
    sourceUrl: url,
    notes,
    createdAt: capturedAtUtc,
    outputDir: caseDir,
  };

  const errors: CaptureError[] = [];
  const warnings: string[] = [];
  const artifacts: FileArtifact[] = [];

  const addArtifact = (
    filePath: string,
    type: ArtifactType,
    description: string
  ): void => {
    const relative = path.relative(caseDir, filePath);
    artifacts.push({
      path: relative,
      absolutePath: filePath,
      type,
      description,
      capturedAt: utcNow(),
      sizeBytes: getFileSize(filePath),
    });
  };

  const addError = (stage: string, message: string, err?: unknown): void => {
    errors.push({
      stage,
      message,
      stack: err instanceof Error ? err.stack : undefined,
      timestamp: utcNow(),
    });
    logger.error(`[${stage}] ${message}`, err);
  };

  // URL検証
  if (!isXUrl(url)) {
    addError('validation', `XのURLではありません: ${url}`);
    warnings.push('XのURL（x.com または twitter.com）を指定してください');
  }

  // ===== ブラウザ起動 =====
  let session: BrowserSession | null = null;
  let browserVersion: string | null = null;

  const command = `evidence capture --url "${url}"${caseId ? ` --case "${caseId}"` : ''}${notes ? ` --note "${notes}"` : ''}`;
  const environment = collectEnvironmentInfo(command, null);

  progress('browser', 'Chromium を起動中…', 5);
  try {
    session = await launchBrowser(logger, {
      headless,
      userDataDir,
    });
    browserVersion = getBrowserVersion(session);
    environment.browserVersion = browserVersion;
    logger.info(`ブラウザ起動完了 (version: ${browserVersion})`);
    progress('browser', 'ブラウザ起動完了', 10);
  } catch (err) {
    addError('browser_launch', 'ブラウザの起動に失敗しました', err);
    progress('browser', 'ブラウザ起動失敗', 10);
    return buildFailResult(caseInfo, capturedAtUtc, capturedAtLocal, errors, warnings, artifacts, environment);
  }

  const { page } = session;
  let mainPost = null;
  let profileSnapshot = null;
  let threadSnapshot = null;

  try {
    // ===== メインページ取得 =====
    logger.info('--- フェーズ1: メインページ取得 ---');
    progress('navigate', 'ページを読み込み中…', 13);
    const navSuccess = await navigateAndWait(page, url, logger);
    if (!navSuccess) {
      addError('navigation', `ページの読み込みに失敗: ${url}`);
      warnings.push('ページ読み込み失敗。取得できたものだけ保存します');
    }

    // スクロールして遅延コンテンツを読み込む
    progress('navigate', 'コンテンツ読み込み中（スクロール）…', 17);
    await scrollToLoadContent(page, logger, 2);

    // ===== スクリーンショット取得（優先度S） =====
    logger.info('--- フェーズ2: スクリーンショット取得 ---');
    ensureScreenshotDir(screenshotDir);

    // 001_fullpage.png
    progress('screenshot', '全画面スクリーンショット取得中…', 22);
    const fullpageResult = await captureFullPage(page, screenshotDir, logger);
    if (fullpageResult.success && fullpageResult.filePath) {
      addArtifact(fullpageResult.filePath, 'screenshot_fullpage', 'ページ全体スクリーンショット');
      progress('screenshot', '全画面スクリーンショット完了', 28);
    } else {
      addError('screenshot_fullpage', fullpageResult.error ?? '全画面スクリーンショット失敗');
    }

    // 002_target_post.png
    progress('screenshot', '対象投稿スクリーンショット取得中…', 30);
    const targetResult = await captureTargetPost(page, screenshotDir, logger);
    if (targetResult.success && targetResult.filePath) {
      addArtifact(targetResult.filePath, 'screenshot_target', '対象投稿スクリーンショット');
      progress('screenshot', '対象投稿スクリーンショット完了', 35);
    } else {
      addError('screenshot_target', targetResult.error ?? '対象投稿スクリーンショット失敗');
    }

    // 003_thread_context.png
    progress('screenshot', 'スレッド文脈スクリーンショット取得中…', 37);
    const threadResult = await captureThreadContext(page, screenshotDir, logger);
    if (threadResult.success && threadResult.filePath) {
      addArtifact(threadResult.filePath, 'screenshot_thread', 'スレッド文脈スクリーンショット');
      progress('screenshot', 'スレッド文脈スクリーンショット完了', 40);
    } else {
      warnings.push('スレッド文脈スクリーンショットを取得できなかった');
    }

    // 005_reply_chain.png（プロフィールページへ行く前に取得）
    progress('screenshot', '返信チェーンスクリーンショット取得中…', 42);
    const replyResult = await captureReplyChain(page, screenshotDir, logger);
    if (replyResult.success && replyResult.filePath) {
      addArtifact(replyResult.filePath, 'screenshot_reply_chain', '返信チェーンスクリーンショット');
      progress('screenshot', '返信チェーンスクリーンショット完了', 45);
    } else {
      warnings.push('返信チェーンスクリーンショットを取得できなかった');
    }

    // ===== テキスト抽出 =====
    logger.info('--- フェーズ3: テキスト情報抽出 ---');
    progress('extract', '投稿テキスト・メタ情報を抽出中…', 48);

    // メイン投稿
    mainPost = await extractMainPost(page, url, logger);
    if (!mainPost) {
      addError('extract_post', '投稿本文の抽出に失敗した');
      warnings.push('投稿本文を抽出できなかった。スクリーンショットで確認してください');
    }

    // スレッド
    threadSnapshot = await extractThread(page, url, logger);

    // HTML保存
    const html = await extractPageHtml(page, logger);
    const pageTitle = await extractPageTitle(page);

    if (html) {
      const htmlPath = path.join(caseDir, 'page.html');
      fs.writeFileSync(htmlPath, html, 'utf-8');
      addArtifact(htmlPath, 'html', 'ページHTML（DOMスナップショット）');
      logger.info(`HTML保存完了: ${htmlPath}`);
    } else {
      addError('extract_html', 'HTML取得失敗');
    }

    // テキスト保存
    if (mainPost) {
      const postTextPath = path.join(textDir, 'post_text.txt');
      const postTextContent = buildPostTextContent(mainPost, url, capturedAtLocal, capturedAtUtc);
      fs.writeFileSync(postTextPath, postTextContent, 'utf-8');
      addArtifact(postTextPath, 'text', '投稿テキスト情報');
    }

    if (threadSnapshot) {
      const threadTextPath = path.join(textDir, 'thread_text.txt');
      const threadTextContent = buildThreadTextContent(threadSnapshot);
      fs.writeFileSync(threadTextPath, threadTextContent, 'utf-8');
      addArtifact(threadTextPath, 'text', 'スレッドテキスト情報');
    }

    // JSON（raw）
    const domExtractPath = path.join(rawDir, 'dom_extract.json');
    const domData = {
      capturedAt: capturedAtUtc,
      pageTitle,
      url,
      mainPost,
      thread: threadSnapshot,
    };
    fs.writeFileSync(domExtractPath, JSON.stringify(domData, null, 2), 'utf-8');
    addArtifact(domExtractPath, 'json', 'DOM抽出データ（JSON）');

    // カウントデータ
    if (mainPost?.counts) {
      const countsPath = path.join(rawDir, 'counts.json');
      const countsData = {
        capturedAt: capturedAtUtc,
        url,
        counts: mainPost.counts,
      };
      fs.writeFileSync(countsPath, JSON.stringify(countsData, null, 2), 'utf-8');
      addArtifact(countsPath, 'json', 'リアクションカウントデータ');
    }

    progress('extract', 'テキスト情報・HTML保存完了', 57);

    // ===== プロフィールページ取得 =====
    logger.info('--- フェーズ4: プロフィールページ取得 ---');
    progress('profile', 'プロフィールページを取得中…', 60);

    const handle = mainPost?.handle ?? extractHandle(url);
    if (handle) {
      const cleanHandle = handle.startsWith('@') ? handle.slice(1) : handle;
      const profUrl = buildProfileUrl(cleanHandle);

      // 004_profile.png
      const profileResult = await captureProfileScreenshot(page, profUrl, screenshotDir, logger);
      if (profileResult.success && profileResult.filePath) {
        addArtifact(profileResult.filePath, 'screenshot_profile', 'プロフィールスクリーンショット');
      } else {
        warnings.push('プロフィールスクリーンショットを取得できなかった');
      }

      // プロフィール情報抽出
      profileSnapshot = await extractProfile(page, logger);
      if (profileSnapshot) {
        const profileTextPath = path.join(textDir, 'profile_text.txt');
        const profileTextContent = buildProfileTextContent(profileSnapshot);
        fs.writeFileSync(profileTextPath, profileTextContent, 'utf-8');
        addArtifact(profileTextPath, 'text', 'プロフィールテキスト情報');

        // JSON
        const profileJsonPath = path.join(rawDir, 'response_dump.json');
        fs.writeFileSync(profileJsonPath, JSON.stringify(profileSnapshot, null, 2), 'utf-8');
        addArtifact(profileJsonPath, 'json', 'プロフィールデータ（JSON）');
      } else {
        warnings.push('プロフィール情報の抽出に失敗した');
      }
    } else {
      warnings.push('ハンドルを特定できなかったためプロフィール取得をスキップ');
    }

  } catch (err) {
    addError('capture_main', '予期しないエラーが発生しました', err);
  } finally {
    // ブラウザを閉じる
    if (session) {
      await closeBrowser(session, logger);
    }
  }

  // ===== SingleFile（自己完結型HTML）=====
  // 2バージョン生成:
  //   page_single.html        … JS残り（見た目の再現度重視）
  //   page_single_static.html … JS完全除去（証拠提出用・静的スナップショット）
  if (singleFile) {
    logger.info('--- フェーズ4b: SingleFile キャプチャ（JS残りバージョン）---');
    progress('singlefile', 'HTML アーカイブ保存中（動的版・JS あり）…', 68);
    const singleFilePath = path.join(caseDir, 'page_single.html');
    try {
      const result = await captureSingleFile(url, singleFilePath, logger, { userDataDir });
      if (result) {
        addArtifact(result, 'html', 'SingleFile HTML - 動的版（CSS・画像埋め込み、JSあり、見た目の再現度重視）');
        progress('singlefile', 'HTML アーカイブ（動的版）完了', 74);
      } else {
        warnings.push('SingleFile HTML（動的版）の生成に失敗した');
      }
    } catch (err) {
      addError('single_file', 'SingleFile キャプチャ（動的版）中にエラー', err);
    }

    logger.info('--- フェーズ4b-2: SingleFile キャプチャ（JS除去・静的バージョン）---');
    progress('singlefile_static', 'HTML アーカイブ保存中（静的版・証拠提出用・JS 除去）…', 76);
    const staticFilePath = path.join(caseDir, 'page_single_static.html');
    try {
      const result = await captureSingleFile(url, staticFilePath, logger, {
        userDataDir,
        blockScripts: true,
      });
      if (result) {
        addArtifact(result, 'html', 'SingleFile HTML - 静的版（JS除去済み、証拠提出用・表示内容固定）');
        progress('singlefile_static', 'HTML アーカイブ（静的版）完了', 83);
      } else {
        warnings.push('SingleFile HTML（静的版）の生成に失敗した');
      }
    } catch (err) {
      addError('single_file_static', 'SingleFile キャプチャ（静的版）中にエラー', err);
    }
  }

  // ===== PDF =====
  if (pdf) {
    logger.info('--- フェーズ4c: PDF生成 ---');
    const pdfPath = path.join(caseDir, 'page.pdf');
    try {
      const result = await capturePageAsPdf(url, pdfPath, logger, { userDataDir });
      if (result) {
        addArtifact(result, 'pdf', 'PDF（ヘッドレスChromium出力）');
      } else {
        warnings.push('PDF生成に失敗した');
      }
    } catch (err) {
      addError('pdf', 'PDF生成中にエラー', err);
    }
  }

  // ===== Wayback Machine 登録 =====
  let waybackRecord: WaybackRecord | null = null;
  if (wayback) {
    logger.info('--- フェーズ4d: Wayback Machine 登録 ---');
    try {
      // 認証情報を優先順位で解決: CLI引数 → 環境変数 → macOS Keychain
      const creds = resolveWaybackCredentials(waybackAccessKey, waybackSecretKey);
      if (creds) {
        logger.info(`Wayback Machine 認証情報ソース: ${creds.source}`);
      }
      // referenceMs: 本ツールのキャプチャ開始時刻を渡し、Wayback 側タイムスタンプとの乖離を検出する
      const referenceMs = new Date(capturedAtUtc).getTime();
      const wbResult = await submitToWayback(url, logger, creds ?? {}, referenceMs);
      waybackRecord = wbResult;
      if (wbResult.success && wbResult.archivedUrl) {
        logger.info(`Wayback アーカイブURL: ${wbResult.archivedUrl}`);
      } else {
        warnings.push(`Wayback Machine 登録失敗: ${wbResult.error ?? '不明'}`);
      }
    } catch (err) {
      addError('wayback', 'Wayback Machine 登録中にエラー', err);
    }
  }

  // ===== ログファイルを成果物に追加 =====
  addArtifact(logFilePath, 'log', '実行ログ');

  // ===== ハッシュ計算 =====
  logger.info('--- フェーズ5: ハッシュ計算 ---');
  progress('hashes', 'SHA-256 ハッシュを計算中…', 87);
  const hashes = await computeDirectoryHashes(caseDir, logger);
  const hashesFilePath = writeHashesFile(caseDir, hashes, logger);
  addArtifact(hashesFilePath, 'hashes', 'SHA-256ハッシュ一覧');
  progress('hashes', 'ハッシュ計算完了', 90);

  // ===== manifest生成 =====
  logger.info('--- フェーズ6: manifest生成 ---');
  progress('manifest', 'manifest.json / summary.md を生成中…', 92);
  const result: CaptureResult = {
    caseInfo,
    capturedAtUtc,
    capturedAtLocal,
    success: errors.length === 0,
    partialSuccess: errors.length > 0 && artifacts.length > 0,
    errors,
    warnings,
    mainPost,
    profile: profileSnapshot,
    thread: threadSnapshot,
    artifacts,
    hashes,
    environment,
    wayback: waybackRecord,
  };

  const manifestPath = writeManifest(caseDir, result, logger);
  addArtifact(manifestPath, 'manifest', 'manifest.json（案件メタデータ）');

  // ===== summary.md生成 =====
  logger.info('--- フェーズ7: summary.md生成 ---');
  const summaryPath = writeSummary(caseDir, result, logger);
  addArtifact(summaryPath, 'summary', 'summary.md（人間向け概要）');

  // ===== ZIPアーカイブ =====
  logger.info('--- フェーズ8: ZIPアーカイブ作成 ---');
  progress('zip', 'ZIP アーカイブを作成中…', 96);
  const zipPath = await createCaseArchive(caseDir, caseId, logger);
  if (zipPath) {
    addArtifact(zipPath, 'zip', `ZIPアーカイブ (${caseId}.zip)`);
  } else {
    warnings.push('ZIPアーカイブの作成に失敗した');
  }

  // manifest を再生成（ZIP含む成果物リストで更新）
  result.artifacts = artifacts;
  writeManifest(caseDir, result, logger);

  logger.finalize(result.success || result.partialSuccess);
  progress('done', `証拠保全が完了しました — 案件ID: ${caseId}`, 100);

  return result;
}

// ===== テキスト整形ヘルパー =====

function buildPostTextContent(
  post: NonNullable<CaptureResult['mainPost']>,
  url: string,
  capturedAtLocal: string,
  capturedAtUtc: string
): string {
  const lines = [
    '=== 投稿テキスト情報 ===',
    '',
    `対象URL: ${url}`,
    `取得日時（ローカル）: ${capturedAtLocal}`,
    `取得日時（UTC）: ${capturedAtUtc}`,
    '',
    `表示名: ${post.displayName ?? '不明'}`,
    `アカウントID: ${post.handle ?? '不明'}`,
    `投稿日時: ${post.postedAt ?? '不明'}`,
    `投稿日時（ISO）: ${post.postedAtIso ?? '不明'}`,
    `投稿ID: ${post.postId ?? '不明'}`,
    '',
    '--- 投稿本文 ---',
    post.text ?? '（取得できませんでした）',
    '',
    '--- メタ情報 ---',
    `リプライ: ${post.isReply ? `はい（返信先: ${post.replyToHandle ?? '不明'}）` : 'いいえ'}`,
    `引用: ${post.isQuote ? `はい（引用元: ${post.quotedPostUrl ?? '不明'}）` : 'いいえ'}`,
    `画像あり: ${post.hasImages ? 'はい' : 'いいえ'}`,
    `動画あり: ${post.hasVideos ? 'はい' : 'いいえ'}`,
    `ハッシュタグ: ${post.hashtags.join(', ') || 'なし'}`,
    `メンション: ${post.mentions.join(', ') || 'なし'}`,
    '',
    '--- カウント情報（取得時点） ---',
    `リプライ数: ${post.counts.replies ?? '不明'}`,
    `リポスト数: ${post.counts.reposts ?? '不明'}`,
    `いいね数: ${post.counts.likes ?? '不明'}`,
    `ブックマーク数: ${post.counts.bookmarks ?? '不明'}`,
    `インプレッション数: ${post.counts.views ?? '不明'}`,
  ];
  return lines.join('\n') + '\n';
}

function buildProfileTextContent(
  profile: NonNullable<CaptureResult['profile']>
): string {
  const lines = [
    '=== プロフィール情報 ===',
    '',
    `プロフィールURL: ${profile.profileUrl}`,
    `表示名: ${profile.displayName ?? '不明'}`,
    `アカウントID: ${profile.handle ?? '不明'}`,
    `プロフィール文: ${profile.bio ?? '（なし）'}`,
    `場所: ${profile.location ?? '（なし）'}`,
    `ウェブサイト: ${profile.website ?? '（なし）'}`,
    `参加日: ${profile.joinedDate ?? '不明'}`,
    `フォロー数: ${profile.followingCount ?? '不明'}`,
    `フォロワー数: ${profile.followerCount ?? '不明'}`,
    `認証済み: ${profile.isVerified ? 'はい' : 'いいえ'}`,
    `アバターURL: ${profile.avatarUrl ?? '不明'}`,
  ];
  return lines.join('\n') + '\n';
}

function buildThreadTextContent(
  thread: NonNullable<CaptureResult['thread']>
): string {
  const lines = [
    '=== スレッドテキスト情報 ===',
    '',
    `取得日時（UTC）: ${thread.capturedAt}`,
    `投稿数: ${thread.posts.length}件`,
    '',
  ];

  thread.posts.forEach((post, i) => {
    lines.push(`--- [${i + 1}/${thread.posts.length}] ---`);
    lines.push(`表示名: ${post.displayName ?? '不明'}`);
    lines.push(`アカウントID: ${post.handle ?? '不明'}`);
    lines.push(`投稿日時: ${post.postedAt ?? '不明'}`);
    lines.push(`本文: ${post.text ?? '（なし）'}`);
    lines.push('');
  });

  return lines.join('\n') + '\n';
}

function buildFailResult(
  caseInfo: CaseInfo,
  capturedAtUtc: string,
  capturedAtLocal: string,
  errors: CaptureError[],
  warnings: string[],
  artifacts: FileArtifact[],
  environment: ReturnType<typeof collectEnvironmentInfo>
): CaptureResult {
  return {
    caseInfo,
    capturedAtUtc,
    capturedAtLocal,
    success: false,
    partialSuccess: false,
    errors,
    warnings,
    mainPost: null,
    profile: null,
    thread: null,
    artifacts,
    hashes: [],
    environment,
    wayback: null,
  };
}
