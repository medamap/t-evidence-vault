/**
 * 証拠保全キャプチャ API（SSE ストリーミング対応）
 *
 * POST /api/capture            → キャプチャ開始、captureId を返す
 * GET  /api/capture/:id/stream → SSE で進捗をストリーミング
 */

import { Hono } from 'hono';
import crypto from 'node:crypto';
import { runCapture } from '../../capture/index.js';

interface CaptureSession {
  events: Array<{ type: string; data: object }>;
  status: 'running' | 'done' | 'error';
  listeners: Set<(type: string, data: object) => void>;
}

// 実行中セッションをメモリ管理（最大10分で自動削除）
const sessions = new Map<string, CaptureSession>();

function createSession(id: string): CaptureSession {
  const session: CaptureSession = {
    events: [],
    status: 'running',
    listeners: new Set(),
  };
  sessions.set(id, session);
  setTimeout(() => sessions.delete(id), 10 * 60 * 1000);
  return session;
}

function emitEvent(session: CaptureSession, type: string, data: object): void {
  session.events.push({ type, data });
  if (type === 'done' || type === 'error') {
    session.status = type as 'done' | 'error';
  }
  for (const listener of session.listeners) {
    try { listener(type, data); } catch { /* クライアント切断済み */ }
  }
}

export function createCaptureRouter(getCasesBaseDir: () => string) {
  const app = new Hono();

  // ===== キャプチャ開始 =====
  app.post('/', async (c) => {
    const casesBaseDir = getCasesBaseDir();
    let body: { url?: string; caseId?: string; notes?: string; singleFile?: boolean };
    try {
      body = await c.req.json() as typeof body;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const { url, caseId, notes, singleFile = true } = body;
    if (!url || typeof url !== 'string') {
      return c.json({ error: 'url は必須です' }, 400);
    }

    const captureId = crypto.randomUUID();
    const session = createSession(captureId);

    // 非同期でキャプチャ開始（await しない — SSE で進捗を流す）
    void runCapture({
      url,
      caseId,
      notes,
      outputBaseDir: casesBaseDir,
      headless: true,
      singleFile,
      onProgress: (event) => emitEvent(session, 'progress', event),
    }).then((result) => {
      emitEvent(session, 'done', {
        success: result.success || result.partialSuccess,
        caseId: result.caseInfo.caseId,
        errors: result.errors,
        warnings: result.warnings,
      });
    }).catch((err: unknown) => {
      emitEvent(session, 'error', {
        success: false,
        message: err instanceof Error ? err.message : String(err),
      });
    });

    return c.json({ captureId });
  });

  // ===== SSE 進捗ストリーム =====
  app.get('/:captureId/stream', (c) => {
    const { captureId } = c.req.param();
    const session = sessions.get(captureId);
    if (!session) return c.json({ error: 'セッションが見つかりません' }, 404);

    const encoder = new TextEncoder();
    const sseChunk = (type: string, data: object): Uint8Array =>
      encoder.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);

    const readableStream = new ReadableStream({
      start(controller) {
        // バッファ済みイベントを先送信（ページリロード・再接続対応）
        for (const { type, data } of session.events) {
          controller.enqueue(sseChunk(type, data));
        }
        // すでに完了済みならそのまま閉じる
        if (session.status !== 'running') {
          controller.close();
          return;
        }
        // 新規イベントのリスナー登録
        const listener = (type: string, data: object) => {
          try {
            controller.enqueue(sseChunk(type, data));
            if (type === 'done' || type === 'error') controller.close();
          } catch {
            session.listeners.delete(listener);
          }
        };
        session.listeners.add(listener);
      },
    });

    return c.body(readableStream as unknown as ReadableStream, 200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
  });

  return app;
}
