---
name: fix-review-point
description: Address unresolved review comments on specified PR
argument-hint: "[pr-number]"
hooks:
  Stop:
    - matcher: ""
      hooks:
        - type: command
          command: node "${CLAUDE_PLUGIN_ROOT}/scripts/stop-servers.mjs"
---

# Fix Review Point

GitHub PR `$0` の未解決レビューコメントに対応し、動くことを確かめ、コミット・push・Resolve・description更新までを完遂する。

# Instructions

## GitHub アクセス

本文の `gh` コマンドを第一手段とし、使えなければ GitHub MCP へ切り替える。起動プロンプトにクラウド実行の指示がある場合だけ、MCP を先に使う。切り替えの手順、`gh` と MCP の対応表、MCP を使わない操作は `${CLAUDE_PLUGIN_ROOT}/references/github-access.md` にある。

## 実行モードの制約

本スキル固有のリスク: 本スキルは `claude-task-worker` の `cc-fix-onetime` ラベルをトリガーに自動起動され、ワーカーはスキルプロセスの同期完了を根拠に `cc-fix-onetime` の除去やコールバックコメント投稿を進める。処理未完のままターンを終えると、修正コミット未 push のまま Resolve だけ済まされたり、レビュー未対応のまま fix ラベルが外れて放置される状態壊れが起きる。

## スコープと出力の規律

- **指摘された範囲だけを直す**: レビュアーの指摘を解消する変更に限定し、周辺のリファクタ・命名整理・気づいた別の改善を足さない（レビュアーの意図から外れた差分はレビューをやり直させる）。気づいた点は修正せず最終報告に1行で挙げる
- **Issueの要件を正とする**: レビュー指摘（特に自動レビュー）はPRの差分しか見ておらず、Issueで確定した要件や確認事項への回答を知らない。`create-review-fix-plan` が「要件優先で対応しない指摘」に載せた指摘は実装せず、フェーズ5で該当スレッドへ要件・回答の該当箇所を引いて1-2行で返信する。プランの修正方針が要件と矛盾すると実装中に気づいた場合も同じ扱いにし、要件に無い挙動を足して指摘を解消しない。逆に、実装が要件を満たしていない点を突く指摘は、文面が軽くても対応する
- **指摘が誤りだと考えた場合**: 1-2行で根拠を添えてPRコメントに残し、そのうえで指摘の意図に沿って対応する（黙って無視・縮小・別物への置き換えをしない）。例外はIssueの要件・回答と矛盾する指摘で、これは上記のとおり対応せず返信だけを残す
- **最終報告は結論から**: 1文目で「何件の指摘に対応したか / どこで止まったか」を述べる

## フェーズ0: 事前チェックとPRチェックアウト

並列で以下を確認する。1つでも失敗したら、その場で原因を解消してから先に進むこと。

- クラウド実行では `pull_request_read`（method: `get`）を使う。
  `gh pr view $0 --json number,state,headRefName,isDraft,labels` でPRが存在し `OPEN` であることを確認する。CLOSED/MERGEDなら処理を中断。取得したラベル一覧は「修正点がない場合」の Epic PR 判定で使う（再取得しない）
- `gh pr checkout $0 >/dev/null 2>&1` でPRブランチをチェックアウト（ローカル作業ツリーへの checkout はリモート API では代替できないため `gh` のまま残す）。**クラウド実行時は実行しない** — セッションはワーカーが `--on-branch` で指定した PR の head ブランチ上で開始しており、`gh pr checkout` はクラウドでは GraphQL ゲートにより 403 で失敗する。`git rev-parse --abbrev-ref HEAD` が既に対象PRの head ブランチなら省略してよい
- **チェックアウトを省略した場合のfail-safe**: `git rev-parse --abbrev-ref HEAD` の値が、直前で取得済みの `headRefName` と一致することを確認する。一致しない場合は `--on-branch` が反映されていない想定外の状態のため、以降のフェーズ（修正コミット・force-push・Resolve）に進まずその場で中断する
- `pwd` で `.claude/worktrees/` 配下にいることを確認する。worktree外なら安全のため処理を中断する（デフォルトブランチで作業してはならない）。**ただし起動プロンプトに「このセッションはクラウド実行のため worktree を持たず、cwd はリポジトリルートである」旨の指示がある場合はこの確認をスキップする** — クラウド実行ではワーカーが worktree を作らないため常に worktree 外になる。ガードの目的である「デフォルトブランチで作業しない」は次の確認で担保する。指示が無く worktree 外でもある場合は従来どおり中断する（クラウドかもしれないという推測で続行しない）
- `bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh default-branch` でデフォルトブランチ名を取得し、`git rev-parse --abbrev-ref HEAD` の現在ブランチと一致する場合は中断する。デフォルトブランチ名の取得失敗も中断する（fail-safe）
- `git status --short` で未コミット変更があれば `git stash push -u -m "fix-review-point auto-stash $0"` で自動退避してから先に進む（ユーザーへの確認は行わない）

**完了条件**: worktree内（クラウド実行では上記のとおり免除）、PRブランチ（デフォルトブランチ以外）にチェックアウト済み、PR OPEN が確認できていること。

## フェーズ1: 修正プランの取得

`create-review-fix-plan` skill を `$0` で呼び出し、以下を取得する：
- 関連Issueの要件（`## Issueの要件（正）`）と、要件優先で対応しない指摘の一覧（コメントURL・根拠となる要件・回答の箇所）
- 未解決レビューコメントの一覧（コメント本文・対象ファイル・行番号）
- CIステータス（失敗ジョブと原因の要約）
- 修正タスクの一覧（目的・対象範囲・完了条件・依存関係付き）

**修正点がない場合**（要件優先で対応しない指摘だけが残った場合も含む。その場合はフェーズ5の返信を先に済ませる）: クラウド実行では `pull_request_read`（method: `get_status` / `get_check_runs`）を使う。
`gh pr checks $0` でCIの全チェックが Pass していることを確認する。チェックが失敗中の場合はマージせず、下記「修正点がないのにCIが失敗している場合」を実行して終了する。Pass している場合は、ステップ0で取得したラベル一覧で **Epic PR（`cc-epic-issue` ラベル付き）かどうか**を確認して分岐する:

- **Epic PR の場合**: マージするとデフォルトブランチへの集約反映（＝リリース）になるため、**マージしない**。`triage-pr` の Epic PR 判定と同じリリースゲートとして `cc-release-ready` ラベルのみを付与して終了する（関連Issueの連動Closeにも進まない）。

  ```bash
  gh pr edit $0 --add-label "cc-release-ready"
  ```

- **通常のPRの場合**: PRをマージする。`gh pr merge $0 --merge --delete-branch`（クラウド実行では `pull_request_write`（method: `merge`））で行う。マージ後、下記「マージ後の関連Issue連動Close」を実行して終了する。

### 修正点がないのにCIが失敗している場合

修正タスクが0件なのにCIが失敗している状態は、失敗の原因がこのPRの指摘の外（ベースブランチ由来・時刻依存のテストなど）にあることを意味する。ラベルを付けずに終えると、ワーカーが `cc-triage-scope` を戻し、`triage-pr` が同じ失敗を何度も評価し直す。そのため次の順で、人の判断とCI修正の作業を引き継いでから終了する。

1. `cc-need-human-check` を付与し、PRへ理由コメントを投稿する。ラベルは `bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh add-label $0 cc-need-human-check` で付ける（MCP の update は全置換なので使わない）。コメントは `gh pr comment $0 --body-file -`（クラウド実行では `add_issue_comment`）で行う。本文には、失敗チェック名、エラーの要点（ログの該当行を数行まで）、修正タスクが0件だったこと、CIの修正を手順2のIssueで扱うこと、ラベルを外せば `triage-pr` が再開することを書く
2. CI失敗を直すIssueを `create-issue` スキルで作成する。先に、同じ失敗（失敗チェック名やテストファイル名）を扱う open なIssueを検索する（`gh api -X GET search/issues -f q='repo:{owner}/{repo} is:issue is:open "<テストファイル名またはチェック名>"'`）。見つかった場合は新しく作らず、そのIssueへのリンクを手順1のコメントに足す（同じベース由来の失敗は複数のPRで同時に起きるため）。見つからなければ、`create-issue` に次の内容を含むタスク説明を渡す: 失敗チェック名、エラーの要点、失敗を確認したPR（`#$0`）とrun、このPRの変更とは無関係と判断した根拠。作成したIssueの番号は手順1のコメントに追記するか、追加コメントで残す
3. 最終報告に、付与したラベルと作成（または既存を参照）したIssueの番号を書く

### マージ後の関連Issue連動Close

PRのベースブランチがデフォルトブランチでない（`cc-epic-<N>` 等）場合、GitHub は `Closes #N` の関連Issueを自動で閉じない。マージする前に `${CLAUDE_SKILL_DIR}/linked-issues.md` を読み、その「マージ後」の手順で関連Issueを閉じる（ベースブランチはマージ前に控える）。閉じないと Epic のサブIssueが残り、`create-epic-pr` が起動しなくなる。

## フェーズ2: 直す

レビュアーの懸念が解消されるまで直す。進め方は自分で決めてよい。分担は `${CLAUDE_PLUGIN_ROOT}/references/implementation.md` に従う（`.pen` の編集は `pencil-design-updater` へ渡す）。

- **字面ではなく根本を直す**: 症状を隠すだけの修正にしない。指摘された問題と同じ種類のものがPRの差分の中に他にもあれば、まとめて直す（1か所ずつ直すと、残りが次のレビューで指摘されて往復が増える）
- 1つの指摘を複数の作業に分けたときは、すべて終わってから対応済みとして扱う（片方だけでResolveしない）

## フェーズ3: 動かして確かめる

`${CLAUDE_PLUGIN_ROOT}/references/verify.md` を読み、テスト・Lint を通したうえで、変更した箇所を実際に動かし、指摘された問題が起きなくなったことを確かめる。

## フェーズ4: コミットとpush

`commit-push` skill でコミット・push する。`git status --short` が空（要件優先で見送った指摘だけでコード変更が無い）なら、何もせずフェーズ5へ進む。push 後のCIは待たない。

## フェーズ5: Resolve と description 更新

**フェーズ4の push が完了してから（差分が無くフェーズ4を完了扱いにした場合はその時点から）このフェーズに入ること。** 本フェーズの Resolve は未解決スレッドを全件対象にするため、修正が push されていない段階で実行すると、対応していない指摘まで Resolve されてレビュー未対応のままマージされうる。フェーズ2〜4のいずれかで中断した場合は、Resolve を行わずに中断理由を報告して終了する。

1. 「要件優先で対応しない指摘」（フェーズ1の一覧と、実装中に矛盾と判定したもの）があれば、Resolve より先に各スレッドへ返信する。本文は「Issue #<N> の要件（または確認事項への回答）『<該当箇所の引用>』に従い、この指摘は反映しません」の1-2行。インラインスレッドは `gh api repos/{owner}/{repo}/pulls/$0/comments/<comment_id>/replies -f body=...`（クラウド実行では `add_reply_to_pull_request_comment`）で行う。会話コメント由来なら `gh pr comment $0`（MCP は `add_issue_comment`）で返す。返信せずに Resolve すると、要件を理由に見送った事実がGitHub上に残らず、後から「指摘を無視した」ようにしか見えない。MCP・フォールバックの両方で返信に失敗したインラインスレッドは thread ID（`PRRT_...`）を記録し、次の Resolve の対象から外す。失敗件数と thread ID は最終報告に含める
2. `resolve-pr-comments` skill を PR 番号 `$0`（返信に失敗したスレッドがあれば、続けてその thread ID を除外対象として列挙）を渡して呼び出し、対応済みのレビューコメントをすべてResolveする。Resolve に失敗したスレッドが報告された場合は、件数と thread ID を本スキルの最終報告にも引き継ぐ
3. 今回の修正内容を反映してPRのdescriptionを最新化する
   - `gh pr edit $0 --body "<更新後の本文>"` を使用
   - 変更点の要約と動作確認の結果（`verify.md` の「結果を残す」の形）を反映し、既存セクションとの整合性を保つ
   - **`## 修正履歴` セクションを必ず設ける**。既存のdescriptionに無ければ末尾に新規追加し、既にあれば追記する形で残す。各エントリは以下のフォーマットに従う:
     ```markdown
     ## 修正履歴

     ### YYYY-MM-DD: レビュー指摘対応（<件数>件）
     - <対応した指摘の要約1>（対応コミット: <commit hash 短縮>）
     - <対応した指摘の要約2>（対応コミット: <commit hash 短縮>）
     - 要件優先で見送り: <指摘の要約>（根拠: Issue #<N> の<要件・回答の箇所>）
     ```
     - 日付は `date +%Y-%m-%d` で取得した実行日を使用する
     - 過去のエントリは削除・改変せず、新しいエントリを上に追記する（新しいものが上）
     - 1件ごとに「何を指摘され、どう直したか」が読み手に伝わる粒度で書く
4. 最終報告として、対応した指摘の件数と要件優先で見送った指摘の件数、PRのURLを出力する。あわせて「委譲の内訳: <エージェント名 × 件数> / 直接編集 <件数>件（主な対象）」を1行で含める

## PRクローズ時の連動処理（共通ルール）

実行中にPRをクローズする判断に至った場合（指摘が別アプローチでの再実装を求めている、要件の陳腐化、別PRで対応済み、コンフリクト解消不能など）は、関連Issueも理由付きコメントを残して連動クローズする。PRだけ閉じてIssueを残すと、他の作業者が同じスコープに重複着手するため。手順は `${CLAUDE_SKILL_DIR}/linked-issues.md` の「PRクローズ時」に従い、最終報告にクローズした理由と代替手段を書く。
