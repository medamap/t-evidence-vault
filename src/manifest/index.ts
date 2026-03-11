/**
 * マニフェスト生成モジュール
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { CaptureResult, ManifestSchema, EnvironmentInfo } from '../types/index.js';
import { Logger } from '../logging/index.js';

const SCHEMA_VERSION = '1.0.0';
const TOOL_VERSION = '0.1.0';

/**
 * 実行環境情報を収集する
 */
export function collectEnvironmentInfo(
  command: string,
  browserVersion: string | null
): EnvironmentInfo {
  // playwright のバージョンを package.json から取得
  let playwrightVersion = 'unknown';
  try {
    const pkgPath = new URL('../../package.json', import.meta.url);
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    playwrightVersion = pkg.dependencies?.playwright ?? 'unknown';
  } catch {
    // 無視
  }

  return {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    osVersion: `${os.type()} ${os.release()}`,
    playwrightVersion,
    browserVersion,
    toolVersion: TOOL_VERSION,
    capturedAt: new Date().toISOString(),
    command,
  };
}

/**
 * manifest.json を生成して書き出す
 */
export function writeManifest(
  caseDir: string,
  result: CaptureResult,
  logger: Logger
): string {
  // 内部ID から自動タグ生成（x-uid-XXXXXXXXX 形式）
  const internalId = result.mainPost?.internalId ?? null;
  const autoTags: string[] = internalId ? [`x-uid-${internalId}`] : [];

  const manifest: ManifestSchema = {
    schemaVersion: SCHEMA_VERSION,
    caseId: result.caseInfo.caseId,
    sourceUrl: result.caseInfo.sourceUrl,
    capturedAtLocal: result.capturedAtLocal,
    capturedAtUtc: result.capturedAtUtc,
    targetAccountDisplayName: result.mainPost?.displayName ?? null,
    targetAccountHandle: result.mainPost?.handle ?? null,
    targetAccountInternalId: internalId,
    mainPostText: result.mainPost?.text ?? null,
    // ISO8601 を優先（ソート可能）、なければ表示文字列にフォールバック
    mainPostPostedAt: result.mainPost?.postedAtIso ?? result.mainPost?.postedAt ?? null,
    counts: result.mainPost?.counts ?? {
      replies: null,
      reposts: null,
      likes: null,
      bookmarks: null,
      views: null,
    },
    tags: autoTags,
    threadId: null,
    monitor: null,
    outputFiles: result.artifacts,
    fileHashes: result.hashes,
    environment: result.environment,
    errors: result.errors,
    warnings: result.warnings,
    notes: result.caseInfo.notes ?? null,
    wayback: result.wayback ?? null,
  };

  const filePath = path.join(caseDir, 'manifest.json');
  fs.writeFileSync(filePath, JSON.stringify(manifest, null, 2), 'utf-8');
  logger.info(`manifest.json 書き出し完了: ${filePath}`);
  return filePath;
}

/**
 * manifest.json を読み込む
 */
export function loadManifest(caseDir: string): ManifestSchema | null {
  const filePath = path.join(caseDir, 'manifest.json');
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(content) as ManifestSchema;
  } catch {
    return null;
  }
}
