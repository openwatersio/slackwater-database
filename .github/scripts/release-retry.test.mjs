import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resumeRelease } from "./resume-release.mjs";

const version = "1.0.4-beta.20261201";
const sha = "a".repeat(40);
const tag = "v" + version;
const names = [
  "slackwater-20261201.tcd",
  "slackwater-20261201.tcdb",
  "NOTICE",
  "LICENSE",
];

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), "database-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function github(
  t,
  { commit = sha, release = null, releaseIds, afterUpload } = {},
) {
  const dir = directory(t);
  for (const name of names) writeFileSync(join(dir, name), name);
  const writes = [];
  const gh = (...args) => {
    if (args[1] === "graphql")
      return JSON.stringify({
        data: {
          repository: {
            ref: commit && { target: { __typename: "Commit", oid: commit } },
          },
        },
      });
    if (args[1] === "--paginate") {
      assert.deepEqual(args, [
        "api",
        "--paginate",
        "repos/{owner}/{repo}/releases?per_page=100",
        "--jq",
        `.[] | select(.tag_name == "${tag}") | .id`,
      ]);
      return releaseIds ?? (release ? String(release.id) : "");
    }
    if (args[1] === "repos/{owner}/{repo}/releases/123") {
      const uploaded = writes.filter((call) =>
        call[3]?.startsWith("https://uploads.github.com/"),
      );
      const assets = uploaded.length > 0 ? names.map(asset) : release.assets;
      return JSON.stringify({
        tag_name: tag,
        ...release,
        assets,
        ...(uploaded.length ? afterUpload : {}),
      });
    }
    writes.push(args);
  };
  return {
    run: (options) => resumeRelease(version, sha, dir, gh, options),
    writes,
    dir,
  };
}

function asset(name) {
  return {
    name,
    state: "uploaded",
    digest: "sha256:" + createHash("sha256").update(name).digest("hex"),
  };
}

test("reserves an absent tag without replacing an existing ref", (t) => {
  const { run, writes } = github(t, { commit: null });
  assert.equal(run(), "create");
  assert.deepEqual(writes, [
    [
      "api",
      "--method",
      "POST",
      "repos/{owner}/{repo}/git/refs",
      "-f",
      "ref=refs/tags/" + tag,
      "-f",
      "sha=" + sha,
    ],
  ]);
});

test("resumes the original draft and retries an interrupted upload", (t) => {
  const release = {
    id: 123,
    draft: true,
    upload_url:
      "https://uploads.github.com/repos/openwatersio/slackwater-database/releases/123/assets{?name,label}",
    target_commitish: sha,
    assets: [
      asset(names[0]),
      asset("NOTICE"),
      { id: 42, name: "LICENSE", state: "starter", size: 128 },
    ],
  };
  const { run, writes, dir } = github(t, { release });
  assert.equal(run(), "complete");
  assert.deepEqual(writes, [
    ["api", "--method", "DELETE", "repos/{owner}/{repo}/releases/assets/42"],
    ...[names[1], "LICENSE"].map((name) => [
      "api",
      "--method",
      "POST",
      "https://uploads.github.com/repos/openwatersio/slackwater-database/releases/123/assets?name=" +
        name,
      "--header",
      "Content-Type: application/octet-stream",
      "--input",
      join(dir, name),
    ]),
    [
      "api",
      "--method",
      "PATCH",
      "repos/{owner}/{repo}/releases/123",
      "-F",
      "draft=false",
      "-F",
      "prerelease=true",
    ],
  ]);
});

test("does not promote a draft retagged during upload", (t) => {
  const { run, writes } = github(t, {
    release: {
      id: 123,
      draft: true,
      target_commitish: sha,
      upload_url:
        "https://uploads.github.com/repos/openwatersio/slackwater-database/releases/123/assets{?name,label}",
      assets: [],
    },
    afterUpload: { tag_name: "v1.0.4-beta.20261202" },
  });
  assert.throws(run, /changed or is missing a verified asset/);
  assert.equal(
    writes.some((call) => call.includes("PATCH")),
    false,
  );
});

test("preserves matching published assets, title and notes", (t) => {
  const release = {
    id: 123,
    draft: false,
    target_commitish: "main",
    assets: names.map(asset),
  };
  const { run, writes } = github(t, { release });
  assert.equal(run(), "complete");
  assert.deepEqual(writes, []);
});

test("refuses overlapping release drafts before reserving a tag", (t) => {
  const { run, writes } = github(t, { commit: null, releaseIds: "123\n124" });
  assert.throws(run, /Ambiguous release IDs/);
  assert.deepEqual(writes, []);
});

test("stops before writing on a conflicting tag, draft or completed asset", (t) => {
  const release = { id: 123, draft: true, target_commitish: sha, assets: [] };
  for (const state of [
    { commit: "b".repeat(40), release },
    { commit: null, release: { ...release, target_commitish: "b".repeat(40) } },
    { release: { ...release, tag_name: "v1.0.4-beta.20261202" } },
    {
      release: { ...release, assets: [{ ...asset("NOTICE"), state: "open" }] },
    },
    {
      release: {
        ...release,
        assets: [{ ...asset("NOTICE"), digest: "sha256:different" }],
      },
    },
  ]) {
    const { run, writes } = github(t, state);
    assert.throws(run, /points to|release targets|belongs to|does not match/);
    assert.deepEqual(writes, []);
  }
});

test("a legacy release needs an ancestral main run and matching retained npm archive", (t) => {
  const workflow = readFileSync(
    new URL("../workflows/publish.yml", import.meta.url),
    "utf8",
  );
  const step = workflow.match(
    /name: Validate station metadata\n[\s\S]*?\n        run: \|\n((?:          .*\n)+)/,
  )[1];
  const dir = directory(t);
  const bytes = "original package bytes";
  const integrity =
    "sha512-" + createHash("sha512").update(bytes).digest("base64");
  const mock = `
    mktemp() { printf '%s' "$FIXTURE_DIR"; }
    npm() {
      case "$*" in
        "view @slackwater/database dist-tags "*) printf '%s' '{"beta":"${version}"}';;
        "view @slackwater/database@${version} dist.integrity "*) printf '%s' "$MOCK_INTEGRITY";;
        "run validate") printf 'validated %s\n' "$PUBLISHED_REF";;
        *) return 88;;
      esac
    }
    gh() {
      case "$1" in
        release) return 0;;
        api) printf '{"path":".github/workflows/publish.yml","head_branch":"main","event":"workflow_dispatch","head_sha":"%s"}' "$MOCK_HEAD";;
        run) printf '%s' "${bytes}" > "$FIXTURE_DIR/slackwater-database-${version}.tgz";;
        *) return 90;;
      esac
    }
    git() {
      case "$1" in
        show-ref) return 1;;
        merge-base) [ "$3" = "${sha}" ];;
        *) return 89;;
      esac
    }
  `;
  const run = (head, expected = integrity, runId = "123") =>
    spawnSync("bash", ["-eo", "pipefail", "-c", mock + "\n" + step], {
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_REPOSITORY: "openwatersio/slackwater-database",
        LEGACY_RUN: runId,
        MOCK_HEAD: head,
        MOCK_INTEGRITY: expected,
        FIXTURE_DIR: dir,
      },
    });
  const success = run(sha);
  assert.equal(success.status, 0, success.stdout + success.stderr);
  assert.equal(success.stdout.trim(), `validated ${sha}`);
  for (const head of ["", "b".repeat(40)]) {
    const result = run(head);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /no verified source commit/);
    assert.doesNotMatch(result.stdout, /validated /);
  }
  assert.match(
    run(sha, "sha512:bad").stdout,
    /does not match the original release/,
  );
  assert.match(
    run(sha, integrity, "").stdout,
    /Provide its original release run/,
  );
});

test("the OIDC step publishes only a missing version and accepts only the same prepared tarball", (t) => {
  // Exercise the inline job itself. The OIDC runner downloads only package data.
  const workflow = readFileSync(
    new URL("../workflows/publish.yml", import.meta.url),
    "utf8",
  );
  const step = workflow.match(
    /id: npm-publish\n[\s\S]*?\n        run: \|\n((?:          .*\n)+)/,
  )[1];
  const dir = directory(t);
  const bin = join(dir, "bin");
  for (const name of ["bin", "release", "package"]) mkdirSync(join(dir, name));
  const pkg = { name: "@slackwater/database", version };
  writeFileSync(join(dir, "package/package.json"), JSON.stringify(pkg));
  const tarball = `./release/slackwater-database-${version}.tgz`;
  execFileSync("tar", ["czf", tarball, "package"], { cwd: dir });
  const integrity =
    "sha512-" +
    createHash("sha512")
      .update(readFileSync(join(dir, tarball)))
      .digest("base64");
  writeFileSync(
    join(bin, "curl"),
    `#!/bin/sh
[ "$4" = "$RUNNER_TEMP/npm-version.json" ] || exit 99
if [ "$7" = "https://registry.npmjs.org/@slackwater%2Fdatabase" ]; then
  printf '%s' "$MOCK_PACKAGE" > "$4"
  printf 200
  exit 0
fi
[ "$7" = "https://registry.npmjs.org/@slackwater%2Fdatabase/$RELEASE_VERSION" ] || exit 99
printf '%s' "$MOCK_METADATA" > "$4"
printf '%s' "$MOCK_STATUS"
exit "$MOCK_CURL_EXIT"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "npm"),
    '#!/bin/sh\nif [ "$1" = root ]; then printf "%s\\n" "$REAL_NPM_ROOT"; else printf "%s\\n" "$@" >> "$RUNNER_TEMP/publishes"; fi\n',
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "gh"),
    '#!/bin/sh\ncase "$2" in */git/ref/tags/*) printf "%s\\n" "$MOCK_TAG_SHA";; *) printf "%s\\n" "$MOCK_RESERVED";; esac\n',
    { mode: 0o755 },
  );
  const npmRoot = execFileSync("npm", ["root", "-g"], {
    encoding: "utf8",
  }).trim();
  function run(
    status,
    digest,
    curlExit = 0,
    current = "1.0.4-beta.20261130",
    reserved = "",
    tagCommit = sha,
  ) {
    return spawnSync("bash", ["-c", step], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        RUNNER_TEMP: dir,
        GITHUB_REPOSITORY: "openwatersio/slackwater-database",
        GITHUB_SHA: sha,
        MOCK_TAG_SHA: tagCommit,
        RELEASE_VERSION: version,
        MOCK_METADATA: JSON.stringify({ ...pkg, dist: { integrity: digest } }),
        MOCK_STATUS: status,
        MOCK_CURL_EXIT: String(curlExit),
        MOCK_PACKAGE: JSON.stringify({ "dist-tags": { beta: current } }),
        MOCK_RESERVED: reserved,
        REAL_NPM_ROOT: npmRoot,
      },
    }).status;
  }
  assert.equal(run("200", integrity), 0);
  for (const [status, digest, curlExit] of [
    ["200", "sha512:wrong", 0],
    ["503", integrity, 0],
    ["401", integrity, 0],
    ["000", integrity, 7],
  ]) {
    assert.notEqual(run(status, digest, curlExit), 0);
  }
  assert.notEqual(run("404", undefined, 0, "1.0.4-beta.20261202"), 0);
  assert.notEqual(run("404", undefined, 0, "invalid"), 0);
  assert.notEqual(
    run("404", undefined, 0, undefined, "1.0.4-beta.20261202"),
    0,
  );
  assert.notEqual(run("404", undefined, 0, undefined, "", "b".repeat(40)), 0);
  assert.throws(() => readFileSync(join(dir, "publishes")), { code: "ENOENT" });
  assert.equal(run("404", undefined), 0);
  assert.deepEqual(
    readFileSync(join(dir, "publishes"), "utf8").trim().split("\n"),
    [
      "publish",
      tarball,
      "--ignore-scripts",
      "--registry=https://registry.npmjs.org",
      "--tag",
      "beta",
    ],
  );
});
