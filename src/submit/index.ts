/**
 * 提出用パッケージ生成モジュール
 *
 * submit_<caseId>.zip の構成:
 *   01_概要.pdf                   ← 証拠サマリーPDF（メイン提出書類）
 *   02_スクリーンショット/         ← PNG スクリーンショット群
 *   03_アーカイブHTML/             ← HTMLアーカイブ（静的版優先）
 *   04_技術情報/                   ← manifest.json, hashes.txt
 *   README.txt                    ← ファイルの見方（日本語）
 */

import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import type { ManifestSchema } from '../types/index.js';
import { generateSummaryPdf, type PdfArtifact } from './pdf.js';

export interface SubmitPackageResult {
  zipPath: string;
  pdfGenerated: boolean;
  fileCount: number;
}

/**
 * 提出用パッケージを生成する
 * @param caseDir  案件ディレクトリの絶対パス
 * @param caseId   案件ID
 * @returns        生成されたZIPファイルのパス
 */
export async function generateSubmitPackage(
  caseDir: string,
  caseId: string,
): Promise<SubmitPackageResult> {
  // manifest.json を読み込む
  const manifestPath = path.join(caseDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestSchema;

  // ===== 含めるファイルを収集 =====
  const screenshotDir = path.join(caseDir, 'screenshots');
  const screenshots = collectScreenshots(screenshotDir);

  const htmlFile = selectHtmlFile(caseDir);
  const hashesFile = fs.existsSync(path.join(caseDir, 'hashes.txt'))
    ? path.join(caseDir, 'hashes.txt') : null;

  // ===== PDFに渡すアーティファクトリスト =====
  const artifactList: PdfArtifact[] = [
    { filename: '01_概要.pdf', description: '証拠保全サマリー（本ファイル）' },
    ...screenshots.map(s => ({
      filename: `02_スクリーンショット/${path.basename(s)}`,
      description: screenshotDescription(path.basename(s)),
    })),
    ...(htmlFile ? [{
      filename: `03_アーカイブHTML/${path.basename(htmlFile)}`,
      description: path.basename(htmlFile).includes('static')
        ? 'HTMLアーカイブ — 静的版・証拠提出用（JS除去済み）'
        : 'HTMLアーカイブ — 動的版・参考用（JS含む）',
    }] : []),
    { filename: '04_技術情報/manifest.json', description: '案件メタデータ（機械可読）' },
    ...(hashesFile ? [{ filename: '04_技術情報/hashes.txt', description: 'SHA-256ハッシュ一覧（改ざん検証用）' }] : []),
    { filename: 'README.txt', description: 'ファイルの見方・注意事項' },
  ];

  // ===== 提出用PDFを生成 =====
  const pdfOutputPath = path.join(caseDir, '_submit_summary.pdf');
  let pdfGenerated = false;
  try {
    await generateSummaryPdf(manifest, pdfOutputPath, artifactList);
    pdfGenerated = true;
  } catch (err) {
    console.error('[submit] PDF生成失敗（ZIPは続行）:', err);
  }

  // ===== ZIPを生成 =====
  const zipPath = path.join(caseDir, `submit_${caseId}.zip`);
  const fileCount = await buildZip(zipPath, {
    pdfPath: pdfGenerated ? pdfOutputPath : null,
    screenshots,
    htmlFile,
    manifestPath,
    hashesFile,
    caseId,
    manifest,
  });

  // 一時PDFを削除
  if (pdfGenerated && fs.existsSync(pdfOutputPath)) {
    fs.unlinkSync(pdfOutputPath);
  }

  return { zipPath, pdfGenerated, fileCount };
}

// ===== 内部ヘルパー =====

function collectScreenshots(screenshotDir: string): string[] {
  if (!fs.existsSync(screenshotDir)) return [];
  return fs.readdirSync(screenshotDir)
    .filter(f => /\.(png|jpg|jpeg)$/i.test(f))
    .sort()
    .map(f => path.join(screenshotDir, f));
}

/**
 * HTMLアーカイブを優先順位で選択
 * 静的版（JS除去）> 動的版 > 通常のpage.html
 */
function selectHtmlFile(caseDir: string): string | null {
  const candidates = [
    'page_single_static.html',
    'page_single.html',
    'page.html',
  ];
  for (const name of candidates) {
    const p = path.join(caseDir, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function screenshotDescription(filename: string): string {
  if (filename.includes('001') || filename.includes('fullpage')) return 'ページ全体スクリーンショット';
  if (filename.includes('002') || filename.includes('target'))   return '対象投稿スクリーンショット';
  if (filename.includes('003') || filename.includes('thread'))   return 'スレッド文脈スクリーンショット';
  if (filename.includes('004') || filename.includes('profile'))  return 'プロフィールスクリーンショット';
  if (filename.includes('005') || filename.includes('reply'))    return '返信チェーンスクリーンショット';
  return 'スクリーンショット';
}

interface ZipInput {
  pdfPath: string | null;
  screenshots: string[];
  htmlFile: string | null;
  manifestPath: string;
  hashesFile: string | null;
  caseId: string;
  manifest: ManifestSchema;
}

function buildZip(zipPath: string, input: ZipInput): Promise<number> {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(zipPath);
    const archive = archiver('zip', { zlib: { level: 6 } });
    let fileCount = 0;

    output.on('close', () => resolve(fileCount));
    archive.on('error', reject);
    archive.pipe(output);

    // 01_概要.pdf
    if (input.pdfPath && fs.existsSync(input.pdfPath)) {
      archive.file(input.pdfPath, { name: '01_概要.pdf' });
      fileCount++;
    }

    // 02_スクリーンショット/
    for (const ss of input.screenshots) {
      archive.file(ss, { name: `02_スクリーンショット/${path.basename(ss)}` });
      fileCount++;
    }

    // 03_アーカイブHTML/
    if (input.htmlFile) {
      archive.file(input.htmlFile, { name: `03_アーカイブHTML/${path.basename(input.htmlFile)}` });
      fileCount++;
    }

    // 04_技術情報/
    archive.file(input.manifestPath, { name: '04_技術情報/manifest.json' });
    fileCount++;
    if (input.hashesFile) {
      archive.file(input.hashesFile, { name: '04_技術情報/hashes.txt' });
      fileCount++;
    }

    // README.txt
    archive.append(buildReadme(input.manifest, input.caseId), { name: 'README.txt' });
    fileCount++;

    archive.finalize();
  });
}

function buildReadme(manifest: ManifestSchema, caseId: string): string {
  const wb = manifest.wayback;
  const at = manifest.archiveToday;

  const wbLine = !wb ? 'Wayback Machine への登録なし'
    : !wb.success ? (wb.error?.includes('拒否') || wb.error?.includes('blocked')
        ? 'Wayback Machine 登録拒否（このサイトはポリシーによりアーカイブ不可）'
        : `Wayback Machine 登録失敗: ${wb.error ?? '不明'}`)
    : `Wayback Machine 登録済: ${wb.archivedUrl ?? ''}`;

  const atLine = !at ? 'archive.today への登録なし'
    : at.success && at.archivedUrl ? `archive.today 登録済: ${at.archivedUrl}`
    : `archive.today 登録失敗: ${at.error ?? '不明'}`;

  return [
    '================================================================',
    '  t-evidence-vault  証拠保全パッケージ',
    '================================================================',
    '',
    `案件ID     : ${caseId}`,
    `取得日時   : ${manifest.capturedAtLocal ?? ''} (ローカル)`,
    `           : ${manifest.capturedAtUtc ?? ''} (UTC)`,
    `対象URL    : ${manifest.sourceUrl}`,
    `アカウント : ${manifest.targetAccountDisplayName ?? '不明'} (${manifest.targetAccountHandle ?? ''})`,
    `Wayback    : ${wbLine}`,
    `archive.ph : ${atLine}`,
    '',
    '================================================================',
    '  ファイル構成',
    '================================================================',
    '',
    '01_概要.pdf',
    '  → 証拠保全の内容をまとめた主要提出書類。',
    '     この文書を中心に提出してください。',
    '',
    '02_スクリーンショット/',
    '  → 取得時点の画面を撮影したPNGファイル群。',
    '     001_fullpage.png        : ページ全体',
    '     002_target_post.png     : 対象投稿のクローズアップ',
    '     003_thread_context.png  : スレッド（会話の流れ）',
    '     004_profile.png         : 投稿者のプロフィールページ',
    '     005_reply_chain.png     : 返信チェーン',
    '',
    '03_アーカイブHTML/',
    '  → Webページを丸ごと保存したHTMLファイル。',
    '  ★ page_single_static.html : JavaScriptを除去した静的版。',
    '                               証拠提出用。開いても表示が変わりません。',
    '     page_single.html        : オリジナルに近い動的版（参考用）。',
    '                               開くと一部表示が変わる可能性があります。',
    '',
    '04_技術情報/',
    '  → 専門的・技術的な情報。必要に応じてご参照ください。',
    '     manifest.json  : 取得内容のメタデータ（機械可読）',
    '     hashes.txt     : 各ファイルのSHA-256ハッシュ値',
    '                      （ファイルが改ざんされていないことの証明に使用）',
    '',
    '================================================================',
    '  ハッシュ値による改ざん検証について',
    '================================================================',
    '',
    '04_技術情報/hashes.txt に記録されたSHA-256ハッシュ値を使って、',
    'ファイルが改ざんされていないことを検証できます。',
    '',
    '検証コマンド（macOS / Linux）:',
    '  shasum -a 256 <ファイル名>',
    '',
    '================================================================',
    `  このパッケージは t-evidence-vault v${manifest.environment?.toolVersion ?? '—'} で生成されました`,
    `  生成日時: ${new Date().toISOString()}`,
    '================================================================',
  ].join('\n');
}
