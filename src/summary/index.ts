/**
 * サマリー生成モジュール
 * 人間向けの summary.md を生成する
 */

import fs from 'node:fs';
import path from 'node:path';
import type { CaptureResult } from '../types/index.js';
import { Logger } from '../logging/index.js';
import { formatCount, truncate } from '../utils/index.js';

/**
 * summary.md を生成して書き出す
 */
export function writeSummary(
  caseDir: string,
  result: CaptureResult,
  logger: Logger
): string {
  const filePath = path.join(caseDir, 'summary.md');
  const content = buildSummaryContent(result);
  fs.writeFileSync(filePath, content, 'utf-8');
  logger.info(`summary.md 書き出し完了: ${filePath}`);
  return filePath;
}

function buildSummaryContent(result: CaptureResult): string {
  const { caseInfo, mainPost, profile, thread, artifacts, hashes, errors, warnings } = result;
  const post = mainPost;
  const lines: string[] = [];

  // ヘッダー
  lines.push('# 証拠保全サマリー');
  lines.push('');
  lines.push('> このドキュメントは自動生成された証拠保全の概要です。');
  lines.push('> 改ざん防止のため、各ファイルのSHA-256ハッシュが hashes.txt に記録されています。');
  lines.push('');

  // 案件情報
  lines.push('## 案件情報');
  lines.push('');
  lines.push(`| 項目 | 内容 |`);
  lines.push(`| ---- | ---- |`);
  lines.push(`| 案件ID | \`${caseInfo.caseId}\` |`);
  lines.push(`| 取得日時（ローカル） | ${result.capturedAtLocal} |`);
  lines.push(`| 取得日時（UTC） | ${result.capturedAtUtc} |`);
  lines.push(`| 対象URL | ${caseInfo.sourceUrl} |`);
  lines.push(`| 取得結果 | ${result.success ? '✅ 成功' : result.partialSuccess ? '⚠️ 部分成功' : '❌ 失敗'} |`);
  if (caseInfo.notes) {
    lines.push(`| 備考 | ${caseInfo.notes} |`);
  }
  if (result.wayback?.success && result.wayback.archivedUrl) {
    lines.push(`| Wayback Machine | [アーカイブURL](${result.wayback.archivedUrl}) |`);
  } else if (result.wayback && !result.wayback.success) {
    const isBlocked = result.wayback.error?.includes('拒否') || result.wayback.error?.includes('blocked');
    lines.push(`| Wayback Machine | ${isBlocked ? '🚫 登録拒否（ポリシーによりアーカイブ不可）' : `❌ 登録失敗: ${result.wayback.error ?? '不明'}`} |`);
  }
  if (result.archiveToday?.success && result.archiveToday.archivedUrl) {
    lines.push(`| archive.today | [アーカイブURL](${result.archiveToday.archivedUrl}) |`);
  }
  lines.push('');

  // 対象アカウント情報
  lines.push('## 対象アカウント');
  lines.push('');
  if (post || profile) {
    const displayName = post?.displayName ?? profile?.displayName ?? '不明';
    const handle = post?.handle ?? profile?.handle ?? '不明';
    lines.push(`| 項目 | 内容 |`);
    lines.push(`| ---- | ---- |`);
    lines.push(`| 表示名 | ${displayName} |`);
    lines.push(`| アカウントID | ${handle} |`);
    if (profile?.bio) lines.push(`| プロフィール文 | ${truncate(profile.bio, 200)} |`);
    if (profile?.location) lines.push(`| 場所 | ${profile.location} |`);
    if (profile?.website) lines.push(`| ウェブサイト | ${profile.website} |`);
    if (profile?.joinedDate) lines.push(`| 参加日 | ${profile.joinedDate} |`);
    if (profile?.followerCount !== null && profile?.followerCount !== undefined) {
      lines.push(`| フォロワー数 | ${formatCount(profile.followerCount)} |`);
    }
    if (profile?.followingCount !== null && profile?.followingCount !== undefined) {
      lines.push(`| フォロー数 | ${formatCount(profile.followingCount)} |`);
    }
  } else {
    lines.push('アカウント情報を取得できませんでした。');
  }
  lines.push('');

  // 対象投稿
  lines.push('## 対象投稿');
  lines.push('');
  if (post) {
    lines.push(`| 項目 | 内容 |`);
    lines.push(`| ---- | ---- |`);
    lines.push(`| 投稿日時 | ${post.postedAt ?? '不明'} |`);
    if (post.postedAtIso) lines.push(`| 投稿日時（ISO） | ${post.postedAtIso} |`);
    lines.push(`| リプライ数 | ${formatCount(post.counts.replies)} |`);
    lines.push(`| リポスト数 | ${formatCount(post.counts.reposts)} |`);
    lines.push(`| いいね数 | ${formatCount(post.counts.likes)} |`);
    lines.push(`| ブックマーク数 | ${formatCount(post.counts.bookmarks)} |`);
    lines.push(`| インプレッション数 | ${formatCount(post.counts.views)} |`);
    lines.push(`| 画像あり | ${post.hasImages ? 'はい' : 'いいえ'} |`);
    lines.push(`| 動画あり | ${post.hasVideos ? 'はい' : 'いいえ'} |`);
    lines.push(`| リプライ | ${post.isReply ? `はい（返信先: ${post.replyToHandle ?? '不明'}）` : 'いいえ'} |`);
    lines.push(`| 引用ポスト | ${post.isQuote ? 'はい' : 'いいえ'} |`);
    lines.push('');
    lines.push('### 投稿本文');
    lines.push('');
    lines.push('```');
    lines.push(post.text ?? '（本文を取得できませんでした）');
    lines.push('```');
    lines.push('');

    if (post.hashtags.length > 0) {
      lines.push(`**ハッシュタグ:** ${post.hashtags.join(', ')}`);
      lines.push('');
    }
    if (post.mentions.length > 0) {
      lines.push(`**メンション:** ${post.mentions.join(', ')}`);
      lines.push('');
    }
    if (post.externalLinks.length > 0) {
      lines.push('**外部リンク:**');
      post.externalLinks.forEach((link) => lines.push(`- ${link}`));
      lines.push('');
    }
  } else {
    lines.push('投稿情報を取得できませんでした。');
    lines.push('');
  }

  // スレッド情報
  if (thread && thread.posts.length > 1) {
    lines.push('## スレッド構造');
    lines.push('');
    lines.push(`取得時点でのスレッド投稿数: ${thread.posts.length}件`);
    lines.push('');
    thread.posts.forEach((p, i) => {
      lines.push(`### [${i + 1}] @${p.handle ?? '不明'} - ${p.postedAt ?? '日時不明'}`);
      lines.push('');
      lines.push('```');
      lines.push(truncate(p.text ?? '（本文なし）', 500));
      lines.push('```');
      lines.push('');
    });
  }

  // 保存ファイル一覧
  lines.push('## 保存ファイル一覧');
  lines.push('');
  if (artifacts.length > 0) {
    lines.push('| ファイル | 種別 | 説明 |');
    lines.push('| -------- | ---- | ---- |');
    artifacts.forEach((a) => {
      lines.push(`| \`${a.path}\` | ${a.type} | ${a.description} |`);
    });
  } else {
    lines.push('保存ファイルなし');
  }
  lines.push('');

  // ハッシュ情報
  lines.push('## ファイル整合性（SHA-256）');
  lines.push('');
  lines.push('詳細は `hashes.txt` を参照してください。');
  lines.push(`ハッシュ記録件数: ${hashes.length}件`);
  lines.push('');

  // エラー・警告
  if (errors.length > 0) {
    lines.push('## エラー記録');
    lines.push('');
    errors.forEach((e) => {
      lines.push(`- **${e.stage}** (${e.timestamp}): ${e.message}`);
    });
    lines.push('');
  }

  if (warnings.length > 0) {
    lines.push('## 警告');
    lines.push('');
    warnings.forEach((w) => {
      lines.push(`- ${w}`);
    });
    lines.push('');
  }

  // 実行環境
  lines.push('## 実行環境');
  lines.push('');
  const env = result.environment;
  lines.push(`| 項目 | 内容 |`);
  lines.push(`| ---- | ---- |`);
  lines.push(`| ツールバージョン | ${env.toolVersion} |`);
  lines.push(`| Node.js | ${env.nodeVersion} |`);
  lines.push(`| プラットフォーム | ${env.platform} ${env.arch} |`);
  lines.push(`| OS | ${env.osVersion} |`);
  lines.push(`| Playwright | ${env.playwrightVersion} |`);
  if (env.browserVersion) lines.push(`| ブラウザ | ${env.browserVersion} |`);
  lines.push(`| 実行コマンド | \`${env.command}\` |`);
  lines.push('');

  // フッター
  lines.push('---');
  lines.push('');
  lines.push('*このサマリーは t-evidence-vault により自動生成されました。*');
  lines.push(`*生成日時: ${new Date().toISOString()}*`);

  return lines.join('\n');
}
