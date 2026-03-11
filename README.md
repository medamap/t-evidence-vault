# t-evidence-vault

**X (Twitter) 公開投稿 証拠保全ツール**

訴訟・警察相談・弁護士相談・記録保全を目的とした、X (Twitter) の公開投稿を自動収集・保存・アーカイブする Node.js CLI ツールです。ブラウザ GUI（Webダッシュボード）も同梱しています。

---

## 目的

- 投稿の削除・編集・表示変更に備えた事前証拠保全
- 人格攻撃・侮辱的表現・脅迫的表現などの証跡記録
- 弁護士・警察・民事訴訟で使える証拠資料の整理
- SHA-256ハッシュによる「改ざんしていないこと」の担保

> **免責事項:** 本ツールは**公開情報のみ**を対象とします。非公開アカウントや要ログインページへのアクセスは行いません。取得した証拠の法的評価は本ツールの責任範囲外です。適切な専門家（弁護士等）にご相談ください。

---

## 必要環境

| 項目 | 要件 |
|------|------|
| Node.js | 18.0.0 以上 |
| OS | macOS / Windows / Linux |
| ブラウザ | Playwright が Chromium を自動インストール |
| ディスク | 保全データ容量に応じて（1案件あたり概ね 5〜20 MB） |

---

## インストール

```bash
# リポジトリをクローン
git clone <このリポジトリのURL>
cd t-evidence-vault

# 依存関係と Playwright Chromium をインストール
npm install
```

---

## クイックスタート

### Webダッシュボードで使う（推奨）

```bash
# ダッシュボードを起動（ブラウザが自動で開きます）
npx tsx src/cli/index.ts serve
```

ブラウザで `http://localhost:3000` が開き、以下の操作がすべてGUIで行えます：

- URLを入力して「🛡️ 保全を開始」をクリック
- 保全済み案件の一覧・検索・閲覧
- Wayback Machine / archive.today への登録
- 差分監視の ON/OFF・タイムライン確認
- スレッドによる案件グループ化と時系列整列
- エビデンスフォルダの変更（⚙️ 設定）

### CLI で使う

```bash
# 基本的な証拠保全
npx tsx src/cli/index.ts capture --url "https://x.com/username/status/1234567890"

# 備考を追加
npx tsx src/cli/index.ts capture --url "..." --note "侮辱表現あり・即日削除の可能性"
```

---

## コマンドリファレンス

### `serve` — Webダッシュボード起動

```bash
npx tsx src/cli/index.ts serve [options]

オプション:
  --port <port>           ポート番号（デフォルト: 3000）
  --cases-dir <path>      エビデンスフォルダのパス（デフォルト: ./cases）
  --no-open               ブラウザを自動で開かない
```

### `capture` — 証拠保全の実行

```bash
npx tsx src/cli/index.ts capture --url <URL> [options]

オプション:
  --url <url>             保全対象の投稿URL（必須）
  --case <id>             案件IDを手動指定（省略時は日付+ランダムIDで自動生成）
  --note <text>           備考テキスト
  --headless              ヘッドレスモード（画面表示なし）
  --user-data-dir <path>  Chromeユーザーデータディレクトリ（ログイン状態引き継ぎ）
  --cases-dir <path>      保存先ディレクトリ（デフォルト: ./cases）
```

**ログイン状態を引き継ぐ方法（macOS）:**
```bash
# Chromeを完全に閉じてから実行
npx tsx src/cli/index.ts capture --url "https://x.com/..." \
  --user-data-dir "$HOME/Library/Application Support/Google/Chrome"
```

> **注意:** `--user-data-dir` を指定すると既存の Chrome セッションと競合することがあります。Chrome を完全に終了してから実行してください。

### `list` — 案件一覧の表示

```bash
npx tsx src/cli/index.ts list [--cases-dir <path>]
```

### `verify` — ファイル整合性の検証

```bash
# SHA-256ハッシュを再計算して hashes.txt と照合
npx tsx src/cli/index.ts verify --case <案件ID> [--cases-dir <path>]
```

### `diff` — 2案件の差分比較

```bash
npx tsx src/cli/index.ts diff --case <新しい案件ID> --against <古い案件ID>
```

---

## Webダッシュボードの機能

### 証拠保全

ダッシュボード上部のURLバーに投稿URLを入力して「🛡️ 保全を開始」をクリックするだけ。リアルタイム進捗（SSE）でキャプチャの進行状況を確認できます。

### 案件一覧・検索

アカウント名・ハンドル・投稿内容・案件ID・タグ・メモで横断検索。各案件行で以下の操作が可能です：

| ボタン | 操作 |
|--------|------|
| 📂 | Finderで案件フォルダを開く |
| 🔗 | スレッドに割り当て・解除 |
| 📡 | Wayback Machine に登録 |
| 🗃️ | archive.today に登録 |
| 📝 | メモの追加・編集 |
| 🏷️ | タグの追加・削除 |
| 👁️ | 差分監視の ON/OFF |
| 📊 | 監視タイムラインの確認 |
| 📤 | 提出用パッケージ（PDF+ZIP）の生成・ダウンロード |
| 🗑️ | 案件の削除 |

### インターネットアーカイブ連携

| 機能 | 説明 |
|------|------|
| Wayback Machine | Internet Archive に自動登録。新規・既存スナップショットを自動判別し、鮮度（fresh / recent / stale）を表示 |
| archive.today | archive.ph に自動登録。Cloudflare 等でブロックされた場合は手動登録UIに自動切替 |

### 差分監視

「👁️ 監視ON」で、その案件を定期的に自動チェックします。サーバー起動中にバックグラウンドで動作します。

- **チェック間隔:** 6時間 / 12時間 / 24時間 / 1週間
- **終了条件:** 日数指定 / 変化検知で自動終了 / 手動終了
- **検知内容:** 投稿削除・鍵化・凍結・本文変更・表示名変更 など
- 結果は「📊 タイムライン」でいつでも確認可能
- 「🔍」ボタンで今すぐ手動チェックも可能

### スレッド管理

関連する複数の案件を「スレッド」としてグループ化できます。

- 「＋ スレッド」で新規スレッド作成
- 「📋 管理」でスレッド一覧表示・名前変更・削除（案件が含まれるスレッドは削除不可）
- スレッド選択時は**投稿日時（ツイート時刻）の昇順**で表示（時系列確認に最適）
- 🔗 ボタンで各案件をスレッドに割り当て・解除・別スレッドに移動

### タグ機能

- 任意タグを自由に追加（例: `侮辱案件` `2026年3月` `証拠提出済み`）
- `x-uid-XXXXXXXXX` 形式の自動タグ（アカウント内部IDから生成）は削除不可（同一人物の案件を確実にまとめる目的）
- タグで検索・絞り込みが可能

### 設定（⚙️）

エビデンスフォルダのパスを変更できます。macOS ではフォルダピッカーからGUIで選択可能。設定は `~/.t-evidence-vault/config.json` に永続化され、次回起動時も引き継がれます。

---

## 出力ディレクトリ構成

```
cases/                             ← エビデンスフォルダ（設定で変更可能）
  threads.json                     ← スレッド定義ファイル
  20260311_A873/                   ← 案件フォルダ（日付_ランダム4桁16進数）
    manifest.json                  ← 案件メタデータ（機械可読）
    summary.md                     ← 案件概要（人間可読）
    run.log                        ← 実行ログ
    hashes.txt                     ← SHA-256ハッシュ一覧
    page.html                      ← ページHTML（動的レンダリング後）
    page_single.html               ← SingleFileによる静的HTML
    page_single_static.html        ← SingleFile完全スタンドアロン版
    screenshots/
      001_fullpage.png             ← ページ全体
      002_target_post.png          ← 対象投稿（拡大）
      003_thread_context.png       ← スレッド文脈
      004_profile.png              ← プロフィールページ
      005_reply_chain.png          ← 返信チェーン
    text/
      post_text.txt                ← 投稿テキスト情報
      profile_text.txt             ← プロフィールテキスト情報
      thread_text.txt              ← スレッドテキスト情報
    raw/
      dom_extract.json             ← DOM抽出データ（JSON）
    archive/
      20260311_A873.zip            ← 全ファイルのZIPアーカイブ
```

---

## 保存される情報

| カテゴリ | 内容 |
|----------|------|
| 識別情報 | 対象URL・案件ID・取得日時（JST・UTC） |
| 投稿者情報 | 表示名・@ハンドル・内部ユーザーID・プロフィール・フォロワー数等 |
| 投稿内容 | 本文・投稿日時（ISO8601 UTC）・ハッシュタグ・メンション・外部リンク |
| 反応情報 | リプライ数・リポスト数・いいね数・ブックマーク数・閲覧数 |
| 文脈情報 | リプライ先・引用元・スレッド構造 |
| スクリーンショット | 全画面・投稿中心・スレッド・プロフィール（PNG） |
| 完全性証跡 | SHA-256ハッシュ一覧・実行ログ・実行環境情報 |
| アーカイブ | Wayback Machine URL・archive.today URL・鮮度情報 |
| 監視ログ | 差分チェック結果のタイムライン・変化内容 |

---

## manifest.json の主要フィールド

```json
{
  "schemaVersion": "1.0.0",
  "caseId": "20260311_A873",
  "sourceUrl": "https://x.com/username/status/...",
  "capturedAtLocal": "2026/03/11 16:26:38 JST",
  "capturedAtUtc": "2026-03-11T07:26:38.000Z",
  "targetAccountDisplayName": "表示名",
  "targetAccountHandle": "@username",
  "targetAccountInternalId": "123456789",
  "mainPostText": "投稿本文...",
  "mainPostPostedAt": "2026-03-10T05:50:58.000Z",
  "counts": { "replies": 5, "reposts": 10, "likes": 50, "bookmarks": 3, "views": 1000 },
  "tags": ["x-uid-123456789", "侮辱案件"],
  "threadId": "th_a1b2c3d4",
  "notes": "備考テキスト",
  "wayback": {
    "success": true,
    "archivedUrl": "https://web.archive.org/web/.../https://x.com/...",
    "freshness": "fresh"
  },
  "archiveToday": { "success": true, "archivedUrl": "https://archive.ph/xxxxx" },
  "monitor": {
    "enabled": true,
    "interval": "6h",
    "endCondition": "afterDays",
    "endAfterDays": 7
  },
  "outputFiles": [...],
  "fileHashes": [...],
  "environment": {
    "nodeVersion": "v22.x.x",
    "playwrightVersion": "^1.50.0",
    "browserVersion": "Chromium xx.x"
  },
  "errors": [],
  "warnings": []
}
```

> `mainPostPostedAt` は ISO8601 UTC 形式（`2026-03-10T05:50:58.000Z`）で保存されます。スレッド内の案件はこの値の昇順（ツイート時系列）で表示されます。

---

## 整合性検証

各ファイルの SHA-256 ハッシュが `hashes.txt` に記録されます。`verify` コマンドで現在のファイルと照合できます：

```bash
npx tsx src/cli/index.ts verify --case "20260311_A873"
# → 全ファイルのハッシュを再計算して一致を確認
```

---

## アーキテクチャ

```
src/
  types/        データモデル定義（ManifestSchema, PostSnapshot 等）
  cli/          CLIエントリーポイント（Commander.js）
  server/       Webダッシュボード（Hono + @hono/node-server）
    api/          REST API（/api/cases, /api/capture, /api/threads, /api/config）
    public/       フロントエンドHTML（シングルファイル・バニラJS）
    scheduler.ts  差分監視バックグラウンドスケジューラー
  browser/      Playwright Chrome操作
  capture/      キャプチャオーケストレーター（全フェーズ管理）
  extractor/    DOM情報抽出（投稿・プロフィール・スレッド）
  screenshot/   スクリーンショット取得
  archive/      ZIPアーカイブ生成
  hashing/      SHA-256ハッシュ計算・検証
  manifest/     manifest.json生成
  summary/      summary.md生成
  logging/      ロギング
  diff/         差分比較
  threads/      スレッド管理（casesDir/threads.json 読み書き）
  config/       設定管理（~/.t-evidence-vault/config.json 永続化）
  utils/        共通ユーティリティ
```

---

## エラーハンドリング方針

- 各フェーズが独立した try/catch — 一部失敗しても他のフェーズは続行
- 失敗してもそれまでに取得できたファイルはすべて保存
- 何が成功・失敗したかを `run.log` と `manifest.json` の `errors` フィールドに記録
- ダッシュボードのリアルタイムログで進捗と失敗箇所を確認可能

---

## ロードマップ

→ 詳細は [ROADMAP.md](./ROADMAP.md) を参照

---

## ライセンス

MIT License

---

*本ツールは証拠保全支援ツールです。公開情報のみを対象とし、不正アクセス・プライバシー侵害・違法な情報収集には使用しないでください。*
