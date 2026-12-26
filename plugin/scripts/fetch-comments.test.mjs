import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const skills = path.join(path.dirname(fileURLToPath(import.meta.url)), "../skills");
const skip = spawnSync("jq", ["--version"]).status !== 0 && "jq not installed";

function run(script, ghBody) {
  const dir = mkdtempSync(path.join(tmpdir(), "fetch-comments-"));
  const gh = path.join(dir, "gh");
  writeFileSync(gh, `#!/usr/bin/env bash\n${ghBody}\n`);
  chmodSync(gh, 0o755);
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
  return spawnSync("bash", [path.join(skills, script)], { env, encoding: "utf8" });
}

const unresolved = (commentsBody) => `
if [[ "$*" == *--paginate* ]]; then
  ${commentsBody}
elif [[ "$*" == *reviewThreads* ]]; then
  echo '{"data":{"repository":{"pullRequest":{"number":42,"author":{"login":"a"},"reviewRequests":{"nodes":[]},"reviewThreads":{"pageInfo":{"hasNextPage":false,"endCursor":null},"edges":[]}}}}}'
elif [ "$1" = pr ]; then echo 42
else exit 1; fi`;

test("fetch-unresolved-comments returns conversation comments from every page", { skip }, () => {
  const r = run(
    "create-review-fix-plan/scripts/fetch-unresolved-comments.sh",
    unresolved(`for i in $(seq 1 101); do echo '{"author":{"login":"b"},"body":"c","isMinimized":false}'; done`),
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).conversation_comments.length, 101);
});

test("fetch-unresolved-comments fails when conversation comments cannot be fetched", { skip }, () => {
  const r = run("create-review-fix-plan/scripts/fetch-unresolved-comments.sh", unresolved("exit 1"));
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, "");
});

// #1 は取得成功、#2 は failing の番号に含まれるときだけ失敗する
const collection = (failing, labels = '{"nodes":[]}') => `
if [[ "$*" == *" list "* ]]; then printf '1\\n2\\n'; exit 0; fi
for n in ${failing}; do [[ "$*" == *"=$n"* ]] && exit 1; done
page='{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[]}'
one='{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[{"author":{"login":"b"},"body":"c","url":"u","createdAt":"2999-01-01T00:00:00Z","isMinimized":false}]}'
node='{"number":1,"title":"t","url":"u","state":"OPEN","body":"","labels":${labels},"author":${labels === "1" ? "1" : "null"},"closingIssuesReferences":{"nodes":[]},"comments":'$one',"reviewThreads":'$page',"files":'$page'}'
echo '{"data":{"repository":{"issue":'$node',"pullRequest":'$node'}}}'`;

for (const [script, count] of [
  ["update-requirement-rules/scripts/fetch-recent-requirement-issues.sh", "issue_count"],
  ["update-design-md/scripts/fetch-recent-ui-design-prs.sh", "pr_count"],
  ["update-coding-guidelines/scripts/fetch-recent-review-comments.sh", "pr_count"],
]) {
  test(`${path.basename(script)} distinguishes full, partial and failed collection`, { skip }, () => {
    const ok = run(script, collection(""));
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout)[count], 2);

    const partial = run(script, collection("2"));
    assert.equal(partial.status, 3, partial.stderr);
    assert.equal(JSON.parse(partial.stdout)[count], 1);
    assert.match(partial.stderr, /#2/);

    const failed = run(script, collection("1 2"));
    assert.ok(failed.status !== 0 && failed.status !== 3, `status ${failed.status}`);
    assert.equal(failed.stdout, "");

    // 取得は成功しても整形の jq が全件で落ちるケース（空の出力ファイルを成功と数えない）
    const malformed = run(script, collection("", "1"));
    assert.equal(malformed.status, 1, malformed.stderr);
    assert.equal(malformed.stdout, "");
  });
}
