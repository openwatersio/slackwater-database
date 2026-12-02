import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "../../..");
if (process.argv.length !== 4)
  throw new Error("Usage: npm run test:pair -- ENGINE_TGZ DATABASE_TGZ");
const inputs = {
  "@slackwater/engine": realpathSync(
    resolve(process.env.INIT_CWD ?? process.cwd(), process.argv[2]),
  ),
  "@slackwater/database": realpathSync(
    resolve(process.env.INIT_CWD ?? process.cwd(), process.argv[3]),
  ),
};
const consumer = realpathSync(mkdtempSync(join(tmpdir(), "slackwater-pair-")));
try {
  console.log(`Checking candidate packages with Node ${process.version}`);
  const manifest = join(consumer, "package.json");
  writeFileSync(manifest, JSON.stringify({ private: true, type: "module" }));
  execFileSync(
    process.execPath,
    [
      process.env.npm_execpath,
      "install",
      "--ignore-scripts",
      "--strict-peer-deps",
      "--no-audit",
      "--no-fund",
      ...Object.values(inputs),
    ],
    { cwd: consumer, stdio: "inherit" },
  );

  const { packages } = JSON.parse(
    readFileSync(join(consumer, "package-lock.json"), "utf8"),
  );
  const alias = {};
  for (const [name, tarball] of Object.entries(inputs)) {
    const locked = packages["node_modules/" + name];
    const digest =
      "sha512-" +
      createHash("sha512").update(readFileSync(tarball)).digest("base64");
    assert(
      locked?.resolved?.startsWith("file:") && locked.integrity === digest,
      `${name} was not installed from its supplied tarball`,
    );
    const entry = realpathSync(
      fileURLToPath(import.meta.resolve(name, pathToFileURL(manifest).href)),
    );
    const packageDir = join(consumer, "node_modules", name);
    assert(
      entry.startsWith(packageDir + sep),
      `${name} resolves outside the fresh install`,
    );
    alias[name] = entry;
    console.log(`${name}@${locked.version}  ${digest}`);
  }
  const peer = import.meta.resolve(
    "@slackwater/engine",
    pathToFileURL(alias["@slackwater/database"]).href,
  );
  assert.equal(
    fileURLToPath(peer),
    alias["@slackwater/engine"],
    "The database resolves a different engine",
  );

  // The tests and pinned observations live in the checkout. Give their imports the consumer's entry points.
  const config = join(consumer, "vitest.config.mjs");
  writeFileSync(
    config,
    "export default " +
      JSON.stringify({
        root,
        cacheDir: join(consumer, ".vite"),
        resolve: { alias },
      }),
  );
  const env = { ...process.env };
  delete env.SLACKWATER_TCDB;
  execFileSync(
    process.execPath,
    [
      join(root, "node_modules/vitest/vitest.mjs"),
      "run",
      "--config",
      config,
      "--reporter=verbose",
      "sources/jma/test/bundled-artifact.test.ts",
      "packages/database/test/observed-heights.test.ts",
    ],
    { cwd: root, env, stdio: "inherit" },
  );
} finally {
  rmSync(consumer, { recursive: true, force: true });
}
