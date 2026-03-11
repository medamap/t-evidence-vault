/**
 * 提出用サマリーPDF生成モジュール
 *
 * manifest.json の内容を読み込み、A4縦のPDFを生成する。
 * Playwright の page.pdf() を使用するため追加依存なし。
 */

import { chromium } from 'playwright';
import type { ManifestSchema } from '../types/index.js';

export interface PdfArtifact {
  filename: string;     // submit ZIP 内での表示名
  description: string;  // 説明文
}

export async function generateSummaryPdf(
  manifest: ManifestSchema,
  outputPath: string,
  artifactList: PdfArtifact[],
): Promise<string> {
  const html = buildPdfHtml(manifest, artifactList);

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'domcontentloaded' });
    await page.pdf({
      path: outputPath,
      format: 'A4',
      printBackground: true,
      margin: { top: '18mm', bottom: '18mm', left: '20mm', right: '20mm' },
    });
  } finally {
    await browser.close();
  }

  return outputPath;
}

// ===== HTML テンプレート =====

function buildPdfHtml(manifest: ManifestSchema, artifactList: PdfArtifact[]): string {
  const wb = manifest.wayback;
  const at = manifest.archiveToday;

  const wbFreshnessLabel = !wb ? null
    : !wb.success ? (wb.error?.includes('拒否') || wb.error?.includes('blocked')
        ? '🚫 登録拒否（このサイトはWayback Machineへの登録が禁止されています）'
        : `❌ 登録失敗: ${wb.error ?? '不明'}`)
    : wb.freshness === 'fresh'  ? '✅ 新規スナップショット取得'
    : wb.freshness === 'recent' ? `⚠️ 既存スナップショット流用（${Math.round((wb.ageSeconds ?? 0) / 60)}分前のキャプチャ）`
    : wb.freshness === 'stale'  ? `⚠️ 古いスナップショット（${Math.round((wb.ageSeconds ?? 0) / 3600)}時間前のキャプチャ）`
    : '登録済み';

  const wbBoxClass = !wb ? '' : !wb.success ? 'wb-error'
    : wb.freshness === 'fresh' ? 'wb-fresh'
    : wb?.freshness === 'stale' ? 'wb-stale'
    : wb?.freshness === 'recent' ? 'wb-recent'
    : 'wb-fresh';

  const countsRows = [
    ['リプライ数', manifest.counts?.replies],
    ['リポスト数', manifest.counts?.reposts],
    ['いいね数',   manifest.counts?.likes],
    ['ブックマーク数', manifest.counts?.bookmarks],
    ['インプレッション数', manifest.counts?.views],
  ].filter(([, v]) => v != null)
   .map(([label, val]) => `<tr><td class="label">${label}</td><td>${formatNum(val as number | null)}</td></tr>`)
   .join('');

  const errorsSection = manifest.errors?.length
    ? `<div class="section">
        <div class="section-title">⚠️ エラー記録</div>
        <ul class="error-list">
          ${manifest.errors.map(e => `<li>[${e.stage}] ${esc(e.message)}</li>`).join('')}
        </ul>
      </div>`
    : '';

  const notesSection = manifest.notes
    ? `<div class="section">
        <div class="section-title">📝 備考・メモ</div>
        <div class="notes-box">${esc(manifest.notes)}</div>
      </div>`
    : '';

  const filesSection = artifactList.length
    ? artifactList.map(a => `
        <div class="file-item">
          <span class="file-name">${esc(a.filename)}</span>
          <span class="file-desc">${esc(a.description)}</span>
        </div>`).join('')
    : '<div style="color:#888;font-size:9pt">（ファイルリストなし）</div>';

  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: "Hiragino Sans", "Yu Gothic Medium", "Meiryo", "Noto Sans CJK JP", sans-serif;
      font-size: 10pt;
      color: #1a1a1a;
      line-height: 1.55;
    }
    .header-bar {
      border-bottom: 3px solid #007aff;
      padding-bottom: 14px;
      margin-bottom: 22px;
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
    }
    .header-title { font-size: 20pt; font-weight: 700; color: #007aff; }
    .header-sub   { font-size: 9pt; color: #888; text-align: right; line-height: 1.6; }
    .section { margin-bottom: 18px; page-break-inside: avoid; }
    .section-title {
      font-size: 11pt; font-weight: 700;
      border-left: 4px solid #007aff;
      padding-left: 8px;
      margin-bottom: 8px;
      color: #1a1a1a;
    }
    table.info { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
    table.info td { padding: 5px 8px; border-bottom: 1px solid #e8e8ec; vertical-align: top; }
    table.info td.label { color: #666; width: 150px; white-space: nowrap; }
    .post-box {
      border: 1px solid #c8c8d0;
      border-radius: 6px;
      padding: 12px 14px;
      background: #f8f8fb;
      white-space: pre-wrap;
      font-size: 10pt;
      line-height: 1.7;
      word-break: break-all;
    }
    .wb-box {
      border-radius: 6px;
      padding: 10px 14px;
      font-size: 9.5pt;
    }
    .wb-fresh  { background: #d1fae5; border: 1px solid #a7f3d0; }
    .wb-recent { background: #fef9c3; border: 1px solid #fde68a; }
    .wb-stale  { background: #fee2e2; border: 1px solid #fca5a5; }
    .wb-error  { background: #fee2e2; border: 1px solid #fca5a5; }
    .wb-none   { background: #f2f2f7; border: 1px solid #e5e5ea; color: #888; }
    .wb-url { font-size: 8.5pt; word-break: break-all; color: #1a56db; margin-top: 6px; }
    .notes-box {
      background: #fffbeb;
      border: 1px solid #fde68a;
      border-radius: 6px;
      padding: 10px 14px;
      white-space: pre-wrap;
      font-size: 9.5pt;
    }
    .file-item {
      padding: 4px 0;
      border-bottom: 1px solid #f0f0f0;
      display: flex;
      gap: 16px;
      font-size: 9pt;
    }
    .file-item:last-child { border-bottom: none; }
    .file-name { font-family: "SF Mono", Menlo, monospace; color: #2c2c2c; min-width: 200px; }
    .file-desc { color: #666; }
    .disclaimer-box {
      background: #f0f4ff;
      border: 1px solid #c7d4ff;
      border-radius: 6px;
      padding: 12px 14px;
      font-size: 9pt;
      line-height: 1.7;
    }
    .disclaimer-box strong { color: #1a3a8f; }
    .error-list { padding-left: 16px; font-size: 9pt; color: #c0392b; }
    .error-list li { margin-bottom: 4px; }
    footer {
      margin-top: 28px;
      padding-top: 12px;
      border-top: 1px solid #e5e5ea;
      font-size: 8pt;
      color: #888;
      display: flex;
      justify-content: space-between;
    }
    .status-ok  { color: #1a7f3c; font-weight: 700; }
    .status-err { color: #c0392b; font-weight: 700; }
  </style>
</head>
<body>

<!-- ヘッダー -->
<div class="header-bar">
  <div>
    <div class="header-title">証拠保全サマリー</div>
    <div style="font-size:9.5pt;color:#555;margin-top:2px">t-evidence-vault — X(Twitter)公開投稿 証拠保全記録</div>
  </div>
  <div class="header-sub">
    案件ID: ${esc(manifest.caseId)}<br>
    生成日時: ${new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })} (JST)
  </div>
</div>

<!-- 案件情報 -->
<div class="section">
  <div class="section-title">案件情報</div>
  <table class="info">
    <tr><td class="label">案件ID</td><td>${esc(manifest.caseId)}</td></tr>
    <tr><td class="label">取得日時（ローカル）</td><td>${esc(manifest.capturedAtLocal ?? '')}</td></tr>
    <tr><td class="label">取得日時（UTC）</td><td>${esc(manifest.capturedAtUtc ?? '')}</td></tr>
    <tr><td class="label">対象URL</td><td style="word-break:break-all">${esc(manifest.sourceUrl)}</td></tr>
    <tr><td class="label">保全結果</td>
        <td class="${manifest.errors?.length ? 'status-err' : 'status-ok'}">
          ${manifest.errors?.length ? `⚠️ エラーあり（${manifest.errors.length}件）` : '✅ 正常完了'}
        </td></tr>
    <tr><td class="label">ツールバージョン</td><td>t-evidence-vault v${esc(manifest.environment?.toolVersion ?? '—')}</td></tr>
  </table>
</div>

<!-- 対象アカウント -->
<div class="section">
  <div class="section-title">対象アカウント</div>
  <table class="info">
    <tr><td class="label">表示名</td><td>${esc(manifest.targetAccountDisplayName ?? '不明')}</td></tr>
    <tr><td class="label">アカウントID</td><td>${esc(manifest.targetAccountHandle ?? '不明')}</td></tr>
  </table>
</div>

<!-- 対象投稿 -->
<div class="section">
  <div class="section-title">対象投稿</div>
  <table class="info" style="margin-bottom:10px">
    <tr><td class="label">投稿日時</td><td>${esc(manifest.mainPostPostedAt ?? '不明')}</td></tr>
    ${countsRows}
  </table>
  <div class="post-box">${esc(manifest.mainPostText ?? '（本文を取得できませんでした）')}</div>
</div>

<!-- Wayback Machine -->
<div class="section">
  <div class="section-title">Wayback Machine (web.archive.org)</div>
  ${wb
    ? `<div class="wb-box ${wbBoxClass || 'wb-fresh'}">
        <strong>${wbFreshnessLabel}</strong>
        ${wb.archivedUrl ? `<div class="wb-url">アーカイブURL: ${esc(wb.archivedUrl)}</div>` : ''}
        ${wb.capturedAtIso ? `<div style="font-size:8.5pt;margin-top:4px;color:#555">スナップショット時刻: ${esc(wb.capturedAtIso)}</div>` : ''}
        ${wb.freshness === 'stale' || wb.freshness === 'recent'
          ? `<div style="font-size:8.5pt;margin-top:6px;color:#7a4a00">
              ※ このスナップショットは本ツールのキャプチャより前に存在したものが流用されています。
              証拠として使用する際は取得時刻の乖離にご注意ください。
            </div>`
          : ''}
      </div>`
    : `<div class="wb-box wb-none">Wayback Machine への登録なし</div>`
  }
</div>

<!-- archive.today -->
<div class="section">
  <div class="section-title">archive.today (archive.ph)</div>
  ${at
    ? at.success && at.archivedUrl
      ? `<div class="wb-box wb-fresh">
          <strong>✅ アーカイブ登録済み</strong>
          <div class="wb-url">アーカイブURL: ${esc(at.archivedUrl)}</div>
          ${at.capturedAtIso ? `<div style="font-size:8.5pt;margin-top:4px;color:#555">登録日時: ${esc(at.capturedAtIso)}</div>` : ''}
        </div>`
      : `<div class="wb-box wb-error">
          <strong>${at.error?.includes('Cloudflare') || at.error?.includes('拒否')
            ? '🚫 自動登録不可（Cloudflare保護）'
            : '❌ 登録失敗'}</strong>
          ${at.error ? `<div style="font-size:8.5pt;margin-top:4px;color:#555">${esc(at.error)}</div>` : ''}
        </div>`
    : `<div class="wb-box wb-none">archive.today への登録なし</div>`
  }
</div>

${notesSection}

<!-- ファイル一覧 -->
<div class="section">
  <div class="section-title">付属ファイル一覧</div>
  <div>${filesSection}</div>
</div>

<!-- HTMLアーカイブについての注意 -->
<div class="section">
  <div class="section-title">アーカイブHTMLファイルについての注意事項</div>
  <div class="disclaimer-box">
    <strong>本資料には2種類のHTMLアーカイブが含まれている場合があります。</strong><br><br>
    <strong>・ page_single_static.html（証拠提出用・推奨）</strong><br>
    JavaScript を完全に除去した静的スナップショットです。
    ブラウザで開いても表示内容は取得時点のまま変化しません。<br><br>
    <strong>・ page_single.html（参考用）</strong><br>
    オリジナルに近い見た目を保つため JavaScript を含んでいます。
    ローカル環境での閲覧時にページの一部が動的に変化する可能性があります。
    証拠としてではなく、内容確認の参考としてご利用ください。<br><br>
    スクリーンショット（PNG ファイル）が主要な証拠資料です。
    HTMLファイルは補助的な参照資料としてご活用ください。
  </div>
</div>

${errorsSection}

<!-- ハッシュ -->
<div class="section">
  <div class="section-title">ファイル整合性（SHA-256）</div>
  <div style="font-size:9.5pt;color:#555">
    各ファイルのSHA-256ハッシュ値は <strong>hashes.txt</strong>（04_技術情報/ 内）に記録されています。<br>
    ファイルが改ざんされていないことを検証する際は、このハッシュ値を照合してください。
  </div>
</div>

<footer>
  <span>t-evidence-vault v${esc(manifest.environment?.toolVersion ?? '—')} | Node.js ${esc(manifest.environment?.nodeVersion ?? '—')} | ${esc(manifest.environment?.platform ?? '')} ${esc(manifest.environment?.arch ?? '')}</span>
  <span>このドキュメントは自動生成されました | 案件ID: ${esc(manifest.caseId)}</span>
</footer>

</body>
</html>`;
}

function esc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatNum(n: number | null | undefined): string {
  if (n == null) return '不明';
  return n.toLocaleString('ja-JP');
}
