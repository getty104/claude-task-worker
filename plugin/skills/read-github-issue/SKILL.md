---
name: read-github-issue
description: GitHub Issueの内容を取得し、並列実行可能な単位に分解します。
argument-hint: "[issue-number]"
---

# Read GitHub Issue

引数で指定された GitHub Issue（番号の確定手順は手順0）を読み取り、後続フェーズが機械的に扱える形へ構造化して返すスキル。推測で穴埋めせず、Issueに書かれている事実と、書かれていない不確実性を分けて返すこと。

# Instructions

## GitHub アクセス

本文の `gh` コマンドを第一手段とし、使えなければ GitHub MCP へ切り替える。起動プロンプトにクラウド実行の指示がある場合だけ、MCP を先に使う。切り替えの手順、`gh` と MCP の対応表、MCP を使わない操作は `${CLAUDE_PLUGIN_ROOT}/references/github-access.md` にある。

## 0. 入力の確定

本スキルの入力は対象 Issue の番号1つ。下記の args 入力スロットに呼び出し時の args が展開される。Issue 番号（数字。`#123` 形式や Issue URL でもよい）として解釈できればそれを採用する。番号を得られない場合は、推測で番号を選ばず、理由を1-2行で出力して**即中断**する。

args 入力スロット:

<args-input>
$ARGUMENTS
</args-input>

以降の手順では、確定した番号を `<issue番号>` と表記する。

**呼び出し側への必須ルール**: 呼び出し元（`exec-issue` 等）は、本スキルを `Skill(skill='read-github-issue', args=<issue番号>)` で起動すること。

## 1. Issueと付随情報の取得

本文・状態・ラベルをまとめて取得する。コメントは取得しない（本文のみを分析対象とする）。

```bash
gh issue view <issue番号> --json number,title,state,labels,assignees,milestone,url,body
```

以下も併せて確認：

- **画像/資料へのリンク**: 本文にリンクがある場合はリンク先を開いて内容を読む（そのサービスの MCP があれば MCP で読み、どの MCP も扱わない公開URLだけ `WebFetch`。詳細は `${CLAUDE_PLUGIN_ROOT}/references/external-links.md`）。**直接添付された画像**は `bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh fetch-attachments <issue番号> "$(mktemp -d)"` でダウンロードしてから `Read` で見る（添付 URL を直接開かない。クラウドでは 403。詳細は `${CLAUDE_PLUGIN_ROOT}/references/github-access.md` の「画像・添付ファイル」）。取得に失敗した場合は、その旨を明記して確認できた範囲で続行する
- **リンクされたIssue/PR**: `#123` 形式や URL での参照は依存関係の手がかり。必要に応じて `gh issue view <num>` / `gh pr view <num>` で内容を確認
- **コード参照**: 本文に登場するファイルパス・関数名は対象範囲特定の起点。実際の所在・周辺実装の確認は手順2で `explore-agent` に委譲する

Issueが `CLOSED` の場合、その旨を明記してそのまま返す（タスク分解は行わない）。

## 2. 作業の分け方を決める

Issueが求めている結果と受け入れ基準を取り出し、必要なら作業に分ける。**分けるのは、並列に進められるか、担当が変わるときだけ**で、1つで足りるなら1つのまま返す。実装の手順は書かない（実装する側がコードを見て決める）。

触る場所の見当がつかないときは、関連する実装・呼び出し元・テストの所在を `explore-agent` に調べさせる（独立した問いは並列に。`effort` は `${CLAUDE_PLUGIN_ROOT}/references/agent-effort.md` で選ぶ）。

- 並列にできる条件と、見た目（`デザインマークアップ`）とロジック（`配線`）を分ける条件は `${CLAUDE_PLUGIN_ROOT}/references/implementation.md` に従う
- 完了条件は、動かして確かめられる形で書く（「実装されている」ではなく「〜すると〜になる」）
- 特定のスキルの実行を求めている作業（「`○○` スキルを実行する」「`/○○` を呼ぶ」など）は「スキル実行ステップ」に分ける。迷うものは、理由を添えて同じ欄に入れる

## 3. 返却フォーマット

以下の構造で返却する。呼び出し元はこの構造に依存するため、セクション見出しを変えないこと。

```markdown
## Issue概要
- Number: #<番号>
- Title: <タイトル>
- State: <OPEN/CLOSED>
- URL: <URL>
- 目的/背景: <1-3行の要約>
- 受け入れ基準（Issue記載の原文 or 要約）:
  - <条件1>
  - <条件2>

## 作業一覧
- **task-1**: <達成すること>
  - 種別: 通常 / デザインマークアップ / 配線
  - 完了条件: <動かして確かめられる条件>
  - 関係する場所: `path/to/file`（分かっている範囲。編集を縛るものではない）
  - 依存: <先に終わっている必要がある作業。無ければ「なし（並列可）」>

## スキル実行ステップ
（無ければ「該当なし」）
- `<スキル名>` / 引数: <無ければ「なし」> / いつ実行するか: <先行する作業> / 根拠: <Issueの該当箇所>

## 参考情報
- Issue: <URL>
- 関連Issue/PR: #..., #...
- 画像/添付: ローカルパス
- コード参照: `path/to/file:line`

## 不確実性・確認事項
（Issueから判断できなかった点。空配列でもよい）
- <仕様が曖昧な点。どう解釈して進めるかの提案を添える>
- <受け入れ基準が不明な点>
```

不確実性セクションは、推測で埋めずに「決めきれない箇所」を明示するのが目的。呼び出し元はここを見て、どう解釈して進めるかを決める。
