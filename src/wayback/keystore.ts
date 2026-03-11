/**
 * Wayback Machine APIキー管理モジュール
 *
 * 認証情報の解決優先順位:
 *   1. CLIオプション引数（--wayback-access-key / --wayback-secret-key）
 *   2. 環境変数（IA_ACCESS_KEY / IA_SECRET_KEY）
 *   3. macOS Keychain（darwin のみ）
 *
 * Keychain 操作コマンド:
 *   npx tsx src/cli/index.ts wayback-setup   ← 対話的にキーを登録
 *   npx tsx src/cli/index.ts wayback-delete  ← Keychain から削除
 */

import { execSync } from 'node:child_process';
import { createInterface } from 'node:readline';

const KEYCHAIN_SERVICE = 't-evidence-vault';
const KEYCHAIN_ACCOUNT_ACCESS = 'ia-access-key';
const KEYCHAIN_ACCOUNT_SECRET = 'ia-secret-key';

export interface WaybackCredentials {
  accessKey: string;
  secretKey: string;
  source: 'cli' | 'env' | 'keychain';
}

/**
 * 認証情報を優先順位に従って解決する
 *
 * 優先順位: CLI引数 → 環境変数 → macOS Keychain
 */
export function resolveWaybackCredentials(
  cliAccessKey?: string,
  cliSecretKey?: string,
): WaybackCredentials | null {
  // 1. CLI引数（最優先 / 一時的な上書き用途）
  if (cliAccessKey && cliSecretKey) {
    return { accessKey: cliAccessKey, secretKey: cliSecretKey, source: 'cli' };
  }

  // 2. 環境変数（CI/CD やドットファイル管理向け）
  //    export IA_ACCESS_KEY="xxx" IA_SECRET_KEY="yyy"
  const envAccess = process.env['IA_ACCESS_KEY'];
  const envSecret = process.env['IA_SECRET_KEY'];
  if (envAccess && envSecret) {
    return { accessKey: envAccess, secretKey: envSecret, source: 'env' };
  }

  // 3. macOS Keychain（最も安全 / 日常使いに推奨）
  const keychainCreds = readFromKeychain();
  if (keychainCreds) {
    return { ...keychainCreds, source: 'keychain' };
  }

  return null;
}

// ===== Keychain 操作 =====

/**
 * macOS Keychain からAPIキーを読み込む
 * darwin 以外は常に null を返す
 */
export function readFromKeychain(): { accessKey: string; secretKey: string } | null {
  if (process.platform !== 'darwin') return null;

  try {
    const accessKey = execSync(
      `security find-generic-password -a "${KEYCHAIN_ACCOUNT_ACCESS}" -s "${KEYCHAIN_SERVICE}" -w`,
      { stdio: ['pipe', 'pipe', 'pipe'] }
    ).toString().trim();

    const secretKey = execSync(
      `security find-generic-password -a "${KEYCHAIN_ACCOUNT_SECRET}" -s "${KEYCHAIN_SERVICE}" -w`,
      { stdio: ['pipe', 'pipe', 'pipe'] }
    ).toString().trim();

    if (accessKey && secretKey) return { accessKey, secretKey };
  } catch {
    // Keychain に登録なし
  }
  return null;
}

/**
 * macOS Keychain にAPIキーを保存する
 * 既存エントリがあれば上書き
 */
export function storeToKeychain(accessKey: string, secretKey: string): void {
  if (process.platform !== 'darwin') {
    throw new Error('macOS Keychain は macOS (darwin) でのみ使用できます');
  }

  for (const [account, value] of [
    [KEYCHAIN_ACCOUNT_ACCESS, accessKey],
    [KEYCHAIN_ACCOUNT_SECRET, secretKey],
  ] as const) {
    // 既存エントリを削除
    try {
      execSync(
        `security delete-generic-password -a "${account}" -s "${KEYCHAIN_SERVICE}"`,
        { stdio: 'pipe' }
      );
    } catch {
      // なければ無視
    }
    // 新規追加
    execSync(
      `security add-generic-password -a "${account}" -s "${KEYCHAIN_SERVICE}" -w "${value}"`,
      { stdio: 'pipe' }
    );
  }
}

/**
 * macOS Keychain からAPIキーを削除する
 */
export function deleteFromKeychain(): boolean {
  if (process.platform !== 'darwin') return false;

  let deleted = false;
  for (const account of [KEYCHAIN_ACCOUNT_ACCESS, KEYCHAIN_ACCOUNT_SECRET]) {
    try {
      execSync(
        `security delete-generic-password -a "${account}" -s "${KEYCHAIN_SERVICE}"`,
        { stdio: 'pipe' }
      );
      deleted = true;
    } catch {
      // なければ無視
    }
  }
  return deleted;
}

/**
 * Keychain への登録状況を返す
 */
export function keychainStatus(): { stored: boolean; platform: string } {
  return {
    stored: readFromKeychain() !== null,
    platform: process.platform,
  };
}

// ===== 対話的プロンプト =====

/**
 * パスワード入力（入力文字を * でマスク）
 */
export async function promptSecret(label: string): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write(`${label}: `);

    // raw モードで1文字ずつ処理
    const wasRaw = (process.stdin as NodeJS.ReadStream & { isRaw?: boolean }).isRaw ?? false;
    if (typeof (process.stdin as NodeJS.ReadStream).setRawMode === 'function') {
      (process.stdin as NodeJS.ReadStream).setRawMode(true);
    }
    process.stdin.resume();
    process.stdin.setEncoding('utf8');

    let input = '';

    const onData = (char: string): void => {
      if (char === '\n' || char === '\r' || char === '\u0003') {
        // Enter または Ctrl+C
        process.stdin.removeListener('data', onData);
        if (typeof (process.stdin as NodeJS.ReadStream).setRawMode === 'function') {
          (process.stdin as NodeJS.ReadStream).setRawMode(wasRaw);
        }
        process.stdin.pause();
        process.stdout.write('\n');
        if (char === '\u0003') process.exit(0); // Ctrl+C
        resolve(input);
      } else if (char === '\u007f' || char === '\b') {
        // Backspace
        if (input.length > 0) {
          input = input.slice(0, -1);
          process.stdout.write('\b \b'); // カーソルを戻して1文字消す
        }
      } else {
        input += char;
        process.stdout.write('*');
      }
    };

    process.stdin.on('data', onData);
  });
}

/**
 * 通常テキスト入力
 */
export async function promptVisible(label: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`${label}: `, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}
