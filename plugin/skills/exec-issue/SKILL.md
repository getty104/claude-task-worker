---
name: exec-issue
description: Execute tasks based on GitHub Issue content
argument-hint: "[issue-number]"
hooks:
  Stop:
    - matcher: ""
      hooks:
        - type: command
          command: node "${CLAUDE_PLUGIN_ROOT}/scripts/stop-servers.mjs"
---

# Execute Issue

GitHub Issue `$0` の要件を満たす変更を実装し、動くことを確かめ、PRを作成するまでを完遂する。

# Instructions

## GitHub アクセス

本文の `gh` コマンドを第一手段とし、使えなければ GitHub MCP へ切り替える。起動プロンプトにクラウド実行の指示がある場合だけ、MCP を先に使う。切り替えの手順、`gh` と MCP の対応表、MCP を使わない操作は `${CLAUDE_PLUGIN_ROOT}/references/github-access.md` にある。

## 実行モードの制約

本スキルは `cc-exec-issue` ラベルから自動起動され、ワーカーはプロセスの終了を見て `cc-in-progress` を外し `cc-pr-created` を付ける。途中でターンを終えると、PRが無いままラベルだけが進む。フェーズ5で `cc-need-human-check` を付けた場合は、PRが無いものとして扱われる。

## CI を待たない

**PR の CI（GitHub Actions の結果・CI が PR に投稿するコメント）は本スキルの完了条件ではない。** PR を作成したらその時点で終える。CI の確認は `triage-pr` の担当で、CI が落ちれば `triage-pr` が結果を読んで直す。本スキルが CI を待つと、その間ワーカーのタスクが実行中のまま張り付き、同じ確認を二重に行うことになる。

- `gh pr checks --watch` / `gh run watch` / workflow run や PR コメントのポーリング / `sleep` を挟んだ待機など、CI の完了を待つ操作をしない
- description の完了条件・実装プランが CI の結果を前提にしている場合（例:「CI が PR に投稿する結果を見てから値を書く」「CI の出力が差分なしであること」）も、**CI を待って続きを書くのではなく**、ローカルで得られる情報（コード・ドキュメント・ローカルで実行できるテスト/コマンド）だけで書ける最善の最終形で PR を作って終える。CI の結果を反映する作業は、CI を受けて修正する `triage-pr` へ引き渡す
- **PR は「そのままマージされてもよい最終形」で作る**。CI の出力を採るためだけの一時ファイル・暫定定義など、途中段階のまま PR を残さない。途中段階は CI が通ってしまうことがあり、その場合 `triage-pr` がそのままマージする。値が確定できない箇所は根拠のある推定値で書き、誤っていれば CI が落ちる側に倒す（落ちれば `triage-pr` が直す）
- CI の結果に依存して未検証のまま残した点（推定で書いた値・CI でしか確認できない完了条件）は、PR body と最終報告に列挙する

## スコープ

- 満たすのは Issue の要件と受け入れ基準。実装プランは出発点で、要件をよりよく満たす方法が見つかれば変えてよい（変えた点と理由をPR本文に書く）
- 要件に無い改善は実装せず、最終報告に1行で挙げる。Issueが間違っていると考えた場合も、指摘を1-2行書いたうえで依頼どおりに完遂する
- `.pen` は編集しない（読み取りは可）。デザインの変更は `cc-create-ui-design` のデザイン先行フローの担当で、実装PRで触るとデザインの合意を迂回する。変更が必要だと分かった場合の扱いは `${CLAUDE_SKILL_DIR}/ui-design.md` に従う

## フェーズ0: 事前チェック（必ず最初に実施）

並列で以下を確認する。

- `pwd` で `.claude/worktrees/` 配下にいることを確認する。worktree外なら **中断** し、理由を出力して終了する（デフォルトブランチで作業してはならない）。**ただし起動プロンプトに「このセッションはクラウド実行のため worktree を持たず、cwd はリポジトリルートである」旨の指示がある場合はこの確認をスキップする** — クラウド実行ではワーカーが worktree を作らないため常に worktree 外になる。ガードの目的である「デフォルトブランチで作業しない」は次の確認で担保する。指示が無く worktree 外でもある場合は従来どおり **中断** する（クラウドかもしれないという推測で続行しない）
- `bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh default-branch` でデフォルトブランチ名を取得し、`git rev-parse --abbrev-ref HEAD` の現在ブランチと比較する。一致する場合は **中断**。デフォルトブランチ名の取得に失敗した場合も **中断** する（fail-safe）
- `gh issue view $0 --json number,title,state,labels` でIssueが存在し `OPEN` であることを確認する。CLOSEDなら **中断**
- `git status --short` で未コミット変更を確認する。存在する場合は `git stash push -u -m "exec-issue auto-stash $0"` で自動退避し、その旨を最終報告に明記する
- `cc-ui-design-ready` ラベルが付いている、または description に `## UIデザイン` セクションがある場合は `${CLAUDE_SKILL_DIR}/ui-design.md` を読み、その「デザイン参照の欠落検出」をここで実施する

**完了条件**: worktree内（クラウド実行では上記のとおり免除）、デフォルトブランチ以外のブランチ、Issue OPEN、作業ツリーがクリーンであること。加えて、`cc-ui-design-ready` が付いている場合は `ui-design.md` の欠落検出を通過していること。

## フェーズ1: Issueを読む

`Skill(skill='claude-task-worker:read-github-issue', args='$0')` で、要件・受け入れ基準・作業の分け方・使うべきスキルを得る。`## UIデザイン` セクションがあれば `${CLAUDE_SKILL_DIR}/ui-design.md` に従う。

着手の前に、対応が不要でないかを確かめる。次のどれかを**根拠（コミット・PR・Issue・ファイルの該当箇所）付きで確認できた**場合だけ、実装せずにフェーズ4の「コード変更がない場合」へ進む。根拠の無い「たぶん不要」では止めない。実装の途中で不要だと分かった場合も同じ手順で終える。

- 要件がベースブランチで既に満たされている
- 同じ内容を扱う別のIssue/PRがあり、そちらで対応される
- 対象の機能が削除された、または前提が変わって依頼が意味を失っている

## フェーズ2: 実装する

受け入れ基準を満たすまで実装する。進め方は自分で決めてよい。分担は `${CLAUDE_PLUGIN_ROOT}/references/implementation.md` に従う。

Issueがスキルの実行を求めている作業（「`○○` スキルを実行する」など）は、サブエージェントへ渡さず自分で `Skill` ツールから呼ぶ。手順をまねて代わりに実装すると、フックやラベル操作などの副作用が抜ける。呼んでも失敗する場合は、失敗ログを最終報告に書いて先へ進む。

## フェーズ3: 動かして確かめる

`${CLAUDE_PLUGIN_ROOT}/references/verify.md` を読み、テスト・Lint を通したうえで、変更した機能を実際に動かして受け入れ基準を1つずつ確かめる。実行したことと見えた結果は、フェーズ5でPR本文に書く。

## フェーズ4: 変更の有無で分岐

まず差分の基準ブランチ（`BASE_BRANCH`）を決定する。Issue `$0` が parent（Epic Issue）を持つ場合、worktree は `cc-epic-<parent番号>` ブランチ派生のため epic ブランチを基準にする。デフォルトブランチを基準にすると、epic ブランチへマージ済みの**他サブIssueの差分が混ざり**、コード変更の有無を誤判定する（create-pr スキルのベースブランチ決定と同じ確定的導出を用いる）。

`gh-compat.sh base-branch` が parent の `cc-epic-<N>` → worktree の upstream → デフォルトブランチの順で決める。`--strict` を付け、parent を取得できないときは中断する（誤った基準で「コード変更なし」と判定すると、実装が必要なIssueを閉じてしまうため）。

```bash
BASE_BRANCH=$(bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh base-branch "$0" --strict) \
  || { echo "failed to resolve the base branch" >&2; exit 1; }

git status --short
git diff "origin/${BASE_BRANCH}..HEAD" --stat
```

- **コード変更がない場合（PRを作成しない場合）**:
  1. Issueに調査結果を構造化したコメントを投稿する。コメントは以下のテンプレートに従い、`gh issue comment $0 --body-file -` にヒアドキュメントで渡す（Markdownの体裁を保つため）。
     ```markdown
     ## 調査結果サマリ
     <Issue要件に対して何を確認したか 1-3行>

     ## コード変更が不要と判断した理由
     <根拠。既に実装済み・要件が再現しない・別Issueでカバー済み等を具体的に>

     ## 確認したファイル / 参考情報
     - <パスやリンクを列挙。なければ「該当なし」>
     ```
  2. コメント投稿の成功を確認した上で `bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh close-issue $0 not_planned` を実行する（`gh issue close` は GraphQL 経由でクラウドセッションのゲートに掛かるため使わない）。コメントに失敗した場合はクローズせず、失敗ログを最終報告に含めて終了する（説明なしでクローズしない）
  3. 最終報告に「PR未作成・Issueクローズ済み」と判断理由を明記して処理終了
- **コード変更がある場合**: フェーズ5へ

## フェーズ5: コミットとPR作成

1. `commit-push` skill でコミット・push する
2. `create-pr` skill でPRを作る。**args には Issue 番号だけを渡す**（`Skill(skill='claude-task-worker:create-pr', args='$0')`）
3. PRが実在することを確かめる

   ```bash
   PR_NUMBER=$(bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh pr-for-branch)
   ```

**PRがある場合**: 本文に動作確認の結果を書き足す（`verify.md` の「結果を残す」の形。テンプレートにテスト結果の欄があればそこへ、無ければ末尾へ）。CIで確かめるしかない点と、実装プランから変えた点もここに書く。既存の本文と `Closes` の行は消さない。

```bash
OWNER_REPO=$(bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh owner-repo)
BODY_FILE=$(mktemp)
gh api "repos/${OWNER_REPO}/pulls/${PR_NUMBER}" --jq .body > "$BODY_FILE"
# $BODY_FILE を編集してから
gh api -X PATCH "repos/${OWNER_REPO}/pulls/${PR_NUMBER}" -F body=@"$BODY_FILE" --jq .html_url
```

PRのURLを報告して終える（書き足しに失敗しても、PRはあるので結果を最終報告に書いて終えてよい）。

**PRが無い場合**（理由は問わない。上のコマンドは取得エラーでも非0になるので、`gh pr list --head` か `list_pull_requests` でも無いことを確かめる）:

1. `cc-need-human-check` を付ける: `gh issue edit $0 --add-label "cc-need-human-check"`（ワーカーが `cc-pr-created` を付けるのを止める）
2. `${CLAUDE_SKILL_DIR}/pr-not-created.md` のテンプレートで、原因・現在の状態・人に必要な対応をIssueにコメントする
3. 「PR未作成・`cc-need-human-check` 付与済み」と原因を報告して終える

## 最終報告

1文目で、何を実装したか、またはどこで止まったかを述べる。続けて、動作確認の結果、確かめていない点、自分で決めたこと、「委譲の内訳: <エージェント名 × 件数> / 直接編集 <件数>件」を書く。
