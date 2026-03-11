/**
 * ロギングモジュール
 * ファイルとコンソールの両方に出力する
 */

import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';

export class Logger {
  private logFilePath: string;
  private startTime: Date;

  constructor(logFilePath: string) {
    this.logFilePath = logFilePath;
    this.startTime = new Date();
    // ログファイルのディレクトリを作成
    fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
    // ヘッダー書き込み
    this.write('INFO', `=== evidence-vault run.log ===`);
    this.write('INFO', `開始時刻: ${this.startTime.toISOString()}`);
    this.write('INFO', `ログファイル: ${logFilePath}`);
  }

  private formatTimestamp(): string {
    return new Date().toISOString();
  }

  private write(level: LogLevel, message: string): void {
    const line = `[${this.formatTimestamp()}] [${level}] ${message}`;
    // コンソール出力
    if (level === 'ERROR') {
      console.error(line);
    } else if (level === 'WARN') {
      console.warn(line);
    } else {
      console.log(line);
    }
    // ファイル出力
    try {
      fs.appendFileSync(this.logFilePath, line + '\n', 'utf-8');
    } catch {
      // ログ書き込み失敗は無視（ログのログは書かない）
    }
  }

  info(message: string): void {
    this.write('INFO', message);
  }

  warn(message: string): void {
    this.write('WARN', message);
  }

  error(message: string, err?: unknown): void {
    this.write('ERROR', message);
    if (err instanceof Error) {
      this.write('ERROR', `  詳細: ${err.message}`);
      if (err.stack) {
        this.write('DEBUG', `  スタック: ${err.stack}`);
      }
    }
  }

  debug(message: string): void {
    this.write('DEBUG', message);
  }

  finalize(success: boolean): void {
    const endTime = new Date();
    const elapsed = endTime.getTime() - this.startTime.getTime();
    this.write('INFO', `終了時刻: ${endTime.toISOString()}`);
    this.write('INFO', `経過時間: ${elapsed}ms`);
    this.write('INFO', `結果: ${success ? '成功' : '失敗（部分成功含む）'}`);
    this.write('INFO', `=== ログ終了 ===`);
  }
}
