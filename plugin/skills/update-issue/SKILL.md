---
name: update-issue
description: Update an existing GitHub Issue based on the issue number. Reads the description and all comments, investigates and answers any unanswered questions (replying in a comment), and reflects the answers and every other settled item into the description. Settles remaining ambiguities itself and posts only the items a human must decide as a follow-up comment.
argument-hint: "[Issue番号]"
hooks:
  Stop:
    - matcher: ""
      hooks:
        - type: command
          command: node "${CLAUDE_PLUGIN_ROOT}/scripts/stop-servers.mjs"
---

# Update Issue

引数のIssue番号をもとに、Issueのコメントを全件読み取り、未回答の質問・確認事項に答え、まだdescriptionに反映されていない事項を反映するスキル。

**責務の分担**: 本スキルは「既存Issueとコメントの取得・未反映事項と未回答の質問の抽出・コード分析・質問への回答コメント・判明した依存関係の既存Issueへの relationships 反映」までを担う。「本文整形・投稿前チェック・既存変更ログ/既存依頼内容ブロックの verbatim 再掲・`gh issue edit` 実行・依頼内容の事後検証」は `post-issue-body` スキルへ委譲する。本文テンプレート・変更ログ追記ルール・投稿前チェックリスト・heredoc 投稿コマンドはすべて `post-issue-body` 側に集約されているため、本スキル内では再記述しない。

**「依頼内容」の扱い**: 本スキルは**依頼内容ブロック（`<details><summary>依頼内容</summary>`）を新規作成しない**。既存bodyを丸ごと依頼内容として複写すると、更新後 description で元本文と反映後本文が二重に残るため（「人が最初に書いた原文」を残す用途は `create-issue-from-issue-number` の責務）。ただし既に依頼内容ブロックが存在する Issue（旧フォーマットの裸の `## 依頼内容` 見出しも含む）では、その中身を verbatim で引き継ぐ（旧フォーマットは `post-issue-body` 側が折りたたみブロックへ詰め替える）。コメントで依頼内容そのものの書き換え要望が来ても依頼内容ブロックは書き換えず、コメント由来の変更は `概要` `要件` `実装プラン` 側で反映する。

# Instructions

## GitHub アクセス

本文の `gh` コマンドを第一手段とし、使えなければ GitHub MCP へ切り替える。起動プロンプトにクラウド実行の指示がある場合だけ、MCP を先に使う。切り替えの手順、`gh` と MCP の対応表、MCP を使わない操作は `${CLAUDE_PLUGIN_ROOT}/references/github-access.md` にある。

## 実行モードの制約

本スキル固有のリスク: 本スキルは `claude-task-worker` の `cc-update-issue` ラベルをトリガーに自動起動され、ワーカーはスキルプロセスの同期完了を根拠に `cc-update-issue` を外す。処理が未完のままターンを終えると、後続の `triage-created-issue` / `exec-issue` などが古い description を前提に起動されてしまう。

## 更新のスコープと分量

description は人間がレビューし、後続の `exec-issue` が実装スコープとして読む成果物。本スキルの仕事は**コメントで確定した未反映事項と、未回答の質問への答えを description へ反映する**ことであり、要求を増やす場ではない。

- **コメントにも質問にも無い要件・タスクを足さない**: 反映作業中に気づいた別の改善（周辺のリファクタ、テスト整備など）を要件や実装プランへ混ぜない。実装スコープが膨らみ、`exec-issue` が依頼外の変更を行う起点になる。気づいた改善は最終報告に1行で挙げる
- **未反映事項に関係しないセクションは既存の記述を維持する**: 言い換え・体裁の整え直しだけの書き換えは、人間のレビュー差分を増やすだけで情報を足さない
- **各セクションは内容がある分だけ書く**: 埋め草・同内容の言い換えを書かない
- 最終報告は結論から1〜3行（何を反映し、何に答えたか / 対象0件で更新をスキップしたか）

## 実行ステップ

### 1. 作業ディレクトリの確認とベースブランチ（分析のターゲットブランチ）の確定

`pwd` で現在地を確認する。`.claude/worktrees/` 配下にいればそのworktree内で、それ以外ではその場で作業する。worktreeを新たに作成しないこと。

分析の基準になるブランチを次で決める。値の読み方は `${CLAUDE_PLUGIN_ROOT}/references/issue-analysis.md` の「ベースブランチ」に従う。

```bash
git fetch --prune || true

BASE_BRANCH=$(bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh base-branch "<Issue番号>"); BASE_RC=$?
echo "BASE_BRANCH=${BASE_BRANCH} (exit ${BASE_RC})"
```

### 2. 既存Issueの取得

引数から先頭のIssue番号を取り出し、そのIssueを取得して現在の内容を確認する。

```bash
gh issue view <Issue番号> --json number,title,state,labels,body,url
```

変更ログの verbatim 再掲用の既存本文取得は `post-issue-body` が `mode=edit` で再度行うため、本ステップの body は分析用途（差分検出）で使い、`post-issue-body` へは Issue 番号だけを伝えればよい。

#### コメントの取得（必須）

コメント全件が更新の主な入力になるため、必ず併せて取得する。

```bash
gh issue view <Issue番号> --comments
```

本文・コメントに画像や資料への**リンク**がある場合は、リンク先を開いて内容を確認する（テキストだけでは伝わらない仕様 — UIの見た目・エラー画面・図など — が判断に必要なことがあるため、URLを見て終わりにしない）。手段は `${CLAUDE_PLUGIN_ROOT}/references/external-links.md` に従う。

本文・コメントに**直接添付された画像**（`github.com/user-attachments/...` / `user-images.githubusercontent.com`）は、`bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh fetch-attachments <Issue番号> "$(mktemp -d)"` でダウンロードし（出力は「保存先パス<TAB>添付元の html_url」）、保存先を `Read` で開いて内容を確認する。添付 URL を直接開かない（クラウドでは 403。詳細は `${CLAUDE_PLUGIN_ROOT}/references/github-access.md` の「画像・添付ファイル」）。取得に失敗した場合は、推測で補わず「添付は取得不可（理由）」と報告に明記し、確認できた範囲で処理を続行する。

### 3. タスクの分析

ステップ2で取得したコメント全件を時系列で読み、確認事項への回答・仕様変更・追加要望などを洗い出したうえで既存descriptionと突き合わせ、**まだ反映されていない事項**を今回の更新対象とする。

あわせて、**未回答の質問・確認事項**を次の2箇所から集め、更新対象に加える。

- コメント: 人が書いた質問、`## 確認事項` セクション。人のコメントか `## 回答` で決着しているものは除く
- description: `## 確認事項` セクションや、「確認したいこと」「要確認」「TBD」「未確定」などの形で残っている未確定項目。実装プラン中の「〜を確認する」のような作業手順は含めない

`## 人間判断が必要な確認事項（自動回答不能）` に載っていて人の回答を待っている項目は対象外。

- 既にdescriptionへ反映済みの内容は本文・変更ログともに再掲のみとし、重複した変更を加えない
- コメントが本文と矛盾する場合は、より新しい**人間の合意**（依頼者・レビュアーによる指示・承認・確認事項への人手回答などの自由記述コメント）を優先する
- **AI生成コメントは本文の確定方針を覆す根拠にしない**。スキルが投稿・編集した定型コメント（`## 確認事項`・`## 回答`・`## 人間判断が必要な確認事項（自動回答不能）`・トリアージ判定記録など、`update-issue` / `post-issue-body` / `triage-created-issue` 由来のもの）はAI生成コメントとして扱う。ワーカーは人間のアカウントで投稿するため、投稿者名ではなくコメントの内容・形式で判別する。AI生成コメントに含まれる事実情報（コード引用・行番号・調査結果）は「参照情報」「影響範囲」等へ反映してよいが、本文の確定方針（統合先・採用アプローチ・対象範囲など、依頼が所与として示した判断）と矛盾する結論・推奨が含まれていても方針は本文側を維持し、矛盾する事実は事実として注記するに留める。実装プランを「方針確定待ち」を前提とした複数案（A案/B案等）の分岐形式に書き換えない
- 未反映事項も未回答の質問も1件も無い場合は、descriptionを更新せず（ステップ6の `post-issue-body` 起動をスキップ）、その判断を報告して終了する

タスクの背景は `${CLAUDE_PLUGIN_ROOT}/references/issue-analysis.md` に従って確認する（要件ルール、関連する `docs/`・デザインファイル、結論を左右する外部リンク）。

### 4. コードの分析

未反映事項が影響する範囲と、未回答の質問に答えるのに必要な範囲のコードを調べる。画面の挙動についての質問は、Playwright MCP（`browser_*` ツール）で実際に操作して確かめてよい。文言の差し替えのように範囲が狭ければ自分で確認し、広ければ explore-agent に委譲する。委譲するときは `BASE_BRANCH` が基準であることを伝え、Agent ツールの `effort` を毎回指定する（基準は `${CLAUDE_PLUGIN_ROOT}/references/agent-effort.md`。所在の確認は `medium`、影響範囲を複数段たどるなら `high`）。

対象ファイルが決まったら、`issue-analysis.md` の「直近の関連変更」「デザインファイル」「E2Eテスト」に従って確認し、各セクションに反映する。

### 5. 質問への回答と、残った曖昧点の解消

ステップ3で集めた未回答の質問・確認事項の全件に、`${CLAUDE_PLUGIN_ROOT}/references/human-decision-items.md` に従って答えを出す。結論は該当する要件・実装プランに書き、description に残っていた確認事項は結論に置き換える。同ファイルの「人へ渡す」条件に当たる項目だけは答えず、後述の `confirmation_items` に渡す。

コメントでの質問には、質問した人が気づけるよう、ステップ6の更新が成功した後に1つのコメントで返信する。トリアージは、この見出しで回答済みかどうかを見分ける。返信が無いと未回答とみなされ、同じ質問で本スキルが何度も起動される。

```bash
gh issue comment <Issue番号> --body-file - <<'EOF'
## 回答

### <質問の要約>
<結論を1〜3行で>

根拠: <`path:line` や URL と要点。根拠となる記述が無く選んだ場合は「AIの判断: <理由>」>
EOF
```

- 問われていない論点や代替案を足さない。description の確定方針の中で答える
- 結論を反映しても description が変わらない質問なら、返信だけを行い、ステップ6を省く
- description だけにあった確認事項には、返信は要らない
- 投稿に失敗したら、失敗した内容を最終報告に書く

続けて、更新後の `概要` `要件` `実装プラン` を、実装者がそのまま着手できるかという目で読み直す。`exec-issue` は description だけを入力にするため、曖昧なまま更新すると手戻りになる。見るのは次の点。

- どうなれば完了かが本文から分かるか
- 人のコメント同士、または人のコメントと本文で結論が食い違っていないか（AI生成コメントとの食い違いは、ステップ3のとおり本文を維持する）
- 対象範囲・非対応ケース・既存挙動との整合が決まっているか

曖昧な点が残っていたら、質問と同じ基準で自分で決め、本文に書く。「人へ渡す」条件に当たるものだけを `confirmation_items` に渡し、description の該当箇所には「人の判断待ち」と書く。既に人へ渡してある項目は載せ直さない。

### 6. post-issue-body スキルで Issue を更新

ステップ2〜5の分析結果を **以下の YAML ブロックの形でそのまま args として** Skill tool で `post-issue-body` を起動する（`post-issue-body` は args を YAML として機械的にパースする規約）。

```yaml
mode: edit
issue_number: <ステップ2で確定した番号>
title: <更新後タイトル — 変えない場合はステップ2で取得した既存タイトルを再掲>
sections:
  概要: |
    （1-3行、コメント由来の更新を反映）
  要件: |
    - ...
    （無ければ "なし"）
  参照情報: |
    - ドキュメント: `<path>` — <説明>
    （無ければ "なし"）
  直近関連変更: |
    - `<commit hash>` <subject> — <影響>
    （ステップ4で確認した結果、無ければ "該当なし"）
  実装プラン: |
    1. （コメント反映後の最新版）
  影響範囲: |
    - `<path>` — <概略>
new_changelog_entry: コメントの〇〇を要件に反映  # コメントから反映した内容が分かる粒度で1行
confirmation_items: |  # 人へ渡す項目のみ。0件ならキーごと省略
  1. **<人がそのまま答えられる問い>**
     - 調査済みの事実: ...
     - 決まらない理由: ...
     - 選択肢: ...
```

`## 制約` のようなテンプレート外の見出しが既存の本文にあれば、中身を削らずに最も近いセクション（制約なら `要件`）へ移して渡す。`post-issue-body` はテンプレートの見出しだけで本文を組み直すので、渡さなかった内容は消える。

**`sections.依頼内容` は本スキルからは絶対に渡さない**（未指定なら `post-issue-body` が既存bodyの中身を verbatim 再掲する規約）。既存bodyに依頼内容が無ければ追加もしない。コメントで発生した仕様変更は `概要` `要件` `実装プラン` 側で反映する。

Skill tool 呼び出しは `Skill(skill='post-issue-body', args=<上記YAML文字列>)`（必要なら plugin namespace 付きで `claude-task-worker:post-issue-body`）。args は改行を含む複数行文字列としてそのまま渡す。`post-issue-body` の責務範囲は以下のとおりで、本スキルから重複して実行しない。

- `gh issue view --json body` で既存本文を再取得して変更ログを verbatim で再掲
- 本文テンプレート・投稿前チェックリストに従って本文を組み立て・検証
- `gh issue edit` で更新（`--remove-label` は不使用）
- 依頼内容ブロックの事後検証
- 人へ渡す確認事項があればコメント投稿

完了後、Issue URL、人へ渡した確認事項の有無、依頼内容ブロックの検証結果が返ってくる。description に変える点が無いと判断した場合は `post-issue-body` を起動せず、その旨を報告して終了する。

### 7. 依存関係の反映（blockedBy / blocking）

コメント履歴やコード分析で、この Issue が他の Open な Issue と依存関係を持つことが判明した場合、GitHub ネイティブ relationships（blocked-by / blocking）として**既存Issueに反映**する。本スキルは新規Issueを作らないため、既存Issueへ後から追加する（本文の `## 依存関係` セクションには書かない）。

以下を機械的に実行する（ユーザーへの確認は不要）。依存関係の言及・示唆が無ければ本ステップはスキップする。未反映事項0件で `post-issue-body` の起動をスキップした場合でも、コメントで依存関係が判明していれば本ステップは実行してよい（relationship の付与は description 更新とは独立のため）。

1. **依存関係の抽出**: ステップ2〜4で読んだコメント・本文・コード分析から、依存関係への言及（`#123`・Issue URL・「〇〇 が終わってから」「〇〇 が前提」「〇〇 をブロックする」等）を洗い出す。推測で無関係な Issue を紐付けないよう、**根拠が明確なものだけ**を対象にする。
2. **方向の確定**:
   - **blockedBy**（この Issue をブロックする＝先に片付けるべき Issue）: この Issue に着手する前に完了している必要がある Open Issue の番号。
   - **blocking**（この Issue がブロックする＝後続で待たせる Issue）: この Issue が完了しないと進められない Open Issue の番号。
3. **現在状態の検証**: 対象 Issue 番号は `gh issue view <番号> --json number,state,title` で **Open であること**を確認する。CLOSED の Issue は含めない。
4. **既存relationshipとの差分**: 現在の relationship を取得し、**まだ貼られていない依存だけ**を追加する（既存relationshipは剥がさない。除去系の操作は使わない）。`{"blockedBy":[...],"blocking":[...]}` の形で Open な依存だけが返る。

   ```bash
   bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh issue-deps <このIssue番号>
   ```

5. **付与（best-effort）**: 差分の番号だけを渡す（複数可）。追加が無い側は呼ばない。

   ```bash
   bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh add-blocked-by <このIssue番号> <番号> <番号> ...
   bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh add-blocking <このIssue番号> <番号> <番号> ...
   ```

   付与が失敗しても（権限不足・存在しない番号等）、description 更新はすでに完了しているため、エラーを最終報告に残したうえで処理を続行する（ロールバックしない）。付与・スキップの結果は最終報告に1行で記録する。

   `gh issue view --json blockedBy,blocking` / `gh issue edit --add-blocked-by` を直接使わないのは、どちらも GraphQL 経由でクラウドセッションでは 403 になるため（gh 2.98.0 で `GH_DEBUG=api` により確認。gh を新しくしても転送経路は変わらない）。`gh-compat.sh` は REST（`repos/{o}/{r}/issues/{n}/dependencies/...`）を第一手段にし、失敗時のみ `gh` へフォールバックする。**`blocking` の追加は相手側の `blocked_by` として登録される**（REST に `blocking` の POST が無いため）が、GitHub 上の見え方は同じである。

## 中断条件

- 引数が空、または Issue 番号として解釈できない
- `gh issue view` で対象 Issue が見つからない、または `CLOSED`
- `post-issue-body` が失敗し、再試行しても解消しない
- 依頼内容ブロックの検証結果が `未一致（要手動確認）` だった場合 → Issue URL と、返却された原文の全文を出力して終了する

## 注意事項

- コードと `.pen` は変更しない
- Issue の更新と、人へ渡す確認事項のコメントは `post-issue-body` に任せる（本スキルが直接投稿するのは `## 回答` だけ）
