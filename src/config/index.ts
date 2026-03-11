/**
 * Vault グローバル設定
 *
 * ~/.t-evidence-vault/config.json に永続化する。
 * サーバー起動時に loadVaultConfig() を呼び、
 * 設定変更時に saveVaultConfig() を呼ぶ。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const CONFIG_DIR = path.join(os.homedir(), '.t-evidence-vault');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

interface VaultConfigData {
  casesBaseDir: string;
}

/** ミュータブルなシングルトン設定オブジェクト */
export const vaultConfig: VaultConfigData = {
  casesBaseDir: 'cases',
};

/**
 * 設定ファイルから読み込む（起動時に呼ぶ）
 * ファイルが無ければ defaultDir をそのまま使う
 */
export function loadVaultConfig(defaultDir: string): void {
  vaultConfig.casesBaseDir = defaultDir;
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')) as Partial<VaultConfigData>;
      if (typeof data.casesBaseDir === 'string' && data.casesBaseDir) {
        vaultConfig.casesBaseDir = data.casesBaseDir;
        console.log(`[config] 保存済み設定を読み込み: ${vaultConfig.casesBaseDir}`);
      }
    }
  } catch {
    // 設定ファイルが壊れていても起動できるよう無視
  }
}

/**
 * 現在の設定をファイルに書き出す
 */
export function saveVaultConfig(): void {
  try {
    if (!fs.existsSync(CONFIG_DIR)) {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(vaultConfig, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[config] 設定ファイルの書き出しに失敗:', err);
  }
}
