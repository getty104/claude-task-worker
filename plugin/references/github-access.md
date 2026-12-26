# GitHub アクセス方針（`gh` 優先 / GitHub MCP フォールバック、クラウド実行時のみ逆転）

本プラグインのスキルが GitHub の Issue・PR・Actions を参照/更新するときの共通ルール。

## 既定は `gh`（ローカル実行）

**ローカル実行（`default` / `herdr` モード）では `gh` コマンドを第一手段にする。** スキル本文に書かれている `gh` コマンド例はそのまま実行してよい。

`gh` を既定にする理由:

- ローカルでは `gh` も MCP も動き、成果物は変わらない。一方 MCP ツールは1回の呼び出しが1ターンを消費し、`gh` のように1コマンドへパイプやフィルタ（`--jq`）をまとめられないため、同じ情報を得るのに必要なターン数が増える
- MCP は**前提条件ではなく最適化**であり、未設定・未認証の環境がある。ローカルで MCP を第一手段にすると、そういう環境では毎操作が「MCP を試す → 失敗 → `gh`」の2手になる
- `gh` はスキル本文にコマンドがそのまま書いてあるため、判定を挟まずに実行できる

## クラウド実行では GitHub MCP を優先する

クラウドセッション（`claude --cloud` / Claude Code on the web）の GitHub プロキシは操作名単位のアローリストで、`gh issue view --json` / `gh pr view --json` が**フィールドを問わず 403** になる（実測。Issue #226）。この状態ではタスクセッションが Issue/PR 本文を1文字も読めない。GitHub MCP はこのプロキシを経由しないため、クラウド実行でも読み書きが成立する。

**クラウド実行かどうかはスキル本文では判定しない。** ワーカーが起動プロンプト本文へ「クラウド実行なので GitHub MCP を優先する」旨を注入する（`src/claude-args.ts` の `buildCloudGitHubAccessInstruction()`）。その指示が無ければローカル実行として扱い、`gh` を第一手段にする。

なお `gh api repos/...`（REST）はクラウドでも成功する。GraphQL を経由する操作だけがゲートに掛かるため、REST と git のローカル導出へ寄せた操作は `plugin/scripts/gh-compat.sh` に集約してある。

## 判定手順（1操作につき1回）

1. 第一手段（ローカルなら `gh`、クラウドなら対応表の MCP ツール）で実行する
2. 失敗したら、もう一方の手段へ**1回だけ**フォールバックする。フォールバックの対象とみなすのは次のいずれか
   - ツール/コマンドがセッションに存在しない（MCP 未設定・サーバー未起動、`gh` 未インストール）
   - 認証エラー（401 / 403 / 未認証を示すエラー）が返る
   - 呼び出しが失敗する
3. **同じ手段で同じ操作を再試行しない**（認証・設定の問題は再試行で直らず、待ち時間だけ増える）
4. フォールバックした場合は、その事実を最終報告に1行残す（例: 「`gh` が 403 のため GitHub MCP へフォールバックした」）

MCP 未設定・未認証の環境でもスキルは従来どおり動作する。

## ヘルパースクリプトが失敗したときの扱い（`gh` → MCP）

`fetch-*.sh` / `resolve-pr-comments.sh` のようなヘルパースクリプトは、中で `gh` を呼ぶ**「`gh` 経路」そのもの**である。したがって上の判定手順がそのまま適用される: スクリプトが認証エラー（401 / 403）で落ちたら、それは `gh` 経路が使えないという意味なので、**同じスクリプトを再試行せず、GitHub MCP で同じデータを取り直す**。

クラウドセッションではこれが常態になる。`gh api graphql` / `gh pr list` / `gh issue list` は GraphQL 経由なのでプロキシで 403 になり、スクリプトは必ず落ちる。スクリプトの失敗をもって収集を諦めると、そのタスクは何も見ずに終了する。

- **スクリプトの失敗を「0件」に読み替えない**（下の「`gh` 失敗の扱い（収集系スクリプト）」参照）。失敗は失敗として扱い、MCP へ切り替える
- **MCP 経路の出力は、スクリプトの出力と同じ構造（キー名・値の意味）で組み立てる。** 後続フェーズは経路を区別せず同じ `jq` コマンドでこれを読むため、キーが揃っていないとそこで壊れる。スクリプトが `output_file` にJSONを書き出す形式の場合は、MCP 経路でも同じ構造のJSONを `Write` で書き出し、そのパスを `output_file` として扱う。必要なキーは各スキル本文の「MCP経路の（`output_file`）契約」「MCP経路の収集契約」に定義してある
- **MCP でも取得できなかった場合は、そこで初めて失敗として終了する。** 空の結果を返してはならない（呼び出し元が「指摘なし」「該当0件」と誤認して、未対応の指摘を残したままPRをマージしたり、その期間の収集をスキップしたりする）

## `gh` 失敗の扱い（収集系スクリプト）

クラウドセッションでは MCP が使えない操作の `gh` フォールバックも 403 で失敗しうる。この失敗を `|| true` 等で握りつぶすと、「該当0件」と「取得に失敗した」を呼び出し元が区別できなくなる（収集対象0件と誤認してその期間の収集がスキップされる）。

- 収集スクリプト（`fetch-recent-*.sh` 等）は `gh` コマンドの失敗を**正常系として扱わない**。失敗時は握りつぶさず終了コード非0でエラー終了し、原因を stderr へ出す（一部の Issue / PR だけ取得に失敗した場合は、取れた分を出力したうえで終了コード3）
- 「本当に0件だった」（`gh` が成功して結果が空）と「取得に失敗した」（`gh` がエラーで終了）は常に区別できる形で返す

## 書き込み系操作のフォールバック方針（二重実行の防止）

コメント投稿・ラベル更新・マージ等の書き込みが失敗したとき、応答が失われただけで実際には書き込みが成立している場合がある。無条件にもう一方の手段で再実行すると二重投稿・二重マージの恐れがあるため、失敗の種類で扱いを分ける（第一手段が `gh` でも MCP でも同じ）。

- **未実行が確定している場合**（認証拒否・権限エラー・ツール未検出など、リクエストがサーバーに到達していないと分かるエラー）は、即座にもう一方の手段へフォールバックしてよい
- **実行有無が不明な場合**（タイムアウト・接続断・応答喪失など）は、直接再実行せず、まず対象（Issue/PRのコメント一覧・ラベル・マージ状態など）を読み直して**既に反映されていないかを確認**する。反映済みなら再実行しない。未反映と確認できた場合にのみフォールバックする
- **例外**: `pull_request_review_write`（method: `resolve_thread` / `unresolve_thread`）は冪等な no-op なので二重実行の害が無い。失敗の種類を問わず即フォールバックしてよい

## 対応表

ツール名は上流（[github/github-mcp-server](https://github.com/github/github-mcp-server)）で統廃合が進んでおり（`list_workflow_runs` → `actions_list` など）、リネームされることがある。**名前が食い違ったらセッションで利用可能なツール一覧を正とし、本表を直す**。

### Issue

| `gh` | GitHub MCP |
| --- | --- |
| `gh issue view <n> --json <fields>` | `issue_read`（method: `get`） |
| `gh issue view <n> --json comments` | `issue_read`（method: `get_comments`） |
| `gh issue view <n> --json subIssuesSummary` | `issue_read`（method: `get_sub_issues`） |
| `gh issue list --search ...` | `list_issues` / `search_issues` |
| `gh issue create` | **MCP を使わない**。`bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh create-issue --title ... --body-file - --label ... --assignee @me`（後述）。`issue_write`（method: `create`）は `labels` / `assignees` を渡し忘れると黙って欠落する |
| `gh issue edit --body` | `issue_write`（method: `update`） |
| `gh issue edit --add-label` / `--remove-label` | **MCP を使わない**。`bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh add-label <番号> <ラベル>...` / `remove-label <番号> <ラベル>`（後述） |
| `gh issue close [--reason]` | **MCP を使わない**。`bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh close-issue <番号> [completed\|not_planned]`（後述）。`issue_write`（method: `update`）は `labels` を全置換するため、state だけ変えるつもりの呼び出しでラベルが消えうる |
| `gh issue comment` | `add_issue_comment` |

### Pull Request

| `gh` | GitHub MCP |
| --- | --- |
| `gh pr view <n> --json <fields>` | `pull_request_read`（method: `get`） |
| `gh pr view --json files` / `gh pr diff --name-only` | `pull_request_read`（method: `get_files`） |
| `gh pr diff` | `pull_request_read`（method: `get_diff`） |
| `gh pr checks` | `pull_request_read`（method: `get_status` / `get_check_runs`） |
| `gh api graphql`（`reviewThreads`） | `pull_request_read`（method: `get_review_comments`）。スレッドの node ID（`PRRT_...`）と `isResolved` を返す。カーソル方式（`perPage` 最大100 / `after` に前ページの `endCursor`）でページングを取得しきる |
| `gh api graphql`（`resolveReviewThread` mutation） | `pull_request_review_write`（method: `resolve_thread`、`threadId: <node ID>`）。既に解決済みのスレッドへの呼び出しは **no-op**（冪等） |
| `gh pr list --head` / `--base` / `--state` | `list_pull_requests`（MCP 不可時の REST は `gh api "repos/{o}/{r}/pulls?state=open&head={owner}:{branch}"`。`gh pr list` は GraphQL 経由で 403 になる）。**マージ済みでも `state` は `closed`、`merged` は常に `false`**（一覧APIが `merged` を返さない）なので、マージ判定は `merged_at` の非nullで行う |
| `gh pr list --search ...` | `search_pull_requests` |
| `gh pr create` | **MCP を使わない**。`bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh create-pr --title ... --body-file - --base ... --label ... --assignee @me`（後述）。`create_pull_request` には labels / assignees の引数自体が無く、Assignee と `cc-triage-scope` が欠落する |
| `gh pr edit --add-assignee` / `gh issue edit --add-assignee` | **MCP を使わない**。`gh-compat.sh add-assignee <番号> <login\|@me>...`（`issue_write` の update は assignees を全置換する） |
| `gh pr edit`（ラベル以外） | `pull_request_write`（method: `update`） |
| `gh pr edit --add-label` / `--remove-label` | **MCP を使わない**。`gh-compat.sh add-label` / `remove-label`（Issue と同じ。番号空間を共有する） |
| `gh pr merge` | `pull_request_write`（method: `merge`） |
| `gh pr comment` | `add_issue_comment`（PR は Issue 番号空間を共有する） |
| `gh api repos/{o}/{r}/pulls/{n}/comments/{comment_id}/replies -f body=...`（インラインレビュースレッドへの返信） | `add_reply_to_pull_request_comment` |

### Actions

| `gh` | GitHub MCP |
| --- | --- |
| `gh run view <id> --log-failed` | `get_job_logs`（`failed_only: true`） |
| `gh run view <id> --json ...` / `gh workflow view` | `actions_get` |
| `gh run list` | `actions_list` |
| `gh run rerun --failed` | `actions_run_trigger` |

### その他

| `gh` | GitHub MCP |
| --- | --- |
| `gh api user --jq .login` | `get_me` |

## `gh-compat.sh`（MCP に無く、`gh` ではクラウドで落ちる操作）

MCP に同等ツールが無い（または**あっても意味論が違って壊れる**）うえ、`gh` の経路が GraphQL ゲートで 403 になる操作は、`${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh` に寄せてある。**REST / git のローカル導出を第一手段にし、失敗時のみ従来の `gh` へフォールバックする**ので、ローカル実行の挙動は変わらない。スキル本文からは `gh` を直接呼ばず、必ずこのヘルパーを経由する。

| サブコマンド | 置き換えた `gh` | 第一手段 |
| --- | --- | --- |
| `default-branch` | `gh repo view --json defaultBranchRef` | `git symbolic-ref refs/remotes/origin/HEAD` → `GET repos/{o}/{r}` の `.default_branch`（クラウド VM の作業ツリーには `origin/HEAD` が無いため） |
| `owner-repo` | `gh repo view --json nameWithOwner` | `git remote get-url origin` |
| `issue-parent <n>` | `gh issue view --json parent` | `GET repos/{o}/{r}/issues/{n}/parent` |
| `base-branch <n> [--strict]` | スキルごとの parent → upstream → デフォルトの導出 bash | `issue-parent` ＋ git のローカル導出（parent 取得失敗時は `--strict` で非0、無指定なら倒した値を exit 3 で返す） |
| `issue-deps <n>` | `gh issue view --json blockedBy,blocking` | `GET repos/{o}/{r}/issues/{n}/dependencies/{blocked_by,blocking}` |
| `add-blocked-by <n> <num>...` | `gh issue edit --add-blocked-by` | `POST .../dependencies/blocked_by`（body は番号ではなく `issue_id`） |
| `add-blocking <n> <num>...` | `gh issue edit --add-blocking` | 同上を**相手側から**貼る（REST に `blocking` の POST が無いため） |
| `add-sub-issue <parent> <child>...` | `gh issue edit --add-sub-issue` | `POST .../sub_issues`（body は `sub_issue_id`） |
| `pr-mergeable <n>` | `gh pr view --json mergeable` / `gh pr status` | `GET repos/{o}/{r}/pulls/{n}` の `mergeable`（`null` は `UNKNOWN` へ写す） |
| `pr-for-branch [branch]` | `gh pr view --json number`（カレントブランチのPR導出） | `GET repos/{o}/{r}/pulls?state=open&head={owner}:{branch}` |
| `add-label <n> <ラベル>...` | `gh issue edit --add-label` / `gh pr edit --add-label` | `POST repos/{o}/{r}/issues/{n}/labels`（追加専用API） |
| `remove-label <n> <ラベル>` | `gh issue edit --remove-label` / `gh pr edit --remove-label` | `DELETE repos/{o}/{r}/issues/{n}/labels/{label}`（単体削除API） |
| `close-issue <n> [reason]` | `gh issue close [--reason]` | `PATCH repos/{o}/{r}/issues/{n}` の `state=closed` / `state_reason`（reason は `completed`（既定）/ `not_planned`。クローズ済みでも200なので冪等） |
| `add-assignee <n> <login>...` | `gh issue edit --add-assignee` / `gh pr edit --add-assignee` | `POST repos/{o}/{r}/issues/{n}/assignees`（追加専用API。`@me` はログインユーザーへ解決） |
| `create-issue --title --body-file [--label]... [--assignee]...` | `gh issue create` | `POST repos/{o}/{r}/issues`（labels / assignees を同じ呼び出しで渡す。URL を出力）。二重起票を避けるため `gh` へはフォールバックしない |
| `fetch-attachments <n> <dir>` | （添付 URL `github.com/user-attachments/assets/<id>` の直接取得。クラウドではプロキシで 403） | `GET repos/{o}/{r}/issues/{n}` と `.../comments` を `Accept: application/vnd.github.full+json` で取得し、`body_html` 中の署名付き `private-user-images.githubusercontent.com` URL を即座にダウンロードする。「保存先パス<TAB>添付元の html_url」を出力 |
| `create-pr --title --body-file --base [--head] [--draft] [--label]... [--assignee]...` | `gh pr create` | `POST repos/{o}/{r}/pulls` → `add-label` → `add-assignee`。URL を出力する。作成後の付与が失敗したら URL を出したうえで非0（作り直さず `add-label` / `add-assignee` を再実行する） |

**Issue / PR の作成を MCP で行ってはいけない。** `create_pull_request` は labels / assignees の引数を持たず、`issue_write`（method: `create`）はモデルが渡し忘れると黙って欠落する。どちらも作成は成功するのでエラーにならず、ワーカーのポーリング条件（ラベル＋Assignee）から外れた Issue / PR が誰にも拾われないまま残る（実測: クラウド実行で作成された Issue / PR に Assignee と `cc-triage-scope` が付いていなかった）。`gh issue create` / `gh pr create` は GraphQL 経由でクラウドでは 403 になるため、作成と付与を1スクリプトに閉じた REST 経路が唯一の道になる。

**ラベル操作で MCP（`issue_write` / `pull_request_write` の method: `update`）を使ってはいけない。** 同ツールの `labels` は指定した配列で**全置換**するため、「ラベルを1つ足す」つもりの呼び出しが他のラベルを黙って落とす。実測では、クラウドセッションが `cc-cloud-done` を付けた1回の update で `cc-triage-scope` と `cc-in-progress` が同時に消え、そのPRが `triage-pr` のポーリング条件（ラベル＋Assignee）から外れて10時間放置された。REST の labels エンドポイントは追加・単体削除の専用APIなので、この事故が構造的に起きない。

**Issue のクローズも `gh` を直接使ってはいけない。** `gh issue close` は GraphQL の `closeIssue` mutation を叩く（`GH_DEBUG=api` で確認）。Epic フローではサブIssueを閉じる経路がこのコマンドしか無く（base が非デフォルトブランチの PR は GitHub が自動クローズしない）、ここが落ちると実装がマージ済みのまま Issue が open で取り残される。

2026-08-29 の実測（gh 2.98.0）: `gh issue view --json parent` / `blockedBy`、`gh issue edit --add-blocked-by` / `--add-blocking` / `--add-sub-issue`、`gh issue create`（`--blocked-by` の有無に関わらず）、`gh pr view --json mergeable`、`gh issue close` は **いずれも GraphQL 経由**であることを `GH_DEBUG=api` で確認した。gh を新しくしてもクラウドの GraphQL ゲートは越えられないため、REST が唯一の道になる。

## コミット・push は `git` だけで行う（MCP でコミットしない）

**GitHub MCP のコミット系ツール（`push_files` / `create_or_update_file` / `delete_file` / `create_branch`）は使わない。** ローカル・クラウドとも、コミットは作業ツリーで `git commit` し、`git push` で送る（`commit-push` スキル）。

- MCP で作ったコミットでは CI が起動しない場面がある（実測）。CI が走らない PR は `triage-pr` がチェック未完了のまま待ち続ける
- MCP のコミットはリモートにだけ作られ、作業ツリーの `git` の履歴と分岐する。後続の `git push --force-with-lease` がそれを上書きしたり、差分確認が実態とずれたりする
- `git push` が失敗しても MCP へフォールバックしない（「判定手順」のフォールバックの対象外）。失敗内容を最終報告に残して終了する

## `gh` のまま残す操作

| 操作 | 残す理由 |
| --- | --- |
| `gh pr checkout <n>` | ローカル作業ツリーへの checkout。リモート API では代替できない。**クラウドでは実行しない** — PR 系ワーカーがセッション作成時に `--on-branch <PR の head ブランチ>` を渡しており、クラウド VM は最初から PR のブランチ上で始まる（`src/claude-args.ts` の `buildCloudCheckoutInstruction()` が起動プロンプトでその旨を伝える） |
| `gh run view` / `gh run list` / `gh run rerun` | REST 経由なので GraphQL ゲートを受けない（MCP の `actions_*` を優先し、これはフォールバック） |

## 画像・添付ファイル

**Issue / PR に直接添付された画像（`github.com/user-attachments/...` / `user-images.githubusercontent.com`）は `gh-compat.sh fetch-attachments` でダウンロードしてから `Read` で見る。** ローカル・クラウド共通の手段。

```bash
bash ${CLAUDE_PLUGIN_ROOT}/scripts/gh-compat.sh fetch-attachments <Issue/PR番号> "$(mktemp -d)"
# => <保存先パス>\t<添付元（本文またはコメント）の html_url>  を画像1枚につき1行
```

- 添付 URL（`github.com/user-attachments/assets/<id>`）を直接叩かない。クラウドのプロキシで 403 になるため、ローカル・クラウドとも本サブコマンドに揃える。REST を `full+json` で取ると `body_html` の画像が署名付き URL に置き換わり、これは認証なしで取得できる
- 署名付き URL の有効期限は**5分**。URL だけを控えて後で読むことはできないので、必ずこのサブコマンドでその場で保存する（再取得したければ同じコマンドを再実行する）
- 対象は Issue / PR の本文と Issue コメント（PR の会話コメントを含む）。PR の行コメント（レビューコメント）は対象外
- 出力が空なら直接添付は無い。非0終了（取得・ダウンロード失敗）の場合は推測で補わず「添付は取得不可（理由）」と報告・根拠に明記し、確認できた範囲で処理を続行する
- description・コメントに貼られた**リンクは別途読む**。GitHub の URL は本ドキュメントのアクセス方針（ローカルは `gh` 優先 / クラウドは GitHub MCP 優先）に従い、それ以外は `external-links.md` に従い、そのサービスの MCP があれば MCP で読み、どの MCP も扱わない公開URLだけ `WebFetch`

## 本ドキュメントで扱わないもの

- `src/gh.ts` などワーカープロセス側の `gh` 呼び出し。ワーカーはローカルで走り続けるためプロキシのゲートを受けない

## GitHub MCP の有効化

GitHub MCP は Claude 側（claude.ai / Claude Code）のコネクタとして有効化する。有効化していればセッションに GitHub MCP ツールが現れる。

本プラグインは `.mcp.json` で GitHub MCP を宣言しない（Claude 側のコネクタと二重登録になるため）。未設定の場合は上記「判定手順」のとおり `gh` へフォールバックする。

有効化の手順は README の「セットアップ」を参照。
