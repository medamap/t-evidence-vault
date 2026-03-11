/**
 * ハッシュモジュール
 * SHA-256によるファイル整合性検証
 */

import { createHash } from 'node:crypto';
import { createReadStream, writeFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { HashRecord } from '../types/index.js';
import { Logger } from '../logging/index.js';

/**
 * ファイルのSHA-256を計算する
 */
export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/**
 * 文字列のSHA-256を計算する
 */
export function computeStringSha256(content: string): string {
  return createHash('sha256').update(content, 'utf-8').digest('hex');
}

/**
 * ディレクトリ内の全ファイルのSHA-256を計算する
 */
export async function computeDirectoryHashes(
  caseDir: string,
  logger: Logger
): Promise<HashRecord[]> {
  logger.info('ハッシュ計算開始');
  const records: HashRecord[] = [];

  const collectFiles = (dir: string): string[] => {
    const entries = readdirSync(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // archive/ ディレクトリ内のZIPはこの段階では除外（後で追加）
        if (entry.name !== 'archive') {
          files.push(...collectFiles(fullPath));
        }
      } else if (entry.isFile()) {
        // hashes.txt 自体は除外（自己参照を避ける）
        if (entry.name !== 'hashes.txt') {
          files.push(fullPath);
        }
      }
    }
    return files;
  };

  const allFiles = collectFiles(caseDir);

  for (const filePath of allFiles) {
    try {
      const sha256 = await computeFileSha256(filePath);
      const relativePath = path.relative(caseDir, filePath);
      records.push({ filePath: relativePath, sha256 });
      logger.debug(`ハッシュ計算: ${relativePath} = ${sha256}`);
    } catch (err) {
      logger.warn(`ハッシュ計算失敗 (${filePath}): ${err}`);
    }
  }

  logger.info(`ハッシュ計算完了: ${records.length}件`);
  return records;
}

/**
 * hashes.txt を書き出す
 */
export function writeHashesFile(
  caseDir: string,
  records: HashRecord[],
  logger: Logger
): string {
  const filePath = path.join(caseDir, 'hashes.txt');
  const lines = [
    '# SHA-256 Hashes',
    `# Generated: ${new Date().toISOString()}`,
    `# Case Dir: ${caseDir}`,
    '',
    ...records.map((r) => `${r.sha256}  ${r.filePath}`),
  ];
  writeFileSync(filePath, lines.join('\n') + '\n', 'utf-8');
  logger.info(`hashes.txt 書き出し完了: ${filePath}`);
  return filePath;
}

/**
 * hashes.txtを検証する
 */
export async function verifyHashes(
  caseDir: string,
  records: HashRecord[],
  logger: Logger
): Promise<{ valid: boolean; results: VerifyResult[] }> {
  logger.info('ハッシュ検証開始');
  const results: VerifyResult[] = [];
  let valid = true;

  for (const record of records) {
    const fullPath = path.join(caseDir, record.filePath);
    try {
      const actual = await computeFileSha256(fullPath);
      const match = actual === record.sha256;
      results.push({
        filePath: record.filePath,
        expected: record.sha256,
        actual,
        match,
      });
      if (!match) {
        valid = false;
        logger.warn(`ハッシュ不一致: ${record.filePath}`);
      }
    } catch {
      results.push({
        filePath: record.filePath,
        expected: record.sha256,
        actual: null,
        match: false,
        error: 'ファイルが見つからない',
      });
      valid = false;
      logger.warn(`ファイル未発見: ${record.filePath}`);
    }
  }

  logger.info(`ハッシュ検証完了: ${valid ? '全件一致' : '不一致あり'}`);
  return { valid, results };
}

export interface VerifyResult {
  filePath: string;
  expected: string;
  actual: string | null;
  match: boolean;
  error?: string;
}
