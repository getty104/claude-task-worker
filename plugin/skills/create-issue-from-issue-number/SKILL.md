---
name: create-issue-from-issue-number
description: Re-analyze an existing GitHub Issue using its current title and body, refresh the implementation plan against the latest code state, and update the Issue in place. Use when the user provides an Issue number (numeric, `#`-prefixed, or Issue URL) and wants to regenerate the code analysis via the explore-agent subagent. For reflecting comment-driven updates, use update-issue. For creating a brand-new Issue from a natural-language task description, use create-issue.
argument-hint: "[Issue番号]"
hooks:
  Stop:
    - matcher: ""
      hooks:
        - type: command
          command: node "${CLAUDE_PLUGIN_ROOT}/scripts/stop-servers.mjs"
---

# Create Issue From Issue Number

引数のIssue番号をもとに、対象Issueの既存 title/body を入力として再度コード分析を行い、description をリフレッシュするスキル。Instructionsの順に最後まで自律的に実行する。

**自律実行原則**: ユーザーへの確認は行わず、本スキルの手順で決まらない判断は目的に照らして自分で決め、根拠を最終報告に残す。人の判断が必要なことは、最後にIssueへのコメントとして残す。中断条件に該当した場合のみ、理由を出力して終了する。

**入力範囲**: 引数は「Issue番号」のみ（数値のみ・`#`付き数値・Issue URL）。それ以外（自然言語のタスク説明など）は `/create-issue` を案内して終了する。

**update-issue との違い**: `update-issue` は対象Issueの**コメント全件**を入力として未反映事項を反映する。本スキルは**既存の title/body そのもの**を入力として explore-agent でコード分析をやり直し、実装プラン・影響範囲・直近関連変更などを最新のコード状態に refresh する。コメントを取り込みたい場合は `/update-issue` を使う。

**責務の分担**: 本スキルは「既存Issue取得・タスク内容理解・コード再分析・元の依頼内容の抽出」までを担い、「本文整形・投稿前チェック・変更ログと依頼内容ブロックの verbatim 再掲・`gh issue edit` 実行・依頼内容の事後検証」は `post-issue-body` スキルへ委譲する。本文テンプレート・変更ログ追記ルール・投稿前チェックリスト・heredoc 投稿コマンドは `post-issue-body` 側に集約されており、本スキル内では再記述しない。

**「依頼内容」の保持**: 再分析は `概要` `要件` `実装プラン` を書き換える（title もリフレッシュ対象になり得る）ため、元のIssueに人が書いた「原文の依頼」（＝実行前の title と description）を `<details><summary>依頼内容</summary>` の**折りたたみブロック**として verbatim で残す（Issueを開いた直後に見えるべきは再分析結果で、原文はデフォルト非表示・展開可能が実用的なため）。抽出・引き継ぎの詳細ロジックはステップ1.5（繰り返し実行されても初回の依頼原文＝title と body の両方が固定される）。

# Instructions

## GitHub アクセス

本文の `gh` コマンドを第一手段とし、使えなければ GitHub MCP へ切り替える。起動プロンプトにクラウド実行の指示がある場合だけ、MCP を先に使う。切り替えの手順、`gh` と MCP の対応表、MCP を使わない操作は `${CLAUDE_PLUGIN_ROOT}/references/github-access.md` にある。

## 実行モードの制約

本スキル固有のリスク: 本スキルは `claude-task-worker` の `create-issue` ワーカー（`cc-triage-scope` ラベル）から自動起動され、ワーカーはスキルプロセスの同期完了を根拠にラベル遷移（例: `cc-issue-created` 付与）を進める。処理が未完のままターンを終えると、description 更新前にラベルが遷移して triage 系スキルが古い状態で起動される、`post-issue-body` の投稿完了前に別ワーカーが動き出す、といった状態壊れが起きる。

## 生成する description のスコープと分量

description は人間がレビューし、後続の `exec-issue` が実装スコープとして読む成果物である。**元の依頼にある要求を最新のコード状態へ翻訳する**のが本スキルの仕事であり、要求を増やす場ではない。

- **依頼に無い要件・タスクを足さない**: 再分析中に気づいた別の改善（周辺のリファクタ、テスト整備など）を要件や実装プランへ混ぜない。実装スコープが膨らみ、`exec-issue` が依頼外の変更を行う起点になる。気づいた改善は最終報告に1行で挙げる
- **依頼の範囲を狭めない**: 元の依頼が示す範囲（列挙された項目・選択肢、「など」「すべて」「全〜」「共通」の及ぶ先、対象の画面・データ・状態）を、要件・実装プランで絞って書かない。ここで書いた範囲は後段で依頼者の判断と取り違えられ、依頼者の確認を経ずに狭い実装が確定するため。範囲が曖昧なら、原文に当てはまるものをすべて含める
- **実装プランは3〜7ステップ**を目安に、各ステップ1〜2行で書く。コード断片の貼り付け・逐条の手順書化はしない（実装判断は `exec-issue` とサブエージェントの責務）
- **各セクションは内容がある分だけ書く**: 「概要」は1〜3行、「影響範囲」は主要ファイル最大10件、「参照情報」「直近関連変更」は該当があるものだけ。埋めるための無内容な行・言い換えを書かない
- 最終報告は結論から1〜3行（詳細は「5. 最終報告」）

## フェーズ0: 引数判定と事前チェック

### 0-1. 引数の妥当性確認

`$0` が以下のいずれかに該当することを確認し、Issue番号を抽出する。判定は機械的に行う。

- 数値のみ（例: `123`）
- `#`付き数値（例: `#123`）
- GitHubのIssue URL（`.../issues/<番号>`）

該当しない場合（自然言語のタスク説明など）は、「このスキルは既存Issueの再分析専用です。新規Issueを作成するには `/create-issue <タスク内容>` を使ってください」と出力して終了する。引数が空の場合も中断する。

### 0-2. 作業ディレクトリの確認

`pwd` を実行し判定する。worktreeを**新たに作成しない**こと。

- `.claude/worktrees/` 配下にいる → そのworktree内で作業
- それ以外（リポジトリのルート等）→ その場で作業

### 0-3. リモート同期とベースブランチ（分析のターゲットブランチ）の確定

分析の基準になるブランチを次で決める。値の読み方は `${CLAUDE_PLUGIN_ROOT}/references/issue-analysis.md` の「ベースブランチ」に従う。

```bash
git fetch --prune || true

BASE_BRANCH=$(bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh base-branch "$0"); BASE_RC=$?
echo "BASE_BRANCH=${BASE_BRANCH} (exit ${BASE_RC})"
```

**完了条件**: Issue番号が確定し、作業ディレクトリと `BASE_BRANCH` が特定されていること。

---

## 1. 既存Issueの取得

引数から抽出したIssue番号で対象Issueを取得する。

```bash
gh issue view $0 --json number,title,state,labels,body,url
```

`state` が `CLOSED` の場合は更新せず、その旨を報告して終了する。

本文・コメントに画像や資料への**リンク**がある場合は、リンク先を開いて内容を確認する（テキストだけでは伝わらない仕様 — UIの見た目・エラー画面・図など — が判断に必要なことがあるため、URLを見て終わりにしない）。手段は `${CLAUDE_PLUGIN_ROOT}/references/external-links.md` に従う。

本文・コメントに**直接添付された画像**（`github.com/user-attachments/...` / `user-images.githubusercontent.com`）は、`bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh fetch-attachments <Issue番号> "$(mktemp -d)"` でダウンロードし（出力は「保存先パス<TAB>添付元の html_url」）、保存先を `Read` で開いて内容を確認する。添付 URL を直接開かない（クラウドでは 403。詳細は `${CLAUDE_PLUGIN_ROOT}/references/github-access.md` の「画像・添付ファイル」）。取得に失敗した場合は、推測で補わず「添付は取得不可（理由）」と報告に明記し、確認できた範囲で処理を続行する。

なお、変更ログの verbatim 再掲用の既存本文取得は `post-issue-body` が `mode=edit` で再度行うため、本ステップの body は分析用途で使い、`post-issue-body` へは Issue 番号だけを伝えればよい。

**完了条件**: 既存の title・body・labels が取得でき、`state` が `OPEN` であること。

## 1.5. 「依頼内容」の抽出と保持

ステップ1で取得した title と body から、次のリフレッシュにも引き継ぐ「依頼内容」（原文の title＋description）を確定させる。この内容を**ステップ4で post-issue-body の `sections.依頼内容` にそのまま渡す**と、本文の先頭に `<details><summary>依頼内容</summary>` の折りたたみブロックとして描画される。

判定ロジックは以下（機械的に判定する）:

1. **既存bodyに `<details><summary>依頼内容</summary>` ブロックが存在する場合**（前回実行済み、新フォーマット）
   - `<summary>依頼内容</summary>` の閉じタグ直後から `</details>` の直前までを**中身だけ verbatim** で切り出し、「依頼内容」とする（タグ自体は含めない。`post-issue-body` 側で再付与される）。先頭・末尾の空行1つは正規化してよいが、内部の空白行はトリムしない（原文の保持を優先）。
   - このブロックには前回実行時の「タイトル」行と原文bodyの組が入っているため、そのまま再掲すれば初回の title が失われない。今回 title を書き換える場合でも、ブロック内の元タイトルは触らない。
2. **既存bodyに旧フォーマットの `## 依頼内容` 見出しがある場合**
   - 見出し直後から次の `## ` 見出しまたはEOFの直前までを**中身だけ verbatim** で切り出す。折りたたみブロックへの詰め替えは `post-issue-body` 側が行う。
3. **どちらも存在しない場合**（初回実行 or 完全な旧フォーマットの Issue）
   - 「元のタイトル」と「元のbody」の両方を verbatim で結合したものを「依頼内容」とする。フォーマットは次のとおり固定（次回抽出時に人が原文を判別しやすくするためと、`post-issue-body` の投稿前チェック（テンプレート外の `##` 見出し禁止）に抵触させないため、`##` は使わず太字ラベルで表現する）:

     ```markdown
     **元のタイトル**: <ステップ1で取得した title を verbatim>

     <ステップ1で取得した body（末尾の変更ログブロックがあれば除外）を verbatim>
     ```

     - title 行と body の間には必ず1行の空行を入れる（次回抽出時の「タイトル行 vs body 冒頭」の混同防止のため）。
     - body末尾の `<details><summary>変更ログ</summary> ... </details>` ブロックがある場合はそのブロックだけを除外する（変更ログは `post-issue-body` が別途 verbatim 再掲するため、二重掲載を防ぐ）。
     - body に他のセクション見出し（`## 概要` 等）が含まれていても構造には手を入れず、変更ログブロック以外はそのまま含める。初回のみセクションが重複し得るが、以降は 1 のパスに落ちて安定し、原文はデフォルト折りたたみで隠れる。
4. **抽出結果が空文字列になった場合**（title が空文字で、かつ body も空 or 変更ログのみ、という極端なケース）— `sections.依頼内容` は渡さない（`post-issue-body` は該当ブロックを本文から省略する）。

**完了条件**: 抽出済みの「依頼内容」文字列が確定していること（空でも可）。初回実行時は先頭行が `**元のタイトル**: ` で始まり、その後に空行を挟んで原文bodyが続く形になっていること。

## 2. タスクの分析（参考情報の収集）

ステップ1で取得した title/body（依頼内容ブロックの原文を含む）をタスク説明として扱う。`${CLAUDE_PLUGIN_ROOT}/references/issue-analysis.md` を読み、要件ルール、関連する `docs/`・デザインファイル、結論を左右する外部リンクの順に確認する。無いものは飛ばす。

## 3. コードの分析（explore-agent サブエージェントを使用）

explore-agent サブエージェントを起動し、以下を取得する。スコープは「既存Issueの title/body に記述されている内容」を基準にする。サブエージェントへのプロンプトには**ステップ0-3で確定した `BASE_BRANCH` をターゲットブランチとして明示**し、「現在の作業ディレクトリのコード状態が基準であり、デフォルトブランチとの差分は論点にしない」ことを伝える。Agent ツールの `effort` は**毎回指定する**（explore-agent は定義に effort を持たない。基準は `${CLAUDE_PLUGIN_ROOT}/references/agent-effort.md`）。影響範囲と類似実装の洗い出しは `medium`、Issue が複数モジュールにまたがる・呼び出し関係を複数段たどらないと影響範囲が決まらない場合は `high`。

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

既存の description に `## UIデザイン` セクションがある場合は、`post-issue-body` がそのまま保持する（`ui_design` では上書きされない）。

**完了条件**: 要件・実装プラン・影響範囲を書けるだけの材料が揃い、直近の関連変更を確認できていること。実装プランを左右しない不足は「不明」として次に進む。

## 4. post-issue-body スキルで Issue を更新

ステップ1〜3の分析結果を **以下の YAML ブロックの形でそのまま args として** Skill tool で `post-issue-body` を起動する（`post-issue-body` は args を YAML として機械的にパースする規約）。

```yaml
mode: edit
issue_number: <ステップ1で確定した番号>
title: <更新後タイトル — 変えない場合はステップ1で取得した既存タイトルを再掲>
sections:
  依頼内容: |
    <ステップ1.5で抽出した依頼内容（原文）を verbatim。抽出結果が空ならキーごと省略>
  概要: |
    （1-3行、再分析結果を反映）
  要件: |
    - ...
    （無ければ "なし"）
  参照情報: |
    - ドキュメント: `<path>` — <説明>
    - 外部: <URL> — <参照した要点>
    （ステップ2で読んだ参照・辿った外部リンク、無ければ "なし"）
  直近関連変更: |
    - `<commit hash>` <subject> — <影響>
    （ステップ3で確認した結果、無ければ "該当なし"）
  実装プラン: |
    1. （再分析後の最新版）
  影響範囲: |
    - `<path>` — <概略>
ui_design:  # 任意。実パスまで確定できた場合のみ。確定できなければキーごと省略する
  design_file: <リポジトリに実在する `.pen` の実パス>
  snapshots:  # 任意。対応する snapshots/ 配下のPNGが分かる場合のみ
    - <PNG パス>
  design_pr: <デザインPR番号>  # 任意。分かる場合のみ
new_changelog_entry: explore-agent再分析で実装プランと影響範囲を更新  # 再分析で変えた点を1行
confirmation_items: |  # 人へ渡す項目のみ。0件ならキーごと省略
  1. **<人がそのまま答えられる問い>**
     - 調査済みの事実: ...
     - 決まらない理由: ...
     - 選択肢: ...
```

`sections.依頼内容` にはステップ1.5で抽出した文字列をそのまま渡す。改行やインデントを含む場合は YAML の `|` ブロックスカラーで表現し、勝手に整形・要約しないこと（原文の verbatim 保持が目的）。

Skill tool 呼び出しは `Skill(skill='post-issue-body', args=<上記YAML文字列>)`（必要なら plugin namespace 付きで `claude-task-worker:post-issue-body`）。args は改行を含む複数行文字列としてそのまま渡す。`post-issue-body` の責務範囲（既存本文の再取得と変更ログの verbatim 再掲・テンプレートに沿った本文組み立てと投稿前チェック・`gh issue edit`・依頼内容ブロックの事後検証・人へ渡す確認事項のコメント投稿）は本スキルから重複して実行しない。完了後、Issue URL、人へ渡した確認事項の有無、依頼内容ブロックの検証結果が返ってくる。

## 5. 最終報告

`post-issue-body` から返ってきた Issue URL、人へ渡した確認事項の有無、依頼内容ブロックの検証結果を1-3行で報告して終了する。

---

## 中断条件

以下のいずれかに該当する場合のみ、理由を出力して**即中断**する。それ以外は自律的に判断して続行する。

- 引数が空、または Issue 番号として解釈できない（自然言語のタスク説明など）→ `/create-issue` を案内して終了
- `gh issue view` で対象 Issue が見つからない
- `gh issue view` の結果が `CLOSED`
- `post-issue-body` が失敗し、再試行しても解消しない
- 依頼内容ブロックの検証結果が `未一致（要手動確認）` だった場合 → Issue URL と、返却された原文の全文を出力して終了する

## 注意事項

- コードと `.pen` は変更しない
- Issue の更新とコメントは `post-issue-body` に任せる
