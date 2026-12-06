// Smoke-tests the built artifacts (not src), so a broken published package can't
// slip through. Runs after build. Imports the Node, browser, and worker ESM
// entries, checks a reference and a subordinate station resolve their
// prediction data, and asserts the browser/worker bundles respect their
// runtime constraints (no node:fs; the worker additionally may not fetch or
// touch import.meta.url during module evaluation — Cloudflare Workers allow
// neither).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const dist = new URL("../dist/", import.meta.url);

// The browser bundle fetches the database file relative to the module. Node's
// fetch can't read file: URLs, so serve it from disk here; in a real browser
// the bundler serves the asset.
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("file:")) {
    return new Response(readFileSync(fileURLToPath(url)));
  }
  return realFetch(url, init);
};

function check(db, api, label) {
  assert.ok(
    api.countryAliases("TR").includes("Türkiye"),
    `${label}: registry alias`,
  );
  for (const station of db.all) {
    assert.ok(
      api.credits?.has(station.source.name),
      `${label}: credit decision for ${station.source.name}`,
    );
    assert.equal(
      api.attributionWithCredit(
        api.credits.get(station.source.name),
        station.license,
      ),
      station.attribution,
      `${label}: attribution for ${station.id}`,
    );
  }
  assert.ok(
    api.buildDatabase([db.accepted[0]], {
      credits: api.credits,
      constituents: db.constituents,
    }).length > 0,
  );

  const ref = db.accepted.find(
    (s) => s.type === "reference" && s.harmonic_constituents.length > 0,
  );
  assert.ok(ref, `${label}: a reference station with harmonics`);
  assert.ok(
    ref.harmonic_constituents.length > 0,
    `${label}: reference harmonics`,
  );
  assert.ok(Object.keys(ref.datums).length > 0, `${label}: reference datums`);

  const sub = db.accepted.find((s) => s.type === "subordinate" && s.offsets);
  assert.ok(sub, `${label}: a subordinate station`);
  assert.ok(
    sub.harmonic_constituents.length > 0,
    `${label}: subordinate resolves reference harmonics`,
  );

  assert.ok(db.search("seattle")[0]?.name, `${label}: search`);
  assert.ok(
    db.nearest({ latitude: 47.6, longitude: -122.3 }),
    `${label}: nearest`,
  );
  assert.ok(db.datums.length > 0, `${label}: datums export`);
}

const realAtob = globalThis.atob;
async function checkEntry(bundle, label) {
  const fetchForLoading = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error(`${label}: fetch during import`);
  };
  globalThis.atob = () => {
    throw new Error(`${label}: base64 decode during import`);
  };
  let api;
  try {
    api = await import(new URL(`${bundle}/index.js`, dist));
  } finally {
    if (bundle !== "worker") globalThis.fetch = fetchForLoading;
    globalThis.atob = realAtob;
  }
  const db = await api.loadStations();
  globalThis.fetch = () => {
    throw new Error(`${label}: fetch during lookup or rebuild`);
  };
  const station = db.byId("noaa/9447130");
  assert.ok(station, `${label}: individual lookup`);
  assert.equal(db.byId(station.id), station, `${label}: cached identity`);
  assert.equal(
    db.all.find((s) => s.id === station.id),
    station,
  );
  try {
    check(db, api, label);
  } finally {
    globalThis.fetch = fetchForLoading;
  }
}

await checkEntry("node", "node ESM");
await checkEntry("browser", "browser ESM");

// require() of the ESM entry works only while its module graph is synchronous;
// this fails with ERR_REQUIRE_ASYNC_MODULE if top-level await sneaks back in.
const require = createRequire(import.meta.url);
const nodeApi = require(fileURLToPath(new URL("node/index.js", dist)));
check(await nodeApi.loadStations(), nodeApi, "node require");

// The worker bundle must start with no fetch and no filesystem, like a
// Cloudflare Worker's global scope: poison fetch through its import and its
// bundled load to prove neither calls it, since the database ships inside.
await checkEntry("worker", "worker ESM");
globalThis.fetch = realFetch;

for (const bundle of ["node", "browser", "worker"]) {
  const src = readFileSync(
    fileURLToPath(new URL(`${bundle}/index.js`, dist)),
    "utf8",
  );
  assert.ok(
    !src.includes("@openwaters/c5y-n8r"),
    `${bundle} bundle must embed the development-only country dependency`,
  );
}

for (const bundle of ["browser", "worker"]) {
  const src = readFileSync(
    fileURLToPath(new URL(`${bundle}/index.js`, dist)),
    "utf8",
  );
  assert.ok(
    !/["'](?:node:)?fs(?:\/promises)?["']/.test(src),
    `${bundle} bundle must not reference node:fs`,
  );
}
const workerSrc = readFileSync(
  fileURLToPath(new URL("worker/index.js", dist)),
  "utf8",
);
assert.ok(
  !workerSrc.includes("import.meta.url"),
  "worker bundle must not use import.meta.url",
);

// Cloudflare counts a Worker's uncompressed size and allows 64 MiB on every
// plan. This bundle is one module of a consumer's Worker, so it gets half of
// that, and data growth past it fails here, not at a consumer's deploy.
// Cloudflare also gives a Worker 1 second to start and 128 MB of memory,
// which only a deployed Worker can measure.
const WORKER_BUDGET = 32 * 1024 * 1024;
const size = Buffer.byteLength(workerSrc);
assert.ok(
  size < WORKER_BUDGET,
  `worker bundle is ${(size / 1048576).toFixed(1)} MiB; its budget is ` +
    `${WORKER_BUDGET / 1048576} of the 64 MiB Cloudflare allows a Worker`,
);

console.log("smoke: node ESM + node require + browser ESM + worker ESM OK");
