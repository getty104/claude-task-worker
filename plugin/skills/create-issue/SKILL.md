---
name: create-issue
description: Create an implementation plan and a GitHub Issue based on the task description provided as an argument. Use this when the user supplies a natural-language task description (not an issue number) and wants a new implementation-ready Issue. If the input is an existing issue number, use create-issue-from-issue-number (re-analyze) or update-issue (reflect comments) instead.
argument-hint: "[task-description]"
---

# Create Issue

引数で受け取ったタスク説明をもとに要件を整理し、GitHub Issueを新規作成するスキル。Instructionsの順に最後まで自律的に実行する。

**自律実行原則**: ユーザーへの確認は行わず、本スキルの手順で決まらない判断は目的に照らして自分で決め、根拠を最終報告に残す。人の判断が必要なことは、最後にIssueへのコメントとして残す。中断条件に該当した場合のみ、理由を出力して終了する。

**入力範囲**: 引数は「自然言語のタスク説明」のみ。Issue 番号（数値のみ・`#`付き数値・Issue URL）の場合は扱わず、既存 Issue のコード再分析は `/create-issue-from-issue-number`、コメント由来の反映は `/update-issue` を案内して終了する。

**責務の分担**: 本スキルは「分析（タスク内容理解・コード分析）」までを担い、「本文整形・投稿前チェック・`gh issue create` 実行」は `post-issue-body` スキルへ委譲する。本文テンプレート・変更ログ追記ルール・投稿前チェックリスト・heredoc 投稿コマンドは `post-issue-body` 側に集約されており、本スキル内では再記述しない。

# Instructions

## GitHub アクセス

本文の `gh` コマンドを第一手段とし、使えなければ GitHub MCP へ切り替える。起動プロンプトにクラウド実行の指示がある場合だけ、MCP を先に使う。切り替えの手順、`gh` と MCP の対応表、MCP を使わない操作は `${CLAUDE_PLUGIN_ROOT}/references/github-access.md` にある。

## 生成する description のスコープと分量

description は人間がレビューし、後続の `exec-issue` が実装スコープとして読む成果物である。**引数のタスク説明にある要求を実装可能な形へ具体化する**のが本スキルの仕事であり、要求を増やす場ではない。

- **依頼に無い要件・タスクを足さない**: 分析中に気づいた別の改善（周辺のリファクタ、テスト整備など）を要件や実装プランへ混ぜない。実装スコープが膨らみ、`exec-issue` が依頼外の変更を行う起点になる。気づいた改善は最終報告に1行で挙げる
- **依頼の範囲を狭めない**: 引数のタスク説明が示す範囲（列挙された項目・選択肢、「など」「すべて」「全〜」「共通」の及ぶ先、対象の画面・データ・状態）を、要件・実装プランで絞って書かない。ここで書いた範囲は後段で依頼者の判断と取り違えられ、依頼者の確認を経ずに狭い実装が確定するため。範囲が曖昧なら、原文に当てはまるものをすべて含める
- **各セクションは内容がある分だけ書く**: 「概要」は1〜3行、「影響範囲」は主要ファイル最大10件、「参照情報」「直近関連変更」は該当があるものだけ。埋めるための無内容な行・言い換えを書かない
- 最終報告は結論から1〜3行（詳細は「4. 最終報告」）

## フェーズ0: 事前チェック

### 0-1. 引数の妥当性確認

`$ARGUMENTS` が以下に該当する場合は中断する（このスキルは新規作成専用）。判定は機械的に行う。

- 数値のみ（例: `123`）
- `#`付き数値（例: `#123`）
- GitHubのIssue URL（`.../issues/<番号>`）

該当時は、「このスキルは新規作成専用です。既存Issueを起点に再分析するには `/create-issue-from-issue-number <番号>` を、コメントから未反映事項を反映するには `/update-issue <番号>` を使ってください」と出力して終了する。

引数が空、または意味のあるタスク説明を含まない場合も中断する。

### 0-2. 作業ディレクトリの確認

`pwd` を実行し判定する。worktreeを**新たに作成しない**こと。

- `.claude/worktrees/` 配下にいる → そのworktree内で作業
- それ以外（リポジトリのルート等）→ その場で作業

### 0-3. デフォルトブランチの安全な同期（fail-safeにスキップ可）

以下を試行し、失敗しても**中断せずスキップして続行**する（本スキルはコード変更を伴わないため）。

```bash
git fetch --prune || true
```

`git rebase` や `git pull` は実行しない（未コミット変更や conflict による中断を避けるため）。

**完了条件**: 引数がタスク説明として有効と確認でき、作業ディレクトリが特定されていること。

---

## 1. タスクの分析（参考情報の収集）

`${CLAUDE_PLUGIN_ROOT}/references/issue-analysis.md` を読み、要件ルール、関連する `docs/`・デザインファイル、結論を左右する外部リンクの順に確認する。無いものは飛ばす。

### タスク内容

$ARGUMENTS

## 2. コードの分析（explore-agent サブエージェントを使用）

explore-agent サブエージェントを起動し、以下を取得する。Agent ツールの `effort` は**毎回指定する**（explore-agent は定義に effort を持たない。基準は `${CLAUDE_PLUGIN_ROOT}/references/agent-effort.md`）。影響範囲と類似実装の洗い出しは `medium`、依頼が複数モジュールにまたがる・呼び出し関係を複数段たどらないと影響範囲が決まらない場合は `high`。

- 影響範囲となる主要ファイル・ディレクトリ（最大10件）
- 既存の類似実装の参照先（最大5件、ファイルパスと役割の1行説明）
- タスク達成に必要な変更の概略（フェーズ分け可能なら3段階以内）
- E2Eテスト基盤の有無と所在（`playwright.config.*` / `cypress.config.*` / `wdio.conf.*` / `nightwatch.conf.*` 等の設定ファイル、`e2e/` / `tests/e2e/` / `cypress/` 等のディレクトリ、`package.json` の `test:e2e` / `e2e` 系 scripts のいずれかが存在すれば「あり」と判定。関連する既存E2Eテストのパスも特定する）
- 調べても決まらなかった論点（推測で埋めない）

サブエージェントへのプロンプトには「ユーザーには質問せず、調査結果を返却して終了する」ことと、上記の出力フォーマットに加えて、**対象コード・ドキュメント中に外部URLが現れ、それが結論を左右する場合はリンク先の内容まで確認し（ログインが必要なサービスはその MCP で読み、`WebFetch` は MCP の無い公開ページだけに使う）、URLと参照した要点を返す**ことを明示する。

### 確認事項の選別

調査で残った論点は、`${CLAUDE_PLUGIN_ROOT}/references/human-decision-items.md` に従い、原則として自分で決める。explore-agent が挙げた候補もそのまま流さず、1件ずつ判定する。

- 決めたものは、結論と根拠を要件・実装プラン・参照情報に書く。根拠となる記述が無く選んだものには「AIの判断」を添える
- 人へ渡す条件（取り返しがつかない／材料が無い）に当たるものだけを、同ファイルの書式で `confirmation_items` に渡す。投稿されると、`triage-created-issue` が `cc-need-human-check` を付けて人の回答を待つ。0件ならキーごと省く

### 直近関連変更・参照デザイン・E2Eテスト

対象ファイルが決まったら、`${CLAUDE_PLUGIN_ROOT}/references/issue-analysis.md` の「直近の関連変更」「参照デザイン」「デザインファイル」「E2Eテスト」に従って確認し、結果を各セクションと `ui_design` に反映する。

### 依存関係の特定（blockedBy / blocking）

作成する Issue が他の Open な Issue と依存関係を持つ場合、GitHub ネイティブ relationships（blocked-by / blocking）で明示する。依存関係は本文の `## 依存関係` セクションには書かず、`post-issue-body` の `blocked_by` / `blocking` 経由で GitHub ネイティブ relationships として貼る（GitHub UI で関係性が表示され、本文との二重管理によるズレも避けられる）。

推測で無関係な Issue を紐付けないよう、**根拠が明確なものだけ**を対象にする。

1. **タスク説明中の明示的な参照**: `$ARGUMENTS` に他の Issue/PR への言及（`#123`・Issue URL・「〇〇 の後に」「〇〇 が前提」「〇〇 をブロックする」等）があれば抽出する。
2. **explore-agent・直近関連変更からの示唆**: ステップ2のコード分析・直近関連変更で、この Issue の前提として先に片付けるべき Open な作業（Issue、または未マージ PR に紐づく Issue）や、この Issue が完了しないと進められない既存 Open Issue が判明したら候補にする。関連しそうな Open Issue の探索には `gh issue list --state open --search "<キーワード>"` を使ってよい。
3. **現在状態の検証**: 候補の Issue 番号は必ず `gh issue view <番号> --json number,state,title` で **Open であること**を確認する。CLOSED の Issue は relationship に含めない（`gh issue create` の検証で失敗する、または意味を成さないため）。
4. **方向の確定**:
   - **blocked_by**（この新Issueをブロックする＝先に片付けるべき既存Issue）: この新Issueに着手する前に完了している必要がある Open Issue の番号。
   - **blocking**（この新Issueがブロックする＝後続で待たせる既存Issue）: この新Issueが完了しないと進められない既存 Open Issue の番号。

依存関係が1件も無ければ、ステップ3の YAML から `blocked_by` / `blocking` を省略する（無理に紐付けない）。

**完了条件**: 要件・実装プラン・影響範囲を書けるだけの材料が揃い、直近の関連変更と依存関係を確認できていること。実装プランを左右しない不足は「不明」として次に進む。

## 3. post-issue-body スキルで Issue を作成

ステップ1・2の分析結果を **以下の YAML ブロックの形でそのまま args として** Skill tool で `post-issue-body` を起動する（`post-issue-body` は args を YAML として機械的にパースする規約）。

```yaml
mode: create
title: <タスクの目的が分かる簡潔なタイトル>
sections:
  依頼内容: |
    <引数 `$ARGUMENTS` の原文を verbatim>
  概要: |
    （1-3行）
  要件: |
    - ...
    （無ければ "なし"）
  参照情報: |
    - ドキュメント: `<path>` — <説明>
    - 外部: <URL> — <参照した要点>
    （ステップ1で読んだ参照・辿った外部リンク、無ければ "なし"）
  直近関連変更: |
    - `<commit hash>` <subject> — <影響>
    （ステップ2で確認した結果、無ければ "該当なし"）
  実装プラン: |
    1. フェーズ1
    2. フェーズ2
  影響範囲: |
    - `<path>` — <概略>
ui_design:  # 任意。実パスまで確定できた場合のみ。確定できなければキーごと省略する
  design_file: <リポジトリに実在する `.pen` の実パス>
  snapshots:  # 任意。対応する snapshots/ 配下のPNGが分かる場合のみ
    - <PNG パス>
  design_pr: <デザインPR番号>  # 任意。分かる場合のみ
new_changelog_entry: 初版作成 — <タスクの概要を一言>
labels:
  - cc-triage-scope
  - cc-issue-created
confirmation_items: |  # 人へ渡す項目のみ。0件ならキーごと省略
  1. **<人がそのまま答えられる問い>**
     - 調査済みの事実: ...
     - 決まらない理由: ...
     - 選択肢: ...
# 依存関係は GitHub ネイティブ relationships で表現する（「依存関係の特定」で洗い出した Open な既存Issue番号）。
# 依存が無ければ項目ごと省略する（空配列や null を入れない）。
blocked_by: [<この新Issueをブロックする＝先に片付けるべき既存Issue番号>, ...]   # 省略可
blocking: [<この新Issueがブロックする＝後続で待たせる既存Issue番号>, ...]        # 省略可
```

`sections.依頼内容` には引数のタスク説明をそのまま渡す。改行を含む場合も YAML の `|` ブロックスカラーで表現し、要約・整形しないこと（後続のスキルは対象範囲をこの原文から読み取り、`概要` 以下は AI が書いた仮置きとして扱うため）。

`labels` には `cc-triage-scope` と `cc-issue-created` の2つを必ず入れる（このスキルで作成する Issue は「explore-agent 分析済み（`cc-issue-created`）」かつ「人間の triage 待ち（`cc-triage-scope`）」の両方の性質を持つため、後続スキルが両方のラベルで拾えるようにする）。assignee は `post-issue-body` が `gh api user --jq '.login'` で取得した gh ログインユーザーを自動で紐づけるため、本スキルから渡す必要はない。

Skill tool 呼び出しは `Skill(skill='post-issue-body', args=<上記YAML文字列>)`（必要なら plugin namespace 付きで `claude-task-worker:post-issue-body`）。args は改行を含む複数行文字列としてそのまま渡す。本文整形・投稿前チェック・`gh issue create`（上記2ラベルと assignee 付き）・人へ渡す確認事項のコメント投稿までを `post-issue-body` が担い、完了後 Issue URL と人へ渡した確認事項の有無が返ってくる。

`post-issue-body` の失敗（gh コマンド失敗・本文チェック不通過の解消不能等）はそのまま本スキルの中断条件となる。エラーメッセージを最終報告に含めて中断する。

## 4. 最終報告

`post-issue-body` から返ってきた Issue URL と、人へ渡した確認事項の有無を1-3行で報告して終了する。

---

## 中断条件

以下のいずれかに該当する場合のみ、理由を出力して**即中断**する。それ以外は自律的に判断して続行する。

- 引数が空、または意味のあるタスク説明を含まない
- 引数がIssue番号（数値のみ・`#`付き数値・Issue URL）→ `/create-issue-from-issue-number` または `/update-issue` を案内して終了
- `post-issue-body` が失敗し、再試行しても解消しない

## 注意事項

- コードと `.pen` は変更しない
- Issue の作成とコメントは `post-issue-body` に任せ、本スキルから `gh issue create` を呼ばない
