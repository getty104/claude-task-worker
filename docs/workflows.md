# 2. 日常の使い方

## ラベルの流れ

ワーカーはラベルを見て動き、ラベルを付け替えて次のワーカーへ渡す。人が介入するときもラベルを付け外しするだけでよい。

```text
[Issue]
  cc-triage-scope ──create-issue──▶ 実装プランを description に書く + cc-issue-created
        │
        ▼ triage-created-issue（yolo のみ）
        ├─ 未回答の質問・未反映の決定 → cc-update-issue ──update-issue──▶ 質問に答えて description に反映 → 再トリアージ
        ├─ 人の判断が必要   → cc-need-human-check（停止）
        ├─ UI デザインが必要 → cc-create-ui-design（uiDesign.enabled 時のみ）
        └─ 着手可能         → cc-exec-issue
                                   │ exec-issue
                                   ▼
[PR]  cc-triage-scope ──triage-pr（yolo のみ）──▶ マージ / 自分で修正して push（次の回で再評価） / cc-resolve-conflict
      cc-fix-onetime（人が付ける） ──fix-review-point──▶ triage-pr へ戻る（cc-triage-scope が付いている PR のみ）
      cc-resolve-conflict ──resolve-conflict──▶ triage-pr へ戻る（cc-triage-scope が付いている PR のみ）
```

主なラベル:

| ラベル | 付ける人 | 意味 |
|---|---|---|
| `cc-triage-scope` | 人 / ワーカー | ワーカーのキューへ入れる（Issue: 分析待ち、PR: トリアージ待ち） |
| `cc-exec-issue` | 人 / ワーカー | この Issue を実装して PR にする |
| `cc-update-issue` | 人 / ワーカー | 未回答の質問・確認事項に答え、コメントの内容と合わせて description に反映する |
| `cc-fix-onetime` | 人 | PR のレビュー指摘・CI 失敗に1回対応する |
| `cc-resolve-conflict` | 人 / ワーカー | PR のコンフリクトを解消する |
| `cc-in-progress` | ワーカー | 処理中（手で付けると対象外になる） |
| `cc-need-human-check` | ワーカー / 人 | 人の確認待ち。付いている間はどのワーカーも触らない。外すと再開する |

## `all` と `yolo` の使い分け

| コマンド | 自動化の範囲 | 向いている運用 |
|---|---|---|
| `claude-task-worker all` | Issue 分析・実装・レビュー対応。ルーティング（`triage-created-issue`）と PR のマージ判定（`triage-pr`）は人が行う | 着手判断とマージを人が握りたい |
| `claude-task-worker yolo` | 上記に加えてルーティング・PR のマージ判定・Dependabot 対応まで | 人は `cc-need-human-check` が付いたものだけ見る |
| `claude-task-worker <ワーカー名>` | そのワーカーだけ | 試験運用・特定の工程だけ自動化 |

`all` 運用での人の作業は次の3つになる。

1. 分析済み Issue（`cc-issue-created`）を読んで `cc-exec-issue` を付ける
2. PR をレビューし、指摘があればコメントして `cc-fix-onetime` を付ける
3. マージする

## 依頼の出し方

- **Issue テンプレートから起票**: `init` が置いたテンプレートを使うと `cc-triage-scope` と `cc-issue-request` が付き、起票者が Assignee になる。`create-issue` が実装プランを書く
- **Issue を直接作って `cc-exec-issue`**: 依頼内容が明確で分析が不要な場合
- **Claude Code から起票**: `/claude-task-worker:create-issue <依頼内容>` で実装プラン付きの Issue を作る。大きな依頼は `/claude-task-worker:breakdown-issues` で複数 Issue に分解する

どの経路でも **Assignee が自分（ワーカーを動かしている `gh` ユーザー）であること**が拾われる条件。

## Epic（親子 Issue）

サブ Issue を持つ親 Issue に `cc-epic-issue` を付けると、サブ Issue の PR はデフォルトブランチではなく `cc-epic-<親番号>` ブランチへ集約される。サブ Issue が全部クローズされると `epic-issue` ワーカーがまとめ PR を作る。まとめ PR は `triage-pr` がマージ可能と判断しても `cc-release-ready` を付けるだけで、リリース（マージ）は人が行う。

特定の Epic だけを処理したいときは `--epic` で絞る。

```bash
claude-task-worker all --epic 120
```

## 人の確認が必要になったとき

仕様の曖昧な点は、ワーカーが最も妥当な答えを選んで進め、description に「AIの判断」と理由を書き残す。違っていれば、Issue にコメントして `cc-update-issue` を付けるか、PR のレビューで指摘する。人へ確認するのは、誤ると元に戻せない操作、人しか持たない情報が無いと作れないもの、人が着手やマージを待つよう求めているもの、CI やコンフリクトなど自動では解消できないものに限る。

`cc-need-human-check` が付いた Issue/PR には理由のコメントが残る。対応したらラベルを外せばワーカーが再開する。よくある原因と対処は [6. トラブルシューティング](./troubleshooting.md) を参照。

## リポジトリ側に用意しておくと効くもの

無くても動くが、あるほど自動処理の質が上がる。

- **検証スキル**（`.claude/skills/verify/SKILL.md`）: アプリをどう起動し、何を操作し、どう壊しにいくかを書く。実装・レビュー対応・PR のトリアージの各ワーカーが、push の前にこの手順で変更を動かして確かめる。モノレポではパッケージごとの `.claude/skills/` にも置ける。description には、いつ使うかと、いつ使わないかを書く
- **原則文書**: `docs/PRODUCT.md`（誰のための何か・何を作らないか）、`docs/DESIGN.md`（見た目と操作の方針）、`docs/SECURITY.md`（守るもの・脅威モデル）。Issue に書かれていない判断や、レビュー指摘に対応するかどうかの根拠になる
- **`REVIEW.md`**: レビューで重く見ること、指摘しなくてよいこと。`triage-pr` が読む

## ワーカーの個別設定

リポジトリ直下の `claude-task-worker.json` でワーカーごとにモデル・間隔・同時実行数・有効/無効を変えられる。

```json
{
  "workers": {
    "exec-issue": { "maxConcurrentTasks": 3 },
    "check-dependabot": { "enabled": false }
  }
}
```

個人の環境だけで変えたい値は `claude-task-worker.local.json`（コミットしない）に書く。キーの一覧は [README](../README.md#ワーカーごとの設定) を参照。複数リポジトリで同じ設定を使い回す方法は [4章](./config-package.md)。

## 複数リポジトリを同時に回す（`--project`）

[herdr](https://herdr.dev) を入れ、`~/.config/claude-task-worker/config.json` にプロジェクトを登録すると、1コマンドで複数リポジトリのワーカーを起動できる。

```json
{
  "projects": {
    "app-a": "/Users/me/src/app-a",
    "app-b": "/Users/me/src/app-b"
  },
  "projectGroups": { "frontend": ["app-a", "app-b"] }
}
```

```bash
claude-task-worker all --project all
claude-task-worker exec-issue --project frontend
```
