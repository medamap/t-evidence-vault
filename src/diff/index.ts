/**
 * 差分比較モジュール（スタブ）
 * 将来的な差分監視機能のために設計を確保する
 *
 * TODO (優先度B):
 * - 同一URLの再取得と比較
 * - 削除検知
 * - 鍵アカウント化検知
 * - 表示名変更検知
 * - 投稿本文変更検知
 * - カウント変化記録
 * - diff.md の自動生成
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ManifestSchema, DiffResult, DiffChange } from '../types/index.js';
import { loadManifest } from '../manifest/index.js';

/**
 * 2つのケースを比較してDiffResultを返す
 */
export function compareCases(
  currentCaseDir: string,
  previousCaseDir: string
): DiffResult | null {
  const current = loadManifest(currentCaseDir);
  const previous = loadManifest(previousCaseDir);

  if (!current || !previous) return null;

  const changes: DiffChange[] = [];

  // 投稿本文の比較
  if (current.mainPostText !== previous.mainPostText) {
    changes.push({
      field: 'mainPostText',
      previous: previous.mainPostText,
      current: current.mainPostText,
      type: previous.mainPostText === null ? 'added' :
            current.mainPostText === null ? 'removed' : 'modified',
    });
  }

  // 表示名の比較
  if (current.targetAccountDisplayName !== previous.targetAccountDisplayName) {
    changes.push({
      field: 'targetAccountDisplayName',
      previous: previous.targetAccountDisplayName,
      current: current.targetAccountDisplayName,
      type: 'modified',
    });
  }

  // カウント類の比較
  const countFields: (keyof ManifestSchema['counts'])[] = [
    'replies', 'reposts', 'likes', 'bookmarks', 'views',
  ];
  for (const field of countFields) {
    if (current.counts[field] !== previous.counts[field]) {
      changes.push({
        field: `counts.${field}`,
        previous: previous.counts[field],
        current: current.counts[field],
        type: 'modified',
      });
    }
  }

  // 削除検知（エラーに "deleted" や "not found" が含まれる場合）
  const deleted = current.errors.some((e) =>
    e.message.toLowerCase().includes('deleted') ||
    e.message.toLowerCase().includes('not found') ||
    e.message.toLowerCase().includes('404')
  );

  // 鍵アカウント化検知
  const locked = current.errors.some((e) =>
    e.message.toLowerCase().includes('protected') ||
    e.message.toLowerCase().includes('locked') ||
    e.message.toLowerCase().includes('鍵')
  );

  return {
    caseId: current.caseId,
    againstCaseId: previous.caseId,
    diffGeneratedAt: new Date().toISOString(),
    changes,
    deleted,
    locked,
  };
}

/**
 * diff.md を生成する
 */
export function writeDiffReport(
  outputDir: string,
  diff: DiffResult
): string {
  const filePath = path.join(outputDir, 'diff.md');
  const lines: string[] = [
    '# 差分レポート',
    '',
    `| 項目 | 内容 |`,
    `| ---- | ---- |`,
    `| 比較元ケースID | ${diff.againstCaseId} |`,
    `| 最新ケースID | ${diff.caseId} |`,
    `| 生成日時 | ${diff.diffGeneratedAt} |`,
    `| 削除検知 | ${diff.deleted ? '⚠️ 削除の可能性' : 'なし'} |`,
    `| 鍵化検知 | ${diff.locked ? '⚠️ 鍵アカウント化の可能性' : 'なし'} |`,
    '',
    '## 変更点',
    '',
  ];

  if (diff.changes.length === 0) {
    lines.push('変更なし');
  } else {
    diff.changes.forEach((c) => {
      lines.push(`### ${c.field}`);
      lines.push('');
      lines.push(`- **変更種別:** ${c.type}`);
      lines.push(`- **変更前:** \`${JSON.stringify(c.previous)}\``);
      lines.push(`- **変更後:** \`${JSON.stringify(c.current)}\``);
      lines.push('');
    });
  }

  fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf-8');
  return filePath;
}
