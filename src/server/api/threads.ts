/**
 * スレッド API
 *
 * GET    /api/threads                → スレッド一覧（案件数付き）
 * POST   /api/threads                → スレッド新規作成
 * PATCH  /api/threads/:threadId      → スレッド名変更
 * DELETE /api/threads/:threadId      → スレッド削除（案件は未分類に戻す）
 */

import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import type { ManifestSchema } from '../../types/index.js';
import {
  loadThreads,
  createThread,
  updateThread,
  removeThread,
} from '../../threads/index.js';

export function createThreadsRouter(getCasesBaseDir: () => string) {
  const app = new Hono();

  // ===== スレッド一覧（案件数付き）=====
  app.get('/', (c) => {
    const casesBaseDir = getCasesBaseDir();
    const threads = loadThreads(casesBaseDir);

    // 案件ごとのスレッド件数を集計
    const counts: Record<string, number> = {};
    if (fs.existsSync(casesBaseDir)) {
      for (const entry of fs.readdirSync(casesBaseDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const manifestPath = path.join(casesBaseDir, entry.name, 'manifest.json');
        try {
          const manifest = JSON.parse(
            fs.readFileSync(manifestPath, 'utf-8'),
          ) as ManifestSchema;
          if (manifest.threadId) {
            counts[manifest.threadId] = (counts[manifest.threadId] ?? 0) + 1;
          }
        } catch { /* skip */ }
      }
    }

    const result = threads.map((t) => ({ ...t, caseCount: counts[t.id] ?? 0 }));
    return c.json({ threads: result });
  });

  // ===== スレッド新規作成 =====
  app.post('/', async (c) => {
    const casesBaseDir = getCasesBaseDir();
    let body: { name?: string };
    try {
      body = await c.req.json() as typeof body;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const name = body.name?.trim();
    if (!name) return c.json({ error: 'name は必須です' }, 400);
    if (name.length > 100) return c.json({ error: 'name は100文字以内です' }, 400);

    const thread = createThread(casesBaseDir, name);
    return c.json({ success: true, thread });
  });

  // ===== スレッド名変更 =====
  app.patch('/:threadId', async (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { threadId } = c.req.param();

    let body: { name?: string };
    try {
      body = await c.req.json() as typeof body;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const name = body.name?.trim();
    if (!name) return c.json({ error: 'name は必須です' }, 400);
    if (name.length > 100) return c.json({ error: 'name は100文字以内です' }, 400);

    const thread = updateThread(casesBaseDir, threadId, name);
    if (!thread) return c.json({ error: 'Thread not found' }, 404);

    return c.json({ success: true, thread });
  });

  // ===== スレッド削除（案件は未分類に戻す）=====
  app.delete('/:threadId', (c) => {
    const casesBaseDir = getCasesBaseDir();
    const { threadId } = c.req.param();

    // このスレッドに紐づく全案件の threadId を null にリセット
    if (fs.existsSync(casesBaseDir)) {
      for (const entry of fs.readdirSync(casesBaseDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const manifestPath = path.join(casesBaseDir, entry.name, 'manifest.json');
        try {
          const manifest = JSON.parse(
            fs.readFileSync(manifestPath, 'utf-8'),
          ) as ManifestSchema;
          if (manifest.threadId === threadId) {
            manifest.threadId = null;
            fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
          }
        } catch { /* skip */ }
      }
    }

    const removed = removeThread(casesBaseDir, threadId);
    if (!removed) return c.json({ error: 'Thread not found' }, 404);

    return c.json({ success: true, threadId });
  });

  return app;
}
