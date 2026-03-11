/**
 * アーカイブモジュール
 * ZIPファイルの生成
 */

import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import { Logger } from '../logging/index.js';

/**
 * ケースディレクトリをZIP圧縮する
 * archive/<case_id>.zip に保存される
 */
export async function createCaseArchive(
  caseDir: string,
  caseId: string,
  logger: Logger
): Promise<string | null> {
  const archiveDir = path.join(caseDir, 'archive');
  fs.mkdirSync(archiveDir, { recursive: true });

  const zipPath = path.join(archiveDir, `${caseId}.zip`);
  logger.info(`ZIPアーカイブ作成開始: ${zipPath}`);

  return new Promise((resolve) => {
    const output = fs.createWriteStream(zipPath);
    const archive = archiver('zip', {
      zlib: { level: 9 },
    });

    output.on('close', () => {
      logger.info(`ZIPアーカイブ作成完了: ${zipPath} (${archive.pointer()} bytes)`);
      resolve(zipPath);
    });

    archive.on('warning', (err) => {
      if (err.code === 'ENOENT') {
        logger.warn(`ZIPアーカイブ警告: ${err.message}`);
      } else {
        logger.error('ZIPアーカイブ警告（重大）', err);
      }
    });

    archive.on('error', (err) => {
      logger.error('ZIPアーカイブ作成エラー', err);
      resolve(null);
    });

    archive.pipe(output);

    // caseDir 以下のファイルをすべて追加（archive/ フォルダ自体は除く）
    const entries = fs.readdirSync(caseDir, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(caseDir, entry.name);
      if (entry.name === 'archive') continue; // 自己参照を防ぐ
      if (entry.isDirectory()) {
        archive.directory(entryPath, entry.name);
      } else if (entry.isFile()) {
        archive.file(entryPath, { name: entry.name });
      }
    }

    archive.finalize();
  });
}

/**
 * ZIPファイルのサイズを取得する
 */
export function getArchiveSize(zipPath: string): number | null {
  try {
    return fs.statSync(zipPath).size;
  } catch {
    return null;
  }
}
