#!/usr/bin/env node
/**
 * t-evidence-vault CLI エントリーポイント
 * X(Twitter)公開投稿の証拠保全ツール
 */

import { Command } from 'commander';
import path from 'node:path';
import fs from 'node:fs';
import { runCapture } from '../capture/index.js';
import { createCaseArchive } from '../archive/index.js';
import { computeDirectoryHashes, verifyHashes } from '../hashing/index.js';
import { loadManifest } from '../manifest/index.js';
import { compareCases, writeDiffReport } from '../diff/index.js';
import { Logger } from '../logging/index.js';
import { isXUrl, normalizeXUrl } from '../utils/index.js';
import {
  resolveWaybackCredentials,
  storeToKeychain,
  deleteFromKeychain,
  keychainStatus,
  promptSecret,
  promptVisible,
} from '../wayback/keystore.js';
import { startServer } from '../server/index.js';

const DEFAULT_OUTPUT_DIR = 'cases';

const program = new Command();

program
  .name('evidence')
  .description('X(Twitter)公開投稿の証拠保全ツール')
  .version('0.1.0');

// ===== capture コマンド =====
program
  .command('capture')
  .description('指定URLの投稿を証拠保全する')
  .requiredOption('--url <url>', '対象XのURL')
  .option('--case <case_id>', '案件ID（未指定時は自動採番）')
  .option('--note <note>', '備考・メモ')
  .option('--headless', 'ヘッドレスモードで実行（デフォルト: 非ヘッドレス）', false)
  .option('--output-dir <dir>', '出力ベースディレクトリ', DEFAULT_OUTPUT_DIR)
  .option('--user-data-dir <dir>', 'Chromeプロファイルディレクトリ（ログイン状態引き継ぎ）')
  .option('--single-file', 'SingleFileによる自己完結型HTMLを追加保存（オフライン表示可）', false)
  .option('--pdf', 'PDFを追加保存（ヘッドレスChromium）', false)
  .option('--rich', 'SingleFile + PDF を両方保存するショートカット', false)
  .option('--wayback', 'Wayback Machine (web.archive.org) に自動登録する', false)
  .option('--wayback-access-key <key>', 'Internet Archive S3 アクセスキー（https://archive.org/account/s3.php）')
  .option('--wayback-secret-key <key>', 'Internet Archive S3 シークレットキー')
  .action(async (opts) => {
    const url = normalizeXUrl(opts.url);

    // --rich は --single-file と --pdf の両方を有効化
    const enableSingleFile: boolean = opts.singleFile || opts.rich;
    const enablePdf: boolean = opts.pdf || opts.rich;

    if (!isXUrl(url)) {
      console.error(`❌ エラー: XのURL (x.com または twitter.com) を指定してください`);
      console.error(`   指定されたURL: ${url}`);
      process.exit(1);
    }

    console.log('');
    console.log('╔════════════════════════════════════════╗');
    console.log('║  t-evidence-vault  証拠保全ツール      ║');
    console.log('╚════════════════════════════════════════╝');
    console.log('');
    console.log(`対象URL: ${url}`);
    if (opts.case) console.log(`案件ID: ${opts.case}`);
    if (opts.note) console.log(`備考: ${opts.note}`);
    if (enableSingleFile) console.log('モード: SingleFile HTML ✓');
    if (enablePdf)        console.log('モード: PDF ✓');
    if (opts.wayback)     console.log('モード: Wayback Machine 登録 ✓');
    console.log('');

    try {
      const result = await runCapture({
        url,
        caseId: opts.case,
        notes: opts.note,
        headless: opts.headless,
        outputBaseDir: opts.outputDir,
        userDataDir: opts.userDataDir,
        singleFile: enableSingleFile,
        pdf: enablePdf,
        wayback: opts.wayback,
        waybackAccessKey: opts.waybackAccessKey,
        waybackSecretKey: opts.waybackSecretKey,
      });

      console.log('');
      console.log('═══════════════════════════════════════════');
      console.log(`案件ID: ${result.caseInfo.caseId}`);
      console.log(`取得日時: ${result.capturedAtLocal}`);
      console.log(`出力先: ${result.caseInfo.outputDir}`);
      console.log('');

      if (result.mainPost) {
        console.log(`アカウント: ${result.mainPost.displayName} (${result.mainPost.handle})`);
        const text = result.mainPost.text ?? '（本文なし）';
        console.log(`投稿本文: ${text.length > 80 ? text.slice(0, 80) + '…' : text}`);
        console.log(`投稿日時: ${result.mainPost.postedAt ?? '不明'}`);
      }

      console.log('');
      console.log(`保存ファイル数: ${result.artifacts.length}件`);
      console.log(`ハッシュ記録数: ${result.hashes.length}件`);

      if (result.wayback) {
        const wb = result.wayback;
        if (wb.success && wb.archivedUrl) {
          const freshnessLabel =
            wb.freshness === 'fresh'  ? '✅ 新規スナップショット' :
            wb.freshness === 'recent' ? `⚠️  既存流用 (${Math.round((wb.ageSeconds ?? 0) / 60)}分前)` :
            wb.freshness === 'stale'  ? `❌ 古いスナップショット (${Math.round((wb.ageSeconds ?? 0) / 3600)}時間前)` :
            '（鮮度不明）';
          console.log(`Wayback URL: ${wb.archivedUrl}`);
          console.log(`Wayback 鮮度: ${freshnessLabel}`);
          if (wb.freshness === 'stale') {
            console.log('  ⚠️  このスナップショットは本ツールのキャプチャより大幅に古い可能性があります。');
            console.log('     証拠として使用する際は manifest.json の wayback.capturedAtIso を確認してください。');
          }
        } else {
          console.log(`Wayback Machine: ❌ 登録失敗 (${wb.error ?? '不明'})`);
        }
      }

      if (result.errors.length > 0) {
        console.log(`⚠️  エラー: ${result.errors.length}件`);
        result.errors.forEach((e) => console.log(`   - [${e.stage}] ${e.message}`));
      }
      if (result.warnings.length > 0) {
        console.log(`⚠️  警告: ${result.warnings.length}件`);
        result.warnings.forEach((w) => console.log(`   - ${w}`));
      }

      console.log('');
      const status = result.success
        ? '✅ 取得完了'
        : result.partialSuccess
          ? '⚠️  部分取得完了'
          : '❌ 取得失敗';
      console.log(`結果: ${status}`);
      console.log('═══════════════════════════════════════════');
      console.log('');

      process.exit(result.success || result.partialSuccess ? 0 : 1);
    } catch (err) {
      console.error('❌ 予期しないエラーが発生しました:', err);
      process.exit(1);
    }
  });

// ===== archive コマンド =====
program
  .command('archive')
  .description('指定ケースをZIPアーカイブする')
  .requiredOption('--case <case_id>', '案件ID')
  .option('--output-dir <dir>', '出力ベースディレクトリ', DEFAULT_OUTPUT_DIR)
  .action(async (opts) => {
    const caseDir = path.resolve(opts.outputDir, opts.case);
    if (!fs.existsSync(caseDir)) {
      console.error(`❌ ケースディレクトリが見つかりません: ${caseDir}`);
      process.exit(1);
    }

    console.log(`📦 アーカイブ作成: ${opts.case}`);
    const logPath = path.join(caseDir, 'archive.log');
    const logger = new Logger(logPath);

    const zipPath = await createCaseArchive(caseDir, opts.case, logger);
    if (zipPath) {
      console.log(`✅ ZIP作成完了: ${zipPath}`);
    } else {
      console.error('❌ ZIP作成に失敗しました');
      process.exit(1);
    }
  });

// ===== verify コマンド =====
program
  .command('verify')
  .description('ケースのファイル整合性を検証する')
  .requiredOption('--case <case_id>', '案件ID')
  .option('--output-dir <dir>', '出力ベースディレクトリ', DEFAULT_OUTPUT_DIR)
  .action(async (opts) => {
    const caseDir = path.resolve(opts.outputDir, opts.case);
    if (!fs.existsSync(caseDir)) {
      console.error(`❌ ケースディレクトリが見つかりません: ${caseDir}`);
      process.exit(1);
    }

    const manifest = loadManifest(caseDir);
    if (!manifest) {
      console.error('❌ manifest.json が見つかりません');
      process.exit(1);
    }

    console.log(`🔍 整合性検証: ${opts.case}`);
    const logPath = path.join(caseDir, 'verify.log');
    const logger = new Logger(logPath);

    const { valid, results } = await verifyHashes(caseDir, manifest.fileHashes, logger);

    results.forEach((r) => {
      const status = r.match ? '✅' : '❌';
      console.log(`${status} ${r.filePath}`);
      if (!r.match) {
        if (r.error) {
          console.log(`   エラー: ${r.error}`);
        } else {
          console.log(`   期待値: ${r.expected}`);
          console.log(`   実際値: ${r.actual}`);
        }
      }
    });

    console.log('');
    if (valid) {
      console.log('✅ 全ファイルの整合性が確認されました');
    } else {
      const failed = results.filter((r) => !r.match).length;
      console.log(`❌ ${failed}件のファイルで不一致が検出されました`);
      process.exit(1);
    }
  });

// ===== diff コマンド =====
program
  .command('diff')
  .description('2つのケースを比較して差分を確認する')
  .requiredOption('--case <case_id>', '新しい案件ID（比較対象）')
  .requiredOption('--against <case_id>', '古い案件ID（比較元）')
  .option('--output-dir <dir>', '出力ベースディレクトリ', DEFAULT_OUTPUT_DIR)
  .action((opts) => {
    const currentDir = path.resolve(opts.outputDir, opts.case);
    const previousDir = path.resolve(opts.outputDir, opts.against);

    if (!fs.existsSync(currentDir)) {
      console.error(`❌ ケースが見つかりません: ${opts.case}`);
      process.exit(1);
    }
    if (!fs.existsSync(previousDir)) {
      console.error(`❌ ケースが見つかりません: ${opts.against}`);
      process.exit(1);
    }

    console.log(`🔄 差分比較: ${opts.against} → ${opts.case}`);
    const diff = compareCases(currentDir, previousDir);

    if (!diff) {
      console.error('❌ 差分比較に失敗しました（manifest.jsonが読み込めない可能性）');
      process.exit(1);
    }

    // diff.md を現在のケースに保存
    const diffReportPath = writeDiffReport(currentDir, diff);
    console.log(`差分レポート保存: ${diffReportPath}`);

    console.log('');
    console.log(`変更点: ${diff.changes.length}件`);
    if (diff.deleted) console.log('⚠️  削除の可能性が検出されました');
    if (diff.locked) console.log('⚠️  鍵アカウント化の可能性が検出されました');

    diff.changes.forEach((c) => {
      console.log(`  [${c.type}] ${c.field}`);
      console.log(`    前: ${JSON.stringify(c.previous)}`);
      console.log(`    後: ${JSON.stringify(c.current)}`);
    });

    if (diff.changes.length === 0 && !diff.deleted && !diff.locked) {
      console.log('✅ 変更なし');
    }
  });

// ===== list コマンド =====
program
  .command('list')
  .description('保存済みケースの一覧を表示する')
  .option('--output-dir <dir>', '出力ベースディレクトリ', DEFAULT_OUTPUT_DIR)
  .action((opts) => {
    const baseDir = path.resolve(opts.outputDir);
    if (!fs.existsSync(baseDir)) {
      console.log('保存済みケースはありません');
      return;
    }

    const entries = fs.readdirSync(baseDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));

    if (entries.length === 0) {
      console.log('保存済みケースはありません');
      return;
    }

    console.log(`\n保存済みケース一覧 (${baseDir}):\n`);
    for (const entry of entries) {
      const caseDir = path.join(baseDir, entry.name);
      const manifest = loadManifest(caseDir);
      if (manifest) {
        const handle = manifest.targetAccountHandle ?? '不明';
        const postText = manifest.mainPostText
          ? manifest.mainPostText.slice(0, 60) + (manifest.mainPostText.length > 60 ? '…' : '')
          : '（本文不明）';
        console.log(`  ${entry.name}  @${handle}  "${postText}"`);
        console.log(`    取得日時: ${manifest.capturedAtLocal}`);
        console.log(`    URL: ${manifest.sourceUrl}`);
      } else {
        console.log(`  ${entry.name}  （manifest.json なし）`);
      }
      console.log('');
    }
  });

// ===== wayback-setup コマンド =====
program
  .command('wayback-setup')
  .description('Wayback Machine APIキーをmacOS Keychain に保存する')
  .action(async () => {
    console.log('');
    console.log('Wayback Machine APIキー設定');
    console.log('───────────────────────────────────');
    console.log('Internet Archive のAPIキーを入力してください。');
    console.log('取得先: https://archive.org/account/s3.php');
    console.log('');

    const status = keychainStatus();
    if (status.stored) {
      console.log('⚠️  既存のAPIキーが Keychain に保存されています。上書きします。');
      console.log('');
    }

    if (status.platform !== 'darwin') {
      console.log('⚠️  Keychain は macOS のみ対応です。');
      console.log('   代わりに環境変数を使用してください:');
      console.log('   export IA_ACCESS_KEY="your-access-key"');
      console.log('   export IA_SECRET_KEY="your-secret-key"');
      process.exit(0);
    }

    let accessKey: string;
    let secretKey: string;
    try {
      accessKey = await promptVisible('アクセスキー (S3 Access Key)');
      secretKey = await promptSecret('シークレットキー (S3 Secret Key)');
    } catch {
      console.error('\n❌ 入力がキャンセルされました');
      process.exit(1);
    }

    if (!accessKey || !secretKey) {
      console.error('❌ アクセスキーとシークレットキーの両方を入力してください');
      process.exit(1);
    }

    try {
      storeToKeychain(accessKey, secretKey);
      console.log('');
      console.log('✅ APIキーを macOS Keychain に保存しました');
      console.log('   サービス: t-evidence-vault');
      console.log('   今後 --wayback を指定するだけで自動的に使用されます');
    } catch (err) {
      console.error('❌ Keychain への保存に失敗しました:', err instanceof Error ? err.message : err);
      process.exit(1);
    }
  });

// ===== wayback-delete コマンド =====
program
  .command('wayback-delete')
  .description('Keychain に保存した Wayback Machine APIキーを削除する')
  .action(() => {
    const status = keychainStatus();
    if (!status.stored) {
      console.log('Keychain にAPIキーは保存されていません');
      return;
    }
    const deleted = deleteFromKeychain();
    if (deleted) {
      console.log('✅ Keychain からAPIキーを削除しました');
    } else {
      console.error('❌ 削除に失敗しました');
      process.exit(1);
    }
  });

// ===== wayback-status コマンド =====
program
  .command('wayback-status')
  .description('Wayback Machine APIキーの設定状況を確認する')
  .action(() => {
    console.log('');
    console.log('Wayback Machine APIキー設定状況');
    console.log('───────────────────────────────────');

    const creds = resolveWaybackCredentials();
    if (creds) {
      console.log(`✅ 認証情報あり（ソース: ${creds.source}）`);
      console.log(`   アクセスキー: ${creds.accessKey.slice(0, 4)}${'*'.repeat(Math.max(0, creds.accessKey.length - 4))}`);
    } else {
      console.log('❌ 認証情報なし');
      console.log('');
      console.log('設定方法（いずれか一つ）:');
      console.log('  1. Keychain に保存:');
      console.log('     npx tsx src/cli/index.ts wayback-setup');
      console.log('');
      console.log('  2. 環境変数:');
      console.log('     export IA_ACCESS_KEY="your-access-key"');
      console.log('     export IA_SECRET_KEY="your-secret-key"');
      console.log('');
      console.log('  3. 都度指定:');
      console.log('     --wayback-access-key "key" --wayback-secret-key "secret"');
    }
    console.log('');
  });

// ===== serve コマンド =====
program
  .command('serve')
  .description('母艦Webサーバーを起動して案件一覧をブラウザで確認する')
  .option('--port <port>', 'ポート番号', '3000')
  .option('--output-dir <dir>', '案件ベースディレクトリ', DEFAULT_OUTPUT_DIR)
  .option('--no-open', 'ブラウザを自動で開かない')
  .action(async (opts) => {
    await startServer({
      port: parseInt(opts.port, 10),
      casesBaseDir: opts.outputDir,
      open: opts.open,
    });
  });

program.parseAsync(process.argv).catch((err) => {
  console.error('致命的エラー:', err);
  process.exit(1);
});
