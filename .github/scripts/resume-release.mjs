import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repository = "repos/{owner}/{repo}";
const lookup = `query ($owner: String!, $repo: String!, $ref: String!) {
  repository(owner: $owner, name: $repo) {
    ref(qualifiedName: $ref) { target { oid __typename } }
  }
}`;

// The pinned release action creates new releases. A retry uploads only missing
// files and preserves any title, notes and completed assets on the existing one.
export function resumeRelease(
  version,
  sha,
  directory,
  gh,
  { reserveOnly = false } = {},
) {
  const tag = `v${version}`;
  const ref = `refs/tags/${tag}`;
  const date = version.split(".").at(-1);
  const files = [
    `slackwater-${date}.tcd`,
    `slackwater-${date}.tcdb`,
    "NOTICE",
    "LICENSE",
  ];
  const digests = new Map(
    files.map((name) => [
      name,
      "sha256:" +
        createHash("sha256")
          .update(readFileSync(join(directory, name)))
          .digest("hex"),
    ]),
  );
  const result = JSON.parse(
    gh(
      "api",
      "graphql",
      "-F",
      "owner={owner}",
      "-F",
      "repo={repo}",
      "-f",
      `ref=${ref}`,
      "-f",
      `query=${lookup}`,
    ),
  ).data.repository;
  let target = result.ref?.target;
  while (target?.__typename === "Tag") {
    const { object } = JSON.parse(
      gh("api", `${repository}/git/tags/${target.oid}`),
    );
    target = {
      oid: object.sha,
      __typename: object.type === "tag" ? "Tag" : object.type,
    };
  }
  if (target && target.oid !== sha)
    throw new Error(`${tag} points to ${target.oid}, expected ${sha}`);
  // Authenticated release listings include interrupted drafts, even before a
  // tag has a public release. Two owners of the same tag need a human decision.
  const releaseId = gh(
    "api",
    "--paginate",
    `${repository}/releases?per_page=100`,
    "--jq",
    `.[] | select(.tag_name == ${JSON.stringify(tag)}) | .id`,
  ).trim();
  if (releaseId && !/^\d+$/.test(releaseId))
    throw new Error(`Ambiguous release IDs for ${tag}: ${releaseId}`);
  const release = releaseId
    ? JSON.parse(gh("api", `${repository}/releases/${releaseId}`))
    : null;
  if (release && release.tag_name !== tag)
    throw new Error(
      `Release now belongs to ${release.tag_name}, expected ${tag}`,
    );
  if (
    release &&
    (release.draft ||
      !target ||
      /^[0-9a-f]{40}$/.test(release.target_commitish)) &&
    release.target_commitish !== sha
  )
    throw new Error(
      `${tag} release targets ${release.target_commitish}, expected ${sha}`,
    );

  const missing = [];
  const abandoned = [];
  for (const [name, digest] of digests) {
    const asset = release?.assets.find((asset) => asset.name === name);
    if (!asset) missing.push(join(directory, name));
    else if (asset.state === "starter") {
      abandoned.push(asset.id);
      missing.push(join(directory, name));
    } else if (asset.state !== "uploaded" || asset.digest !== digest)
      throw new Error(
        `Existing asset ${name} does not match the prepared artifact`,
      );
  }

  // Reserve the tag without a force-update. A racing creator makes this run fail safely.
  if (!target)
    gh(
      "api",
      "--method",
      "POST",
      `${repository}/git/refs`,
      "-f",
      `ref=${ref}`,
      "-f",
      `sha=${sha}`,
    );
  if (reserveOnly) return "reserved";
  if (!release) return "create";
  for (const id of abandoned)
    gh("api", "--method", "DELETE", `${repository}/releases/assets/${id}`);
  if (missing.length) {
    const upload = new URL(release.upload_url.split("{")[0]);
    if (
      upload.origin !== "https://uploads.github.com" ||
      !upload.pathname.endsWith(`/releases/${release.id}/assets`)
    )
      throw new Error(`Invalid upload URL for release ${release.id}`);
    for (const file of missing) {
      upload.searchParams.set("name", file.split("/").at(-1));
      gh(
        "api",
        "--method",
        "POST",
        upload.href,
        "--header",
        "Content-Type: application/octet-stream",
        "--input",
        file,
      );
    }
  }
  if (release.draft) {
    const ready = JSON.parse(gh("api", `${repository}/releases/${release.id}`));
    if (
      !ready.draft ||
      ready.tag_name !== tag ||
      ready.target_commitish !== sha ||
      [...digests].some(
        ([name, digest]) =>
          !ready.assets.some(
            (asset) =>
              asset.name === name &&
              asset.state === "uploaded" &&
              asset.digest === digest,
          ),
      )
    )
      throw new Error(
        `Draft ${release.id} changed or is missing a verified asset`,
      );
    gh(
      "api",
      "--method",
      "PATCH",
      `${repository}/releases/${release.id}`,
      "-F",
      "draft=false",
      "-F",
      `prerelease=${version.includes("-")}`,
    );
  }
  return "complete";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = resumeRelease(
    process.env.RELEASE_VERSION,
    process.env.GITHUB_SHA,
    "release",
    (...args) =>
      execFileSync("gh", args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
      }),
    { reserveOnly: process.argv[2] === "--reserve-only" },
  );
  appendFileSync(process.env.GITHUB_OUTPUT, `result=${result}\n`);
}
