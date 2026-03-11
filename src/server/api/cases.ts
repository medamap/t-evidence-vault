/**
 * 案件一覧 / 案件詳細 / 削除 / メモ更新 / Wayback再登録 / 提出パッケージ生成 API
 *
 * GET    /api/cases                        → 案件一覧（manifest.json を集約・新着順）
 * GET    /api/cases/:caseId                → 案件詳細（manifest.json そのまま）
 * DELETE /api/cases/:caseId                → 案件ディレクトリを完全削除
 * POST   /api/cases/:caseId/open           → Finder / エクスプローラーで案件フォルダを開く
 * PATCH  /api/cases/:caseId/notes          → メモ（notes）を更新して manifest.json に保存
 * POST   /api/cases/:caseId/wayback        → Wayback Machine に登録（または再登録）して結果を保存
 * POST   /api/cases/:caseId/submit         → 提出用パッケージ（PDF+ZIP）を生成
 * GET    /api/cases/:caseId/submit/zip     → 生成済み提出ZIPをダウンロード
 */

import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ManifestSchema, MonitorConfig } from '../../types/index.js';
import { submitToWayback } from '../../wayback/index.js';
import { resolveWaybackCredentials } from '../../wayback/keystore.js';
import { submitToArchiveToday } from '../../archivetoday/index.js';
import { Logger } from '../../logging/index.js';
import { generateSubmitPackage } from '../../submit/index.js';
import {
  runDiffCheck,
  loadMonitorLog,
  defaultMonitorConfig,
  calcNextCheckAt,
} from '../../monitor/index.js';

export function createCasesRouter(getCasesBaseDir: () => string) {
  const app = new Hono();

  // ===== 案件一覧 =====
  app.get('/', (c) => {
    const casesBaseDir = getCasesBaseDir();
    const cases = loadAllCases(casesBaseDir);
    return c.json({ cases, total: cases.length });
  });

  // ===== 案件詳細 =====
  app.get('/:caseId', (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    const manifest = loadManifest(casesBaseDir, caseId);
    if (!manifest) return c.json({ error: 'Case not found' }, 404);
    return c.json(manifest);
  });

  // ===== 案件削除 =====
  app.delete('/:caseId', (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    const caseDir = path.join(casesBaseDir, caseId);
    if (!fs.existsSync(caseDir)) return c.json({ error: 'Case not found' }, 404);
    if (!fs.statSync(caseDir).isDirectory()) return c.json({ error: 'Not a directory' }, 400);

    try {
      fs.rmSync(caseDir, { recursive: true, force: true });
      return c.json({ success: true, caseId, message: `${caseId} を削除しました` });
    } catch (err) {
      return c.json({ error: `削除失敗: ${String(err)}` }, 500);
    }
  });

  // ===== フォルダを Finder / エクスプローラーで開く =====
  app.post('/:caseId/open', (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    const caseDir = path.resolve(casesBaseDir, caseId);
    if (!fs.existsSync(caseDir)) return c.json({ error: 'Case not found' }, 404);

    openPath(caseDir);
    return c.json({ success: true, path: caseDir });
  });

  // ===== メモ更新 =====
  app.patch('/:caseId/notes', async (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    let body: { notes?: string };
    try {
      body = await c.req.json() as { notes?: string };
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const notes = typeof body.notes === 'string' ? body.notes.trim() || null : null;

    const manifestPath = path.join(casesBaseDir, caseId, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return c.json({ error: 'Case not found' }, 404);

    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestSchema;
      manifest.notes = notes;
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
      return c.json({ success: true, caseId, notes });
    } catch (err) {
      return c.json({ error: `保存失敗: ${String(err)}` }, 500);
    }
  });

  // ===== Wayback Machine 登録 / 再登録 =====
  // ※ Wayback のポーリングは最大2分かかる。フロントは長めのタイムアウトで待つ。
  app.post('/:caseId/wayback', async (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    const manifestPath = path.join(casesBaseDir, caseId, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return c.json({ error: 'Case not found' }, 404);

    // 認証情報を解決（CLI引数なし → 環境変数 → Keychain）
    const creds = resolveWaybackCredentials();
    if (!creds) {
      return c.json({
        error: 'Wayback Machine のAPIキーが設定されていません。\n' +
               '  npx tsx src/cli/index.ts wayback-setup  で登録するか、\n' +
               '  環境変数 IA_ACCESS_KEY / IA_SECRET_KEY を設定してください。',
      }, 400);
    }

    let manifest: ManifestSchema;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestSchema;
    } catch {
      return c.json({ error: 'manifest.json の読み込みに失敗' }, 500);
    }

    const logPath = path.join(casesBaseDir, caseId, 'run.log');
    const logger = new Logger(logPath);

    const referenceMs = Date.now();
    const result = await submitToWayback(manifest.sourceUrl, logger, creds, referenceMs);

    // manifest.json を更新
    manifest.wayback = result;
    try {
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
    } catch {
      // 書き込み失敗は警告扱い（結果は返す）
    }

    return c.json({ success: result.success, wayback: result });
  });

  // ===== archive.today 登録 =====
  app.post('/:caseId/archivetoday', async (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    const manifestPath = path.join(casesBaseDir, caseId, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return c.json({ error: 'Case not found' }, 404);

    let manifest: ManifestSchema;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestSchema;
    } catch {
      return c.json({ error: 'manifest.json の読み込みに失敗' }, 500);
    }

    const logPath = path.join(casesBaseDir, caseId, 'run.log');
    const logger = new Logger(logPath);

    const result = await submitToArchiveToday(manifest.sourceUrl, logger);

    // manifest.json を更新
    manifest.archiveToday = result;
    try {
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
    } catch {
      // 書き込み失敗は警告扱い
    }

    return c.json({ success: result.success, archiveToday: result });
  });

  // ===== archive.today 手動URL登録 =====
  // 自動登録が失敗した場合、ユーザーが手動で取得したアーカイブURLを記録する
  app.post('/:caseId/archivetoday/manual', async (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    let body: { archivedUrl?: string };
    try {
      body = await c.req.json() as typeof body;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const { archivedUrl } = body;
    if (!archivedUrl || typeof archivedUrl !== 'string' || !archivedUrl.startsWith('http')) {
      return c.json({ error: 'archivedUrl は有効なURLである必要があります' }, 400);
    }

    const manifestPath = path.join(casesBaseDir, caseId, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return c.json({ error: 'Case not found' }, 404);

    let manifest: ManifestSchema;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestSchema;
    } catch {
      return c.json({ error: 'manifest.json の読み込みに失敗' }, 500);
    }

    manifest.archiveToday = {
      submittedUrl: manifest.sourceUrl,
      archivedUrl,
      capturedAtIso: new Date().toISOString(),
      success: true,
    };

    try {
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
    } catch (err) {
      return c.json({ error: `保存失敗: ${String(err)}` }, 500);
    }

    return c.json({ success: true, archiveToday: manifest.archiveToday });
  });

  // ===== スレッド割り当て（追加・変更・解除）=====
  app.patch('/:caseId/thread', async (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    let body: { threadId?: string | null };
    try {
      body = await c.req.json() as typeof body;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    // null / undefined → 未分類に戻す、文字列 → そのスレッドに割り当て
    const threadId = (body.threadId == null || body.threadId === '')
      ? null
      : String(body.threadId).trim() || null;

    const manifestPath = path.join(casesBaseDir, caseId, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return c.json({ error: 'Case not found' }, 404);

    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestSchema;
      manifest.threadId = threadId;
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
      return c.json({ success: true, caseId, threadId });
    } catch (err) {
      return c.json({ error: `保存失敗: ${String(err)}` }, 500);
    }
  });

  // ===== タグ更新 =====
  app.patch('/:caseId/tags', async (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    let body: { tags?: string[] };
    try {
      body = await c.req.json() as typeof body;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    if (!Array.isArray(body.tags)) return c.json({ error: 'tags は配列である必要があります' }, 400);

    // タグのサニタイズ（空文字除去・最大50文字・最大20件）
    const tags = body.tags
      .map((t) => String(t).trim().slice(0, 50))
      .filter((t) => t.length > 0)
      .slice(0, 20);

    const manifestPath = path.join(casesBaseDir, caseId, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return c.json({ error: 'Case not found' }, 404);

    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestSchema;
      // 自動タグ（x-uid-xxx）はユーザーが削除しても復元する
      const autoTags = (manifest.tags ?? []).filter((t) => t.startsWith('x-uid-'));
      const manualTags = tags.filter((t) => !t.startsWith('x-uid-'));
      manifest.tags = [...autoTags, ...manualTags];
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
      return c.json({ success: true, caseId, tags: manifest.tags });
    } catch (err) {
      return c.json({ error: `保存失敗: ${String(err)}` }, 500);
    }
  });

  // ===== 差分チェック（今すぐチェック）=====
  // ※ Playwright を起動するので 10〜30秒かかる場合がある
  app.post('/:caseId/check', async (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    const caseDir = path.join(casesBaseDir, caseId);
    if (!fs.existsSync(caseDir)) return c.json({ error: 'Case not found' }, 404);

    try {
      const check = await runDiffCheck(caseId, casesBaseDir);
      const log = loadMonitorLog(caseDir, caseId, '');
      return c.json({ success: true, check, log });
    } catch (err) {
      return c.json({ error: `チェック失敗: ${String(err)}` }, 500);
    }
  });

  // ===== 監視ログ取得 =====
  app.get('/:caseId/monitor', (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    const caseDir = path.join(casesBaseDir, caseId);
    if (!fs.existsSync(caseDir)) return c.json({ error: 'Case not found' }, 404);

    const manifest = loadManifest(casesBaseDir, caseId);
    const log = loadMonitorLog(caseDir, caseId, manifest?.sourceUrl ?? '');
    return c.json({ monitor: manifest?.monitor ?? null, log });
  });

  // ===== 監視設定更新（ON/OFF・間隔・終了条件）=====
  app.patch('/:caseId/monitor', async (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    let body: Partial<MonitorConfig>;
    try {
      body = await c.req.json() as Partial<MonitorConfig>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const manifestPath = path.join(casesBaseDir, caseId, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return c.json({ error: 'Case not found' }, 404);

    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestSchema;

      if (body.enabled === true && !manifest.monitor) {
        // 初回有効化 → デフォルト設定を作成
        manifest.monitor = defaultMonitorConfig();
      } else if (manifest.monitor) {
        // 既存設定を部分更新
        if (typeof body.enabled === 'boolean') manifest.monitor.enabled = body.enabled;
        if (body.interval) manifest.monitor.interval = body.interval;
        if (body.endCondition) manifest.monitor.endCondition = body.endCondition;
        if (body.endAfterDays !== undefined) manifest.monitor.endAfterDays = body.endAfterDays;

        // enabled が ON になった場合は startedAt をリセット
        if (body.enabled === true && !manifest.monitor.startedAt) {
          manifest.monitor.startedAt = new Date().toISOString();
        }
        // 次回チェック日時を再計算
        if (manifest.monitor.enabled) {
          const base = manifest.monitor.lastChecked ?? new Date().toISOString();
          manifest.monitor.nextCheckAt = calcNextCheckAt(base, manifest.monitor.interval);
        } else {
          manifest.monitor.nextCheckAt = null;
        }
      } else if (body.enabled === false) {
        // monitor が null のまま false にしてもOK（ノーオプ）
        return c.json({ success: true, monitor: null });
      }

      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
      return c.json({ success: true, monitor: manifest.monitor });
    } catch (err) {
      return c.json({ error: `保存失敗: ${String(err)}` }, 500);
    }
  });

  // ===== 提出パッケージ生成 =====
  // PDF生成（Playwright）+ ZIP作成。完了まで数秒〜30秒程度かかる。
  app.post('/:caseId/submit', async (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    const caseDir = path.join(casesBaseDir, caseId);
    if (!fs.existsSync(caseDir)) return c.json({ error: 'Case not found' }, 404);

    try {
      const result = await generateSubmitPackage(caseDir, caseId);
      return c.json({
        success: true,
        caseId,
        pdfGenerated: result.pdfGenerated,
        fileCount: result.fileCount,
        zipFilename: `submit_${caseId}.zip`,
        downloadUrl: `/api/cases/${encodeURIComponent(caseId)}/submit/zip`,
      });
    } catch (err) {
      return c.json({ error: `提出パッケージ生成失敗: ${String(err)}` }, 500);
    }
  });

  // ===== 提出ZIPダウンロード =====
  app.get('/:caseId/submit/zip', (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { caseId } = c.req.param();
    if (!isValidCaseId(caseId)) return c.json({ error: 'Invalid caseId' }, 400);

    const zipPath = path.join(casesBaseDir, caseId, `submit_${caseId}.zip`);
    if (!fs.existsSync(zipPath)) {
      return c.json({ error: '提出ZIPが見つかりません。先に生成してください。' }, 404);
    }

    const fileData = fs.readFileSync(zipPath);
    return c.body(fileData as unknown as ReadableStream, 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="submit_${caseId}.zip"`,
      'Content-Length': String(fileData.length),
    });
  });

  return app;
}

// ===== 内部ヘルパー =====

function isValidCaseId(caseId: string): boolean {
  return /^[a-zA-Z0-9_\-]+$/.test(caseId) && caseId.length <= 128;
}

function loadAllCases(casesBaseDir: string): ManifestSchema[] {
  if (!fs.existsSync(casesBaseDir)) return [];

  const entries = fs.readdirSync(casesBaseDir, { withFileTypes: true });
  const manifests: ManifestSchema[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifest = loadManifest(casesBaseDir, entry.name);
    if (manifest) manifests.push(manifest);
  }

  manifests.sort((a, b) => {
    const ta = a.capturedAtUtc ?? '';
    const tb = b.capturedAtUtc ?? '';
    return tb.localeCompare(ta);
  });

  return manifests;
}

function loadManifest(casesBaseDir: string, caseId: string): ManifestSchema | null {
  const manifestPath = path.join(casesBaseDir, caseId, 'manifest.json');
  try {
    const content = fs.readFileSync(manifestPath, 'utf-8');
    return JSON.parse(content) as ManifestSchema;
  } catch {
    return null;
  }
}

function openPath(p: string): void {
  const cmd = process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'explorer'
    : 'xdg-open';
  spawn(cmd, [p], { detached: true, stdio: 'ignore' }).unref();
}
