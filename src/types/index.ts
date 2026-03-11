/**
 * t-evidence-vault 型定義
 * X(Twitter)公開投稿の証拠保全ツール
 */

// ===== 案件情報 =====

export interface CaseInfo {
  caseId: string;
  sourceUrl: string;
  notes?: string;
  createdAt: string; // ISO8601 UTC
  outputDir: string;
}

// ===== キャプチャ対象 =====

export interface CaptureTarget {
  url: string;
  caseId: string;
  notes?: string;
}

// ===== 投稿スナップショット =====

export interface PostSnapshot {
  url: string;
  text: string | null;
  displayName: string | null;
  handle: string | null; // @username
  internalId: string | null; // Twitter の変更不可能な数値ユーザーID
  postId: string | null;
  postedAt: string | null; // 投稿日時（表示文字列）
  postedAtIso: string | null; // 投稿日時（ISO8601、取得できた場合）
  language: string | null;
  hashtags: string[];
  mentions: string[];
  externalLinks: string[];
  hasImages: boolean;
  hasVideos: boolean;
  isReply: boolean;
  replyToHandle: string | null;
  replyToPostId: string | null;
  isQuote: boolean;
  quotedPostUrl: string | null;
  threadPosition: number | null; // スレッド内の位置
  counts: PostCounts;
}

export interface PostCounts {
  replies: number | null;
  reposts: number | null;
  likes: number | null;
  bookmarks: number | null;
  views: number | null;
}

// ===== プロフィールスナップショット =====

export interface ProfileSnapshot {
  profileUrl: string;
  displayName: string | null;
  handle: string | null;
  bio: string | null;
  location: string | null;
  website: string | null;
  joinedDate: string | null;
  followingCount: number | null;
  followerCount: number | null;
  postCount: number | null;
  isVerified: boolean;
  avatarUrl: string | null;
  bannerUrl: string | null;
}

// ===== スレッドスナップショット =====

export interface ThreadSnapshot {
  posts: PostSnapshot[];
  rootUrl: string | null;
  capturedAt: string; // ISO8601 UTC
}

// ===== ファイル成果物 =====

export interface FileArtifact {
  path: string; // cases/<id>/ からの相対パス
  absolutePath: string;
  type: ArtifactType;
  description: string;
  capturedAt: string; // ISO8601 UTC
  sizeBytes: number | null;
}

export type ArtifactType =
  | 'screenshot_fullpage'
  | 'screenshot_target'
  | 'screenshot_thread'
  | 'screenshot_profile'
  | 'screenshot_reply_chain'
  | 'html'
  | 'pdf'
  | 'json'
  | 'text'
  | 'zip'
  | 'log'
  | 'manifest'
  | 'summary'
  | 'hashes';

// ===== ハッシュ記録 =====

export interface HashRecord {
  filePath: string; // cases/<id>/ からの相対パス
  sha256: string;
}

// ===== 実行環境情報 =====

export interface EnvironmentInfo {
  nodeVersion: string;
  platform: string;
  arch: string;
  osVersion: string;
  playwrightVersion: string;
  browserVersion: string | null;
  toolVersion: string;
  capturedAt: string; // ISO8601 UTC
  command: string;
}

// ===== キャプチャ結果 =====

export interface CaptureResult {
  caseInfo: CaseInfo;
  capturedAtUtc: string; // ISO8601 UTC
  capturedAtLocal: string; // ローカル時刻文字列
  success: boolean;
  partialSuccess: boolean;
  errors: CaptureError[];
  warnings: string[];
  mainPost: PostSnapshot | null;
  profile: ProfileSnapshot | null;
  thread: ThreadSnapshot | null;
  artifacts: FileArtifact[];
  hashes: HashRecord[];
  environment: EnvironmentInfo;
  wayback: WaybackRecord | null;         // Wayback Machine 登録結果
  archiveToday?: ArchiveTodayRecord | null; // archive.today 登録結果
}

export interface CaptureError {
  stage: string;
  message: string;
  stack?: string;
  timestamp: string; // ISO8601 UTC
}

// ===== archive.today 登録結果 =====

export interface ArchiveTodayRecord {
  submittedUrl: string;
  archivedUrl: string | null;
  capturedAtIso: string | null;
  success: boolean;
  error?: string;
}

// ===== Wayback Machine 登録結果 =====

export interface WaybackRecord {
  submittedUrl: string;
  archivedUrl: string | null;    // https://web.archive.org/web/YYYYMMDDHHMMSS/...
  timestamp: string | null;      // YYYYMMDDHHmmss 形式（Wayback 側のキャプチャ時刻）
  capturedAtIso: string | null;  // ISO8601 形式に変換したキャプチャ時刻
  isNewCapture: boolean | null;  // 今回のために新規取得されたか（既存流用でないか）
  ageSeconds: number | null;     // 本ツールのキャプチャ時刻との差（秒）
  freshness: 'fresh' | 'recent' | 'stale' | null; // fresh=新規, recent=最近, stale=古い⚠️
  success: boolean;
  error?: string;
}

// ===== manifest.json のスキーマ =====

export interface ManifestSchema {
  schemaVersion: string;
  caseId: string;
  sourceUrl: string;
  capturedAtLocal: string;
  capturedAtUtc: string;
  targetAccountDisplayName: string | null;
  targetAccountHandle: string | null;
  targetAccountInternalId: string | null; // Twitter の変更不可能な数値ユーザーID
  mainPostText: string | null;
  mainPostPostedAt: string | null;
  counts: PostCounts;
  tags: string[];                          // タグ（手動 + 自動 x-uid-XXXXXX）
  threadId: string | null;                 // スレッドID（案件グループ化用）
  monitor: MonitorConfig | null;           // 差分監視設定
  outputFiles: FileArtifact[];
  fileHashes: HashRecord[];
  environment: EnvironmentInfo;
  errors: CaptureError[];
  warnings: string[];
  notes: string | null;
  wayback: WaybackRecord | null;
  archiveToday?: ArchiveTodayRecord | null;
}

// ===== 差分比較 =====

export interface DiffResult {
  caseId: string;
  againstCaseId: string;
  diffGeneratedAt: string; // ISO8601 UTC
  changes: DiffChange[];
  deleted: boolean;
  locked: boolean; // 鍵アカウント化
}

export interface DiffChange {
  field: string;
  previous: unknown;
  current: unknown;
  type: 'added' | 'removed' | 'modified';
}

// ===== 差分監視 =====

/** ケースごとの監視設定（manifest.json に保存） */
export interface MonitorConfig {
  enabled: boolean;
  interval: '6h' | '12h' | '24h' | '7d';
  endCondition: 'afterDays' | 'afterDetection' | 'manual';
  endAfterDays: number | null;   // endCondition === 'afterDays' の場合
  startedAt: string | null;       // ISO8601 UTC: 監視開始日時
  lastChecked: string | null;     // ISO8601 UTC: 最後にチェックした日時
  nextCheckAt: string | null;     // ISO8601 UTC: 次回チェック予定日時
}

/** 1回のチェック結果 */
export interface MonitorCheck {
  checkedAt: string;  // ISO8601 UTC
  result: 'unchanged' | 'changed' | 'deleted' | 'locked' | 'suspended' | 'error';
  changes: DiffChange[];
  newCaseId: string | null;  // 変化があった場合に生成された新ケースID
  errorMessage: string | null;
}

/** monitor_log.json のスキーマ */
export interface MonitorLog {
  sourceUrl: string;
  caseId: string;       // 初回保全のケースID（このログのオーナー）
  checks: MonitorCheck[];
  createdAt: string;    // ISO8601 UTC
  updatedAt: string;    // ISO8601 UTC
}

// ===== スレッド（案件グループ）=====

export interface ThreadRecord {
  id: string;        // 'th_' + 8 hex chars
  name: string;      // ユーザー定義スレッド名
  createdAt: string; // ISO8601 UTC
}

// ===== CLIオプション =====

export interface CaptureOptions {
  url: string;
  case?: string;
  note?: string;
  headless?: boolean;
  outputDir?: string;
  singleFile?: boolean;   // SingleFile による自己完結型HTML（オフライン表示可）
  pdf?: boolean;          // Playwright による PDF（ヘッドレス）
  rich?: boolean;         // singleFile + pdf の両方を有効化するショートカット
  wayback?: boolean;      // Wayback Machine への自動登録
}

export interface ArchiveOptions {
  case: string;
  outputDir?: string;
}

export interface VerifyOptions {
  case: string;
  outputDir?: string;
}

export interface DiffOptions {
  case: string;
  against: string;
  outputDir?: string;
}
