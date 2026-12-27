---
name: verify
description: claude-task-worker の CLI・ワーカー・プラグインのスクリプトへの変更を、ビルドしたものを動かし、壊しにいって確かめる。挙動を変える変更をコミットする前に使う。ドキュメントやテストだけの変更では使わない。
---

# Verify

リポジトリのルートで実行する。`node_modules` が無ければ先に `npm ci`。

**本物の GitHub や Claude へ向けてワーカーを起動しない。** ワーカーは Issue/PR のラベルを付け替え、Claude のセッションを起動する。`init` / `apply-labels` / `install` / `update` / `cloud-setup` / `usage` も、GitHub やこのマシンの設定を書き換えるか通知を送るので、下のスタブか一時ディレクトリで試す。

1. **ビルドして動かす**: `npm run build` のあと `node dist/index.js <command>`。外へ書き込まない `list-workers` / `version` で起動を確かめる。
2. **ワーカーを動かす**: `src/test-support/` の `installCliStubs()`（`gh` / `claude` / `herdr` のスタブ）と `startWorker()`（一時リポジトリでワーカーを起動）を使う短いスクリプトを `src/` に一時的に書き、`node --experimental-strip-types --import ./scripts/test-resolver.mjs <file>` で実行する。使い方は `src/worker-startup.integration.test.ts` が見本。終わったら消す。
3. **壊しにいく**: 変えた場所に合わせて選ぶ。
   - 設定: 不正な JSON、型違い、空文字、`claude-task-worker.local.json` と `--inherit-config` の重なり
   - ワーカー: `gh` の失敗、`claude` の空出力や非0終了、実行中の Ctrl-C、同じ Issue の2回目のポーリング
   - `gh-compat.sh`: 読み取りのサブコマンドは本物の `gh` で実行する（スタブのテストだけでは、HTTPメソッドの誤りのような間違いに気づけない）。書き込みはスタブで試す
4. **スキルやエージェントの本文を変えたとき**: 参照しているファイル・サブコマンド・スキル名が実在するかを確かめ、本文のコマンドのうち読み取りのものを実行する。
5. **報告する**: 実行したコマンドと見えた結果を書く。ビルドや起動ができなければ、出たエラーを書く。
