// Generates the FlatBuffers database the module reads at runtime.
//
// Emits under src/generated/ (git-ignored, regenerated on build/test):
//   fbs/            flatc-generated TypeScript for schemas/database.fbs
//   slackwater.tcdb  the database file (shipped in dist and as a release asset)
//
// Run with `node --experimental-transform-types` — the generated FlatBuffers
// code uses TypeScript enums, which plain type stripping cannot erase.

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import stillwell from "../../../metadata/stillwell-gauges.json" with { type: "json" };
import iwls from "../../../metadata/chs-live.json" with { type: "json" };
import chsCodes from "../../../metadata/chs-station-codes.json" with { type: "json" };
import {
  loadProductionCatalogue,
  markRotary,
  rotaryRatios,
} from "@slackwater/stations";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "src", "generated");

// Generate the FlatBuffers accessors. flatc emits ".js" relative imports;
// rewrite them to ".ts" so node can run this code directly (the repo
// convention for node-run TypeScript — bundlers and vitest resolve it too).
mkdirSync(outDir, { recursive: true });
for (const schema of ["database.fbs"]) {
  execFileSync("flatc", ["--ts", "-o", join(outDir, "fbs"), schema], {
    cwd: join(root, "..", "..", "schemas"),
    stdio: "inherit",
  });
}

function rewriteImports(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) rewriteImports(path);
    else if (entry.name.endsWith(".ts")) {
      const source = readFileSync(path, "utf8");
      writeFileSync(path, source.replaceAll(`.js';`, `.ts';`));
    }
  }
}
rewriteImports(join(outDir, "fbs"));

// The builder imports the code generated above, so load it only now.
const { buildDatabase } = await import("../src/database/builder.ts");

const { version } = JSON.parse(
  readFileSync(join(root, "package.json"), "utf8"),
);
// The catalogue reads data/, stations/, and metadata/ from the repo root.
const catalogue = await loadProductionCatalogue(join(root, "..", ".."));
const chsAvailability = new Map(Object.entries(iwls.ports));
const gauges: Readonly<Record<string, { gauge: string; datum: string }>> =
  stillwell.gauges;
const remainingChsCodes = new Map(Object.entries(chsCodes.stations));
const canonicalIds = new Map<string, string>();
for (const station of catalogue.stations) {
  const code = remainingChsCodes.get(station.id);
  if (code !== undefined) {
    if (
      !/^\d{5}$/.test(code) ||
      station.source?.name !== "Canadian Hydrographic Service"
    ) {
      throw new Error(`${station.id}: invalid CHS station cross-reference`);
    }
    station.chs_station_code = code;
    const canonicalId = `chs/${code}`;
    if (station.id !== canonicalId) {
      if (!station.id.startsWith("chs-")) {
        throw new Error(`${station.id}: expected CHS key ${canonicalId}`);
      }
      canonicalIds.set(station.id, canonicalId);
    }
    station.source.id = code;
    const suffix = station.kind === "current" ? "/currents" : "";
    station.source.url = `${chsCodes.source}/${code}${suffix}`;
    remainingChsCodes.delete(station.id);
  }
  const gauge = gauges[station.id];
  const datum = station.chart_datum;
  if (
    station.kind !== "current" &&
    station.type === "reference" &&
    gauge &&
    datum === gauge.datum &&
    Number.isFinite(station.datums["MSL"]) &&
    Number.isFinite(station.datums[datum])
  ) {
    station.stillwell_gauge = gauge.gauge;
  }
  if (station.kind !== "current" && code !== undefined) {
    const available = chsAvailability.get(code);
    if (available !== undefined) {
      station.chs_live = { available, checked_at: iwls.checked_at };
      chsAvailability.delete(code);
    }
  }
}
if (remainingChsCodes.size) {
  throw new Error(
    `CHS codes for unknown stations: ${[...remainingChsCodes.keys()].join(", ")}`,
  );
}
if (chsAvailability.size) {
  throw new Error(
    `CHS availability for unknown tide codes: ${[...chsAvailability.keys()].join(", ")}`,
  );
}
// Ratios are cached under their model inputs, so only changed records are
// predicted again; a cold cache costs every record three years of samples.
const ratios = await rotaryRatios(catalogue.stations, catalogue.constituents, {
  cachePath: join(root, "..", "..", "tmp", "rotary", "ratios.json"),
});
markRotary(catalogue.stations, ratios);
canonicalIds.set("chs-malibu-rapids", "slackwater/1-malibu");
const stationIds = new Set(catalogue.stations.map(({ id }) => id));
const newIds = new Set<string>();
for (const [oldId, id] of canonicalIds) {
  if (!stationIds.has(oldId) || stationIds.has(id) || newIds.has(id)) {
    throw new Error(`Invalid canonical station key ${oldId} -> ${id}`);
  }
  newIds.add(id);
}
const canonical = (id: string) => canonicalIds.get(id) ?? id;
const identityOnly = catalogue.stations.filter(
  ({ id }) =>
    !catalogue.providerTideIds.has(id) && !catalogue.providerCurrentIds.has(id),
).length;
for (const station of catalogue.stations) {
  const id = canonicalIds.get(station.id);
  if (id) {
    station.legacy_id = station.id;
    station.id = id;
  }
  const current = station.current;
  if (station.offsets)
    station.offsets.reference = canonical(station.offsets.reference);
  if (current?.offsets)
    current.offsets.reference = canonical(current.offsets.reference);
  if (current?.derived)
    current.derived.reference = canonical(current.derived.reference);
  if (current?.tide_reference)
    current.tide_reference = canonical(current.tide_reference);
  if (station.quality) {
    station.quality.id = station.id;
    if (station.quality.redundant) {
      station.quality.redundant = canonical(station.quality.redundant);
    }
  }
}
for (const route of [...catalogue.routes.tide, ...catalogue.routes.current]) {
  route.station_ids = route.station_ids.map(canonical);
}
const database = buildDatabase(catalogue.stations, {
  version,
  routes: catalogue.routes,
  credits: catalogue.credits,
  constituents: catalogue.constituents,
});

writeFileSync(join(outDir, "slackwater.tcdb"), database);
writeFileSync(
  join(outDir, "credits.ts"),
  `// Generated from sources/*/metadata.yaml by generate-database.ts.\nexport const credits: ReadonlyMap<string, string | null> = new Map(${JSON.stringify([...catalogue.credits])});\n`,
);
const stationCounts = (field: "country_code" | "region_code" | "locality") =>
  catalogue.stations.filter((station) => station[field]).length;
console.log(
  [
    `generated slackwater.tcdb: ${(database.length / 1048576).toFixed(1)} MB`,
    `${catalogue.stations.length} stations`,
    `${catalogue.stations.filter(({ kind }) => (kind ?? "tide") === "tide").length} tides`,
    `${catalogue.stations.filter(({ kind }) => kind === "current").length} currents`,
    `${catalogue.stations.filter(({ current }) => current?.rotary).length} rotary of ${ratios.size} with minor axes`,
    `${identityOnly} identity-only`,
    `${catalogue.routes.tide.length} tide routes`,
    `${catalogue.routes.current.length} current routes`,
    `${stationCounts("country_code")} country codes`,
    `${stationCounts("region_code")} region codes`,
    `${stationCounts("locality")} localities`,
  ].join(", "),
);
