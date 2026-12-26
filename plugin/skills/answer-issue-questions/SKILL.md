---
name: answer-issue-questions
description: "GitHub Issueの未回答の確認事項（最後のコメント・descriptionの両方）を、コードベース・ドキュメント・外部リンクまで調査し、根拠に基づく回答をコメントに残したうえで、同じセッションでdescriptionへ反映するスキル。調査しても事実で決まらず人間の意思決定が必要な項目は、固定セクションで明示して後続のトリアージへ引き渡す。"
argument-hint: "[issue-number]"
hooks:
  Stop:
    - matcher: ""
      hooks:
        - type: command
          command: node "${CLAUDE_PLUGIN_ROOT}/scripts/stop-servers.mjs"
---

# Answer Issue Questions

# Instructions

## GitHub アクセス

本文の `gh` コマンドを第一手段とし、使えなければ GitHub MCP へ切り替える。起動プロンプトにクラウド実行の指示がある場合だけ、MCP を先に使う。切り替えの手順、`gh` と MCP の対応表、MCP を使わない操作は `${CLAUDE_PLUGIN_ROOT}/references/github-access.md` にある。

## 役割

`triage-created-issue` は確認事項を調査せず、未回答のものを内容を問わず本スキルへ渡す。本スキルは調査して答えを決め、回答をコメントに残し、結論を description へ反映するところまでを1回で行う。答えられない項目だけを、固定セクションで人へ渡す。

後続の `exec-issue` は description だけを入力にして実装する。回答がコメントにしか残っていないと、決まった内容が実装に届かない。

## 実行モードの制約

本スキル固有のリスク: `claude-task-worker` の `cc-answer-issue-questions` ラベルから自動起動され、ワーカーはプロセスの終了を完了とみなして同ラベルを外す。その後 `triage-created-issue` が再び判定する。回答の投稿や description への反映の前にターンを終えると、未反映のまま次の判定に進み、反映のためだけのセッション（`update-issue`）がもう1回必要になる。

## 回答の範囲

確認事項に答えることが仕事で、Issue の方針を審議し直すことは含まない。回答が方針を覆すと、着手できたはずのIssueが「方針確定待ち」に戻る。

- Issue本文が確定方針として示すもの（統合先・採用アプローチ・技術選定など、依頼者が所与とした判断）は前提として扱い、その中で答える。対象範囲だけは、依頼者が書いた文が示すものに限って確定とみなす（`human-decision-items.md` の「範囲の問い」）
- 問われていない論点・代替案・方針転換の推奨を書かない
- 前提と矛盾する事実を見つけたら、回答の末尾に「参考: 前提に関わる調査結果」として事実だけを書く。重大なら「前提の再検討は別Issueとして起票を推奨」と1行添える
- 1項目あたり結論1〜3行と根拠を目安にする。根拠は `path:line` の引用か、URLと要点で足りる

## 入力

- Issue番号: `$0`

## 実行ステップ

### ステップ1: Issueとコメントを読み、確認事項を集める

```bash
gh issue view $0 --json number,title,body,labels,state
gh issue view $0 --json comments --jq '.comments[] | {id: .id, url, author: .author.login, createdAt, body}'
```

Issue が `CLOSED` なら、その旨を報告して終了する。

未回答の確認事項を次の2箇所から集める。

1. **コメント**: `## 確認事項` セクション、または最後のコメントにある箇条書きの問いかけ
2. **description**: `## 確認事項` セクションのほか、「確認したいこと」「要確認」「TBD」「未確定」などの形で残っている未確定項目。実装プラン中の「〜を確認する」のような作業手順は確認事項ではない

次の項目は対象から外す。

- 過去の `## 回答` コメントや人のコメントで決着している項目、description に結論が併記されている項目
- `## 人間判断が必要な確認事項（自動回答不能）` に載っていて、人の回答を待っている項目。ただし、ほかに未回答の項目が無いのに本スキルが起動された場合は、人が再調査を求めたとみなして対象にする

本文・コメントに直接添付された画像は、`bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh fetch-attachments $0 "$(mktemp -d)"` でダウンロードし、`Read` で見る。

対象が1件も無ければ、回答コメントを投稿せずにその旨を報告して終了する。

### ステップ2: 調査する

`${CLAUDE_PLUGIN_ROOT}/references/issue-analysis.md` を読み、そこに書かれた順（要件ルール → 関連ドキュメント → コード → 外部リンク）で調べる。調査の基準になるブランチは次で決める。

```bash
git fetch --prune || true

BASE_BRANCH=$(bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh base-branch "$0"); BASE_RC=$?
echo "BASE_BRANCH=${BASE_BRANCH} (exit ${BASE_RC})"
```

コードの調査は、範囲が狭ければ自分で行い、広ければ `explore-agent` に委譲する。委譲するときは次を渡す。

- 答えてほしい問い、`BASE_BRANCH` が基準であること、結論を左右するURLは中身まで読んでURLと要点を返すこと
- Agent ツールの `effort`（毎回指定する。基準は `${CLAUDE_PLUGIN_ROOT}/references/agent-effort.md`。所在や現状の確認は `medium`、呼び出し関係や影響範囲を複数段たどるなら `high`）

UIや画面挙動の確認事項は、Playwright MCP（`browser_*` ツール）で実際の画面を操作して確かめ、結果を根拠に書く。

全項目に答えられるだけの材料が揃ったら調査を終える。

### ステップ3: 回答を投稿する

`${CLAUDE_PLUGIN_ROOT}/references/human-decision-items.md` を読み、対象の全項目を「回答で決着させる」か「人へ渡す」のどちらかに分ける。

```markdown
## 回答

### 確認事項1
（結論）

根拠: （`path:line` やURLと要点。リスクや推奨アクションは該当するときだけ書く）

### 確認事項2（description由来）
（結論と根拠）
```

- 推測を含む結論には、推測であることと確信度を書く
- 人へ渡す項目があるときだけ、`## 回答` の末尾に `## 人間判断が必要な確認事項（自動回答不能）` を同ファイルの書式で足す
- 回答は1つの `## 回答` にまとめる。最後のコメントが確認事項コメントならそこへ追記し、それ以外は新しいコメントとして投稿する

```bash
# 確認事項コメントへ追記する場合（コメントのURL末尾 issuecomment-<数字> がコメントID）
gh api repos/{owner}/{repo}/issues/comments/<コメントID> -X PATCH -F body=@<編集後の全文を書いたファイル>

# 新しく投稿する場合
gh issue comment $0 --body-file <回答全文を書いたファイル>
```

### ステップ4: 回答を description へ反映する

投稿に成功したら、`post-issue-body` スキルを `mode: edit` で起動して description を更新する。

```yaml
mode: edit
issue_number: <$0>
title: <既存のタイトル>
sections:
  概要: |
  要件: |
  参照情報: |
  直近関連変更: |
  実装プラン: |
  影響範囲: |
new_changelog_entry: 確認事項への回答を反映（<反映した結論の要約>）
```

- 反映するのは、今回の回答の結論と、それによって変わる要件・実装プラン・影響範囲だけ。回答と関係のないセクションは、既存の文をそのまま渡す
- `## 制約` のようなテンプレート外の見出しが既存の本文にあれば、中身を削らずに最も近いセクション（制約なら `要件`）へ移して渡す。`post-issue-body` はテンプレートの見出しだけで本文を組み直すので、渡さなかった内容は消える
- description に残っていた確認事項のうち、決着したものは結論に置き換える。人へ渡したものは、該当箇所に「人の判断待ち（<回答コメントのURL>）」とだけ残す
- 結論が既存の記述と同じで description に変わる点が無ければ、この更新を省く
- 本文の確定方針と食い違う事実は、方針を変えずに事実として書き添える
- `sections.依頼内容` と `confirmation_items` は渡さない（前者は `post-issue-body` が既存のブロックを保持し、後者は回答コメントで投稿済みのため）

更新に失敗したら、回答コメントは残したまま、失敗した内容を最終報告に書く。次のトリアージが未反映を検出し、`update-issue` へ回す。

依頼内容ブロックの検証結果が `未一致（要手動確認）` で返ってきたときは、更新完了として扱わず、返却された原文の全文を最終報告に載せる（依頼者の原文が欠けた可能性があり、次のトリアージでは検出できないため）。

## 守ること

- ラベルを外さない（`cc-triage-scope` を含む）
- コードと `.pen` を変更しない

## 最終報告

結論から1〜3行で書く。回答した件数（コメント由来・description由来）、人へ渡した項目名（0件ならその旨）、description を更新したかどうかを含める。
