/**
 * 母艦 Web サーバー（Hono）
 *
 * 起動: npx tsx src/cli/index.ts serve
 * →   http://localhost:3000 を自動で開く
 *
 * エンドポイント:
 *   GET    /                      → 案件一覧画面（index.html）
 *   GET    /api/cases             → 案件一覧JSON
 *   GET    /api/cases/:caseId     → 案件詳細JSON
 *   DELETE /api/cases/:caseId     → 案件削除
 *   POST   /api/cases/:caseId/open → Finderで開く
 *   GET    /health                → ヘルスチェック
 *   GET    /api/config            → 現在の設定を返す
 *   PATCH  /api/config            → エビデンスフォルダを変更・永続化
 *   POST   /api/config/pick-dir   → macOS フォルダピッカー（osascript）
 */

import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { spawn, exec } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { createCasesRouter } from './api/cases.js';
import { createCaptureRouter } from './api/capture.js';
import { createThreadsRouter } from './api/threads.js';
import { startScheduler } from './scheduler.js';
import { loadVaultConfig, saveVaultConfig, vaultConfig } from '../config/index.js';

const execAsync = promisify(exec);

// ESM での __dirname 相当
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

export interface ServerOptions {
  port?: number;
  casesBaseDir?: string;
  open?: boolean;
}

export async function startServer(options: ServerOptions = {}): Promise<void> {
  const {
    port = 3000,
    casesBaseDir = 'cases',
    open = true,
  } = options;

  // casesBaseDir を絶対パスに解決（CWD相対で）→ 設定ファイルで上書き可能
  const absoluteCasesDir = path.resolve(casesBaseDir);
  loadVaultConfig(absoluteCasesDir);

  // ゲッター：常に最新の casesBaseDir を返す（設定変更後も有効）
  const getCasesBaseDir = () => vaultConfig.casesBaseDir;

  const app = new Hono();

  // ===== ヘルスチェック =====
  app.get('/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));

  // ===== 案件 API =====
  app.route('/api/cases', createCasesRouter(getCasesBaseDir));

  // ===== キャプチャ API（SSE）=====
  app.route('/api/capture', createCaptureRouter(getCasesBaseDir));

  // ===== スレッド API =====
  app.route('/api/threads', createThreadsRouter(getCasesBaseDir));

  // ===== 設定 API =====
  app.get('/api/config', (c) =>
    c.json({ casesBaseDir: vaultConfig.casesBaseDir }),
  );

  app.patch('/api/config', async (c) => {
    let body: { casesBaseDir?: string };
    try {
      body = await c.req.json() as typeof body;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const newDir = body.casesBaseDir;
    if (typeof newDir !== 'string' || !newDir.trim()) {
      return c.json({ error: 'casesBaseDir は文字列が必要です' }, 400);
    }

    vaultConfig.casesBaseDir = path.resolve(newDir.trim());
    saveVaultConfig();
    console.log(`[config] エビデンスフォルダを変更: ${vaultConfig.casesBaseDir}`);
    return c.json({ success: true, casesBaseDir: vaultConfig.casesBaseDir });
  });

  // ===== フォルダピッカー（macOS 専用・osascript）=====
  app.post('/api/config/pick-dir', async (c) => {
    if (process.platform !== 'darwin') {
      return c.json({ error: 'フォルダピッカーは macOS のみ対応しています' }, 400);
    }
    try {
      const { stdout } = await execAsync(
        `osascript -e 'POSIX path of (choose folder with prompt "エビデンスフォルダを選択してください")'`,
        { timeout: 60_000 },
      );
      const selected = stdout.trim();
      if (!selected) return c.json({ error: 'フォルダが選択されませんでした' }, 400);
      return c.json({ success: true, path: selected });
    } catch {
      // ユーザーがキャンセルした場合も含む（exit code 1）
      return c.json({ cancelled: true });
    }
  });

  // ===== フロントエンド HTML =====
  app.get('/', (c) => {
    const htmlPath = path.join(PUBLIC_DIR, 'index.html');
    try {
      const html = fs.readFileSync(htmlPath, 'utf-8');
      return c.html(html);
    } catch {
      return c.text('index.html が見つかりません。ビルドが必要かもしれません。', 500);
    }
  });

  // ===== サーバー起動 =====
  serve({ fetch: app.fetch, port }, (info) => {
    const url = `http://localhost:${info.port}`;
    console.log(`\n🗄️  t-evidence-vault 母艦サーバー起動`);
    console.log(`   URL: ${url}`);
    console.log(`   案件ディレクトリ: ${absoluteCasesDir}`);
    console.log(`   終了: Ctrl+C\n`);

    if (open) {
      openBrowser(url);
    }

    // 差分監視スケジューラー起動
    startScheduler(getCasesBaseDir);
  });
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'start'
    : 'xdg-open';
  spawn(cmd, [url], { detached: true, stdio: 'ignore' }).unref();
}
