import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.join(__dirname, "gh-compat.sh");

function run(args, { env = {}, cwd } = {}) {
  return execFileSync("bash", [scriptPath, ...args], {
    encoding: "utf8",
    cwd,
    env: { ...process.env, ...env },
  }).trim();
}

// `gh` を差し替えるスタブ。呼ばれた引数を記録し、responses に登録された
// パターンにマッチしたら stdout を返し、無ければ非0で終了する。
function makeGhStub(dir, responses) {
  const ghPath = path.join(dir, "gh");
  // 応答本文はファイルへ出し、スタブは cat するだけにする（シェル引用で改行が壊れないように）
  const cases = Object.entries(responses)
    .map(([needle, out], i) => {
      const f = path.join(dir, `resp${i}`);
      writeFileSync(f, out);
      return `  *${JSON.stringify(needle)}*) cat ${JSON.stringify(f)}; exit 0 ;;`;
    })
    .join("\n");
  writeFileSync(
    ghPath,
    // `--input -` で渡される JSON 本文も検証できるよう、ログへ追記する
    `#!/usr/bin/env bash\necho "$@" >> "$STUB_LOG"\ncase "$*" in *"--input -"*) cat >> "$STUB_LOG"; echo >> "$STUB_LOG" ;; esac\ncase "$*" in\n${cases}\n  *) exit 1 ;;\nesac\n`,
  );
  chmodSync(ghPath, 0o755);
  return ghPath;
}

test("parse-owner-repo はSSH/HTTPS・.git有無のいずれからも owner/repo を切り出す", () => {
  const cases = [
    ["git@github.com:acme/widget.git", "acme/widget"],
    ["git@github.com:acme/widget", "acme/widget"],
    ["https://github.com/acme/widget.git", "acme/widget"],
    ["https://github.com/acme/widget", "acme/widget"],
    ["ssh://git@github.com/acme/widget.git", "acme/widget"],
  ];
  for (const [url, expected] of cases) {
    assert.equal(run(["parse-owner-repo", url]), expected, url);
  }
});

test("issue-parent は REST を第一手段にし、gh issue view --json parent を呼ばない", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "issues/12/parent": "7\n" });
  const out = run(["issue-parent", "12"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  assert.equal(out, "7");
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  assert.match(calls, /api repos\/acme\/widget\/issues\/12\/parent/);
  assert.doesNotMatch(calls, /--json parent/);
});

test("issue-parent は /parent が404（parent無し）なら空文字・exit 0 で返す", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  // /parent 本体は非0（404相当）、-i 付きの再問い合わせで 404 ステータス行を返す
  makeGhStub(dir, { "issues/12/parent -i": "HTTP/2.0 404 Not Found\n\n{}\n" });
  const out = run(["issue-parent", "12"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  assert.equal(out, "");
});

test("issue-parent は /parent が404以外（403/5xx等）で失敗し gh issue view でも取得不能なら非0で終了する", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  // /parent 本体は非0、-i 付きの再問い合わせは 403 を返す（404 ではない）。gh issue view も失敗させる。
  makeGhStub(dir, { "issues/12/parent -i": "HTTP/2.0 403 Forbidden\n\n{}\n" });
  assert.throws(() => {
    run(["issue-parent", "12"], {
      env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
    });
  });
});

test("issue-parent は REST も Issue 取得も失敗したら gh issue view へフォールバックする", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "--json parent": "9\n" });
  const out = run(["issue-parent", "12"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  assert.equal(out, "9");
});

test("add-blocking は相手側の blocked_by として登録する（REST に blocking の POST が無いため）", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "issues/50 --jq .id": "9001\n", "dependencies/blocked_by": "{}" });
  run(["add-blocking", "50", "51"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  // #50 が #51 をブロックする ＝ #51 の blocked_by に #50 の id を足す
  assert.match(calls, /POST repos\/acme\/widget\/issues\/51\/dependencies\/blocked_by/);
  assert.match(calls, /issue_id=9001/);
});

test("pr-mergeable は REST の true/false/null を GraphQL 語彙へ写す", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  for (const [rest, expected] of [
    ["false", "CONFLICTING"],
    ["true", "MERGEABLE"],
    ["null", "UNKNOWN"],
  ]) {
    makeGhStub(dir, { "pulls/3": `${rest}\n` });
    assert.equal(
      run(["pr-mergeable", "3"], {
        env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
      }),
      expected,
    );
  }
});

test("default-branch は git のローカル導出を優先し gh を呼ばない", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const repo = path.join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "trunk", repo]);
  execFileSync("git", ["-C", repo, "remote", "add", "origin", "git@github.com:acme/widget.git"]);
  execFileSync("git", ["-C", repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"]);
  const log = path.join(dir, "log");
  makeGhStub(dir, {});
  assert.equal(
    run(["default-branch"], { cwd: repo, env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log } }),
    "trunk",
  );
  assert.equal(
    run(["owner-repo"], { cwd: repo, env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log } }),
    "acme/widget",
  );
});

test("default-branch は origin/HEAD が無ければ REST へ進み、gh repo view は呼ばない", () => {
  // クラウド VM の作業ツリーを模して refs/remotes/origin/HEAD を張らない。ここで
  // `gh repo view --json` へ落ちると GraphQL ゲートの 403 で解決に失敗し、両スキルの
  // フェーズ0が常に中断する（#353）。
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const repo = path.join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "work", repo]);
  execFileSync("git", ["-C", repo, "remote", "add", "origin", "git@github.com:acme/widget.git"]);
  const log = path.join(dir, "log");
  makeGhStub(dir, { "api repos/acme/widget --jq": "main\n" });
  assert.equal(
    run(["default-branch"], { cwd: repo, env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log } }),
    "main",
  );
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  assert.match(calls, /api repos\/acme\/widget --jq/);
  assert.doesNotMatch(calls, /repo view/);
});

test("default-branch は GH_COMPAT_OWNER_REPO の上書きを REST 段でも尊重する", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const repo = path.join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "work", repo]);
  execFileSync("git", ["-C", repo, "remote", "add", "origin", "git@github.com:acme/widget.git"]);
  const log = path.join(dir, "log");
  makeGhStub(dir, { "api repos/other/thing --jq": "trunk\n" });
  assert.equal(
    run(["default-branch"], {
      cwd: repo,
      env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "other/thing" },
    }),
    "trunk",
  );
});

test("pr-for-branch は REST でカレントブランチの Open PR を引く（-f でクエリをフィールド渡しする）", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "pulls -f state=open -f head=acme:feature/x": "[31]\n" });
  const out = run(["pr-for-branch", "feature/x"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  assert.equal(out, "31");
  // -f だけだと gh api は POST になり、実際の API では必ず失敗する
  assert.match(execFileSync("cat", [log], { encoding: "utf8" }), /-X GET repos\/acme\/widget\/pulls/);
  assert.doesNotMatch(execFileSync("cat", [log], { encoding: "utf8" }), /pr view/);
});

test("pr-for-branch は特殊文字を含むブランチ名も -f 経由でそのまま1フィールドとして渡す", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "head=acme:feature/x&y": "[31]\n" });
  const out = run(["pr-for-branch", "feature/x&y"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  assert.equal(out, "31");
});

test("pr-for-branch は同一ブランチに複数のOpen PRがあれば失敗し、gh pr view へはフォールバックしない", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "pulls -f state=open -f head=acme:feature/x": "[31,32]\n" });
  assert.throws(() => {
    run(["pr-for-branch", "feature/x"], {
      env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
    });
  });
  assert.doesNotMatch(execFileSync("cat", [log], { encoding: "utf8" }), /pr view/);
});

test("pr-for-branch はRESTが失敗した場合のみ指定ブランチを添えて gh pr view へフォールバックする", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "pr view feature/x --json number": "9\n" });
  const out = run(["pr-for-branch", "feature/x"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  assert.equal(out, "9");
});

test("issue-deps は30件超のページングを取りこぼさないよう --paginate --slurp を付ける", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  // gh をスタブしているため実際のページ結合は gh 自身が行う（--paginate --slurp の指定を検証する）。
  // 31件超のケースを模して、jq側フィルタが通しても壊れないことをあわせて確認する。
  makeGhStub(dir, {
    "dependencies/blocked_by": "[1,2,3]",
    "dependencies/blocking": "[]",
  });
  const out = run(["issue-deps", "12"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  assert.equal(out, '{"blockedBy":[1,2,3],"blocking":[]}');
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  assert.match(calls, /--paginate --slurp repos\/acme\/widget\/issues\/12\/dependencies\/blocked_by/);
  assert.match(calls, /--paginate --slurp repos\/acme\/widget\/issues\/12\/dependencies\/blocking/);
});

test("add-label は追加専用の REST を使い、全置換になる gh issue edit を呼ばない", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "issues/6056/labels": "[]" });
  run(["add-label", "6056", "cc-cloud-done"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  assert.match(calls, /POST repos\/acme\/widget\/issues\/6056\/labels/);
  assert.match(calls, /labels\[\]=cc-cloud-done/);
  assert.doesNotMatch(calls, /issue edit/);
});

test("add-label は REST が失敗したら gh issue edit --add-label へフォールバックする", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "--add-label": "" });
  run(["add-label", "12", "cc-triage-scope"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  assert.match(calls, /issue edit 12 --add-label cc-triage-scope/);
});

test("close-issue は REST の issues エンドポイントを使い、GraphQL の gh issue close を呼ばない", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "PATCH repos/acme/widget/issues/6090": "{}" });
  run(["close-issue", "6090"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  assert.match(calls, /PATCH repos\/acme\/widget\/issues\/6090/);
  assert.match(calls, /state=closed/);
  assert.match(calls, /state_reason=completed/);
  assert.doesNotMatch(calls, /issue close/);
});

test("close-issue は REST が失敗したら gh issue close へフォールバックする（reason も引き継ぐ）", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "issue close": "" });
  run(["close-issue", "12", "not_planned"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  assert.match(calls, /issue close 12 --reason not planned/);
});

test("close-issue は未知の reason を拒否する（誤った state_reason を送らない）", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, {});
  assert.throws(() =>
    run(["close-issue", "12", "duplicate"], {
      env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
    }),
  );
});

test("remove-label は単体削除の REST を使う（他のラベルを巻き添えにしない）", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "labels/cc-cloud-done": "[]" });
  run(["remove-label", "6056", "cc-cloud-done"], {
    env: { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" },
  });
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  assert.match(calls, /DELETE repos\/acme\/widget\/issues\/6056\/labels\/cc-cloud-done/);
});

// 作成系: MCP の create_pull_request は labels / assignees を持たず、issue_write（create）も
// 渡し忘れると黙って欠落する。REST で作成と付与を1スクリプトに閉じ込めたことを固定する。
function stubEnv(dir, log) {
  return { PATH: `${dir}:${process.env.PATH}`, STUB_LOG: log, GH_COMPAT_OWNER_REPO: "acme/widget" };
}

test("create-issue は REST 1回でラベルと Assignee（@me 解決済み）を渡し、gh issue create を呼ばない", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  const body = path.join(dir, "body.md");
  writeFileSync(body, "本文 `code` $HOME\n");
  makeGhStub(dir, {
    "api user --jq .login": "alice\n",
    "repos/acme/widget/issues -H": "https://github.com/acme/widget/issues/42\n",
  });
  const out = run(
    [
      "create-issue",
      "--title",
      "T",
      "--body-file",
      body,
      "--label",
      "cc-triage-scope",
      "--label",
      "cc-issue-created",
      "--assignee",
      "@me",
    ],
    { env: stubEnv(dir, log) },
  );
  assert.equal(out, "https://github.com/acme/widget/issues/42");
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  assert.match(calls, /"labels":\["cc-triage-scope","cc-issue-created"\]/);
  assert.match(calls, /"assignees":\["alice"\]/);
  assert.match(calls, /"body":"本文 `code` \$HOME\\n"/);
  assert.doesNotMatch(calls, /issue create/);
});

test("create-issue は Assignee 解決に失敗しても Issue は作成し、URL を出力したうえで非0で終える", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, {
    "api user --jq .login": "",
    "repos/acme/widget/issues -H": "https://github.com/acme/widget/issues/44\n",
  });
  let stdout = "";
  let status = 0;
  try {
    run(["create-issue", "--title", "T", "--body-file", "/dev/null", "--assignee", "@me"], {
      env: stubEnv(dir, log),
    });
  } catch (err) {
    stdout = err.stdout;
    status = err.status;
  }
  assert.equal(stdout.trim(), "https://github.com/acme/widget/issues/44");
  assert.equal(status, 1);
});

test("create-pr は REST で作成したあとラベルと Assignee を付け、gh pr create を呼ばない", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, {
    "api user --jq .login": "alice\n",
    "repos/acme/widget/pulls -H": "https://github.com/acme/widget/pull/43 43\n",
    "issues/43/labels": "",
    "issues/43/assignees": "",
  });
  const out = run(
    [
      "create-pr",
      "--title",
      "T",
      "--body-file",
      "/dev/null",
      "--base",
      "main",
      "--head",
      "feat",
      "--label",
      "cc-triage-scope",
      "--assignee",
      "@me",
    ],
    { env: stubEnv(dir, log) },
  );
  assert.equal(out, "https://github.com/acme/widget/pull/43");
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  assert.match(calls, /"head":"feat","base":"main","draft":false/);
  assert.match(calls, /-X POST repos\/acme\/widget\/issues\/43\/labels .*-f labels\[\]=cc-triage-scope/);
  assert.match(calls, /-X POST repos\/acme\/widget\/issues\/43\/assignees .*-f assignees\[\]=alice/);
  assert.doesNotMatch(calls, /pr create/);
});

test("create-pr はラベル付与に失敗しても URL を出力し、非0で終える（作り直させない）", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "repos/acme/widget/pulls -H": "https://github.com/acme/widget/pull/43 43\n" });
  let stdout = "";
  let status = 0;
  try {
    run(["create-pr", "--title", "T", "--body-file", "/dev/null", "--base", "main", "--head", "feat", "--label", "x"], {
      env: stubEnv(dir, log),
    });
  } catch (err) {
    stdout = err.stdout;
    status = err.status;
  }
  assert.equal(stdout.trim(), "https://github.com/acme/widget/pull/43");
  assert.equal(status, 1);
});

// macOS 既定の bash 3.2 は set -u 下で空配列の展開を unbound 扱いする。ラベル・Assignee 無しの
// 作成で落ちないことを、実際の /bin/bash で確かめる（無い環境ではスキップ）。
test("create-issue / create-pr はラベル・Assignee 無しでも /bin/bash（3.2 含む）で動く", (t) => {
  if (!existsSync("/bin/bash")) return t.skip("/bin/bash not found");
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, {
    "repos/acme/widget/pulls -H": "https://github.com/acme/widget/pull/5 5\n",
    "repos/acme/widget/issues -H": "https://github.com/acme/widget/issues/6\n",
  });
  const exec = (args) =>
    execFileSync("/bin/bash", [scriptPath, ...args], {
      encoding: "utf8",
      env: { ...process.env, ...stubEnv(dir, log) },
    }).trim();
  assert.equal(
    exec(["create-issue", "--title", "T", "--body-file", "/dev/null"]),
    "https://github.com/acme/widget/issues/6",
  );
  assert.equal(
    exec(["create-pr", "--title", "T", "--body-file", "/dev/null", "--base", "main", "--head", "f"]),
    "https://github.com/acme/widget/pull/5",
  );
  assert.match(execFileSync("cat", [log], { encoding: "utf8" }), /"labels":\[\],"assignees":\[\]/);
});

test("add-assignee は追加専用の REST を使う（@me はログイン名へ解決する）", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  makeGhStub(dir, { "api user --jq .login": "alice\n", "issues/9/assignees": "" });
  run(["add-assignee", "9", "@me"], { env: stubEnv(dir, log) });
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  assert.match(calls, /-X POST repos\/acme\/widget\/issues\/9\/assignees .*-f assignees\[\]=alice/);
  assert.doesNotMatch(calls, /issue edit/);
});

test("fetch-attachments は body_html の署名付きURLを重複なくダウンロードし、保存先と添付元を出力する", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  const log = path.join(dir, "log");
  const img = (id) => `https://private-user-images.githubusercontent.com/1/${id}.png?jwt=x&amp;y=1`;
  makeGhStub(dir, {
    // 先勝ちでマッチするので、より長い comments を先に置く
    "repos/acme/widget/issues/7/comments": JSON.stringify([
      { html_url: "https://github.com/acme/widget/issues/7#c1", body_html: `<img src="${img("b")}">` },
      { html_url: "https://github.com/acme/widget/issues/7#c2", body_html: null },
      // 本文の画像を引用返信したコメント（署名だけ違う同じ画像）は再取得しない
      {
        html_url: "https://github.com/acme/widget/issues/7#c3",
        body_html: `<img src="${img("a").replace("jwt=x", "jwt=z")}">`,
      },
      // 末尾名が同じでも別パスの画像は上書きしない
      {
        html_url: "https://github.com/acme/widget/issues/7#c4",
        body_html: `<img src="${img("b").replace("/1/", "/2/")}">`,
      },
    ]),
    "repos/acme/widget/issues/7": JSON.stringify({
      html_url: "https://github.com/acme/widget/issues/7",
      body_html: `<a href="${img("a")}"><img src="${img("a")}"></a>`,
    }),
  });
  // curl スタブ: 受け取った URL をログへ残し、-o の先へ書き出す
  writeFileSync(
    path.join(dir, "curl"),
    `#!/usr/bin/env bash\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac; done\necho "curl $url" >> "$STUB_LOG"\necho png > "$out"\n`,
  );
  chmodSync(path.join(dir, "curl"), 0o755);
  const out = path.join(dir, "out");
  const lines = run(["fetch-attachments", "7", out], { env: stubEnv(dir, log) }).split("\n");
  assert.deepEqual(lines, [
    `${out}/1-a.png\thttps://github.com/acme/widget/issues/7`,
    `${out}/2-b.png\thttps://github.com/acme/widget/issues/7#c1`,
    `${out}/3-b.png\thttps://github.com/acme/widget/issues/7#c4`,
  ]);
  assert.ok(existsSync(path.join(out, "1-a.png")));
  const calls = execFileSync("cat", [log], { encoding: "utf8" });
  assert.match(calls, /Accept: application\/vnd\.github\.full\+json/);
  assert.match(calls, /curl https:\/\/private-user-images\.githubusercontent\.com\/1\/a\.png\?jwt=x&y=1/);
  assert.equal(calls.match(/^curl /gm).length, 3);
});

// origin/main をデフォルト、origin/cc-epic-7 を Epic ブランチとして持つ作業リポジトリを作る
function makeRepo() {
  const repo = mkdtempSync(path.join(tmpdir(), "gh-compat-repo-"));
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "work");
  git("-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("update-ref", "refs/remotes/origin/cc-epic-7", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  return repo;
}

function runBaseBranch(responses, extra = []) {
  const dir = mkdtempSync(path.join(tmpdir(), "gh-compat-"));
  makeGhStub(dir, responses);
  return spawnSync("bash", [scriptPath, "base-branch", "12", ...extra], {
    encoding: "utf8",
    cwd: makeRepo(),
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      STUB_LOG: path.join(dir, "log"),
      GH_COMPAT_OWNER_REPO: "acme/widget",
    },
  });
}

test("base-branch は parent の Epic ブランチがあればそれを返す", () => {
  const r = runBaseBranch({ "issues/12/parent": "7\n" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "cc-epic-7");
});

test("base-branch は parent が無ければデフォルトブランチを返す", () => {
  const r = runBaseBranch({ "issues/12/parent -i": "HTTP/2.0 404 Not Found\n\n{}\n" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "main");
});

test("base-branch は parent を取得できないとき、既定では倒した先を exit 3 で返し、--strict では失敗する", () => {
  const loose = runBaseBranch({});
  assert.equal(loose.status, 3);
  assert.equal(loose.stdout.trim(), "main");
  const strict = runBaseBranch({}, ["--strict"]);
  assert.equal(strict.status, 1);
  assert.equal(strict.stdout.trim(), "");
});
