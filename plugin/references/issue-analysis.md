# Issue 分析の共通ルール

`create-issue` / `create-issue-from-issue-number` / `update-issue` / `answer-issue-questions` が調査に入る前に読む。確認事項を残すかどうかの判定は `human-decision-items.md` にある。

## ベースブランチ（調査のターゲット）

サブIssue（parent を持つIssue）の作業ブランチは `cc-epic-<parent番号>` から派生し、実装PRもそこへ向く。そのため調査の基準はデフォルトブランチではなく、スキルの手順で求めた `BASE_BRANCH` になる（`create-issue` は新規起票で対象のIssueが無いので、`BASE_BRANCH=$(bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh default-branch)` とする）。

- 今の作業ディレクトリのコードが基準。デフォルトブランチにまだ入っていないことを問題として扱わない
- Epic PR（`cc-epic-<N>` → デフォルトブランチ）の未マージは Epic フローの正常状態。確認事項・リスク・推奨アクションのどれにも書かない
- epic ブランチへマージ済みの兄弟サブIssueの変更は、既にあるコードとして扱う
- 未マージの関連PRは base が `BASE_BRANCH` のものだけを見る
- `BASE_RC=3`（parent を取得できず、推定値が返った）なら、未マージPRを根拠にした確認事項・回答を書かず、その旨を最終報告に1行残す

`git rebase` / `git pull` は実行しない（コードを変更しないスキルなので、`git fetch` の失敗も無視して続ける）。

## 要件ルール（`.claude/requirements/`）

過去のIssueで人が決着させた判断が要件タイプ別に集約されている。コード調査より先に読む。

1. `.claude/requirements/README.md`（カテゴリ一覧）を読む。無ければこの節を飛ばす
2. 関係するカテゴリのファイルだけを読む

- 該当するルールがあれば結論として採用し、確認事項にしない。根拠に `.claude/requirements/<file>.md` のルール名を書く
- 依頼・Issue本文がルールと矛盾する場合は、依頼・本文を優先する。確認事項にはせず「本Issueでは〜のため既存ルール『〜』とは異なる扱いとする」と1行残す
- このディレクトリは編集しない（更新は `update-requirement-rules` の担当）

## 外部リンク

本文・コメント・ドキュメント・調べたコードに出てくる URL のうち、結論を左右するものは中身まで読む。リンク先に答えがある論点を「不明」や確認事項にしない。手段と範囲は `external-links.md` に従う。

- 使ったリンクは「参照情報」（回答では「根拠」）に `<URL> — <参照した要点>` で残す
- 読めなかったリンクは「`<URL>` は取得不可（理由と試した手段）」と書き、推測で埋めない

## 直近の関連変更

既に実装済みの作業や進行中の作業と重複したプランを書かないために確認する。

- 対象ファイルごとに `git log --oneline -10 <file>`
- 未マージの関連PR: `gh pr list --search "<file>" --state open --json number,title,baseRefName --jq ".[] | select(.baseRefName == \"${BASE_BRANCH}\")"`（クラウド実行では `search_pull_requests`）
- 大きな変更や関連PRがあれば「直近関連変更」に書き、実装プランが重複していないか確かめる。無ければ「該当なし」

## 参照デザイン（`## UIデザイン` セクション）

UIを変更する依頼が、実装対象のデザインを一意に指していて（`.pen` のパス、デザインファイル名、デザインPR番号など）、かつ `git ls-files '*.pen'` で実パスを確定できた場合だけ、`post-issue-body` へ `ui_design` を渡す（`design_file` は必須。スナップショットとデザインPR番号は分かる場合だけ）。`triage-created-issue` はこのセクションの実パス行だけを「デザイン確定済み」の根拠にし、無ければデザイン先行フローへ振り分ける。

デザインが未確定、または実パスを確定できない場合は `ui_design` ごと省く。推測でパスを書くと、存在しないデザインを参照したまま実装へ進む。依頼が指すデザインが見つからなかったときは、その旨を「参照情報」に1行残す。

## デザインファイル（`.pen`）

平文JSONなので `Read` / `jq` で読める（構造は `pen-format.md`）。レイアウト解決後の値やスクリーンショットが要るなら `inspect-pencil-node` スキルを使う。

分析系スキルは `.pen` を編集しない。変更が必要だと分かったら「`<対象 .pen>` の更新が必要。`cc-create-ui-design` のデザイン先行フローで行い、実装PRでは編集しない」と実装プラン（回答では回答本文）に書く。`exec-issue` は `.pen` を編集しないので、実装セッションに `.pen` を編集させる指示は書かない。

## E2Eテスト

E2Eテストがあり（`playwright.config.*` / `cypress.config.*` 等の設定、`e2e/` 等のディレクトリ、`test:e2e` 等の scripts のいずれか）、変更がユーザー操作フローに影響する場合は、「該当フローのE2Eテストの追加・更新」を実装プランに、対象テストのパスを影響範囲に入れる。E2Eテストが無ければ、依頼が明示しない限り基盤の導入を書かない。
