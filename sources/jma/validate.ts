import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createTidePredictor } from "@slackwater/engine";
import { DATA_DIR, predictionOptions } from "@slackwater/stations";
import type { DatabaseSource, StationData } from "@slackwater/database";
import {
  verifySnapshot,
  FIXTURES_DIR,
  PREDICTION_STATIONS,
  stationIds,
} from "./import.ts";
import { parsePredictions, SOURCE_NAME } from "./jma.ts";
export async function validate(dir = FIXTURES_DIR, dataDir = DATA_DIR) {
  const snapshot = await verifySnapshot(dir);
  const { harmonics } = snapshot;
  if (
    JSON.stringify((await stationIds(join(dataDir, "jma"))).sort()) !==
    JSON.stringify(harmonics.map((h) => h.id).sort())
  )
    throw new Error("Snapshot and imported station sets differ");
  const stations = new Map<string, StationData>();
  for (const h of harmonics) {
    const station = JSON.parse(
      await readFile(join(dataDir, "jma", `${h.id}.json`), "utf8"),
    ) as StationData;
    if (
      station.source.id !== h.id ||
      station.latitude !== h.latitude ||
      station.longitude !== h.longitude ||
      !isDeepStrictEqual(station.epoch, h.epoch) ||
      !isDeepStrictEqual(station.harmonic_constituents, h.constituents) ||
      station.datums["MSL"] !== 0 ||
      station.datums["CD"] !== -h.z0 ||
      station.chart_datum !== "CD"
    )
      throw new Error(`Imported record differs from JMA snapshot: ${h.id}`);
    stations.set(h.id, station);
  }
  return compareWeeks(snapshot, (id) => {
    const station = stations.get(id)!;
    return createTidePredictor(station.harmonic_constituents, {
      offset: -station.datums["CD"]!,
    });
  });
}

export async function validateArtifact(source?: DatabaseSource) {
  const { definitionIndex, loadStations } =
    await import("@slackwater/database");
  const snapshot = await verifySnapshot();
  const db = await loadStations(source);
  const stations = db.all.filter(({ id }) => id.startsWith("jma/"));
  const expectedIds = new Set(snapshot.harmonics.map(({ id }) => `jma/${id}`));
  if (
    !isDeepStrictEqual(new Set(stations.map(({ id }) => id)), expectedIds) ||
    stations.length !== expectedIds.size
  )
    throw new Error("Snapshot and packaged JMA station sets differ");
  for (const station of stations) {
    if (station.kind !== "tide" || station.type !== "reference")
      throw new Error(`${station.id}: expected a JMA reference tide station`);
    const definitions = station.constituent_definitions;
    if (!definitions?.length)
      throw new Error(`${station.id}: missing constituent definitions`);
    const names = definitionIndex(definitions, station.id);
    const required = [
      ...station.harmonic_constituents.map(({ name }) => name),
      ...definitions.flatMap(({ members }) =>
        (members ?? []).map(([name]) => name),
      ),
    ];
    for (const name of required)
      if (!names.has(name))
        throw new Error(`${station.id}: no packaged definition for ${name}`);
    const datums = station.datums;
    if (
      station.chart_datum !== "CD" ||
      !Number.isFinite(datums["CD"]) ||
      datums["MSL"] !== 0
    )
      throw new Error(
        `${station.id}: expected JMA tide-table datum CD in the MSL = 0 frame`,
      );
  }
  const weeks = compareWeeks(snapshot, (id) => {
    const station = db.byId(`jma/${id}`)!;
    const latitude = station.node_corrections_latitude;
    return createTidePredictor(station.harmonic_constituents, {
      definitions: station.constituent_definitions!,
      nodeCorrections: station.node_corrections,
      ...(latitude !== undefined ? { latitude } : {}),
      offset: -station.datums["CD"]!,
    });
  });
  const accepted = new Set(db.accepted.map(({ id }) => id));
  for (const id of PREDICTION_STATIONS)
    if (!accepted.has(`jma/${id}`))
      throw new Error(
        `jma/${id}: benchmark station is absent from the accepted catalogue`,
      );
  for (const { id, constituents, z0, epoch } of snapshot.harmonics) {
    const station = db.byId(`jma/${id}`)!;
    const options = predictionOptions({
      source: { name: SOURCE_NAME },
      latitude: station.latitude,
    });
    if (
      station.source.name !== SOURCE_NAME ||
      !isDeepStrictEqual(station.epoch, epoch) ||
      station.node_corrections !== (options.nodeCorrections ?? "iho") ||
      station.node_corrections_latitude !== options.latitude
    )
      throw new Error(
        `jma/${id}: packaged prediction metadata differs from the source`,
      );
    const lines = new Map(
      station.harmonic_constituents.map((line) => [line.name, line]),
    );
    if (
      station.harmonic_constituents.length !== constituents.length ||
      station.datums["CD"] !== Math.fround(-z0) ||
      constituents.some(({ name, amplitude, phase }) => {
        const line = lines.get(name);
        return (
          line?.amplitude !== Math.fround(amplitude) ||
          line.phase !== Math.fround(phase)
        );
      })
    )
      throw new Error(
        `jma/${id}: packaged harmonics or chart datum differ from JMA snapshot`,
      );
  }
  return weeks;
}

function compareWeeks(
  { harmonics, contents }: Awaited<ReturnType<typeof verifySnapshot>>,
  predictorFor: (id: string) => ReturnType<typeof createTidePredictor>,
) {
  const results = [];
  for (const [path, html] of contents) {
    if (!path.endsWith("-predictions.html")) continue;
    const id = path.slice(0, 2),
      h = harmonics.find((h) => h.id === id);
    if (!h || !html.includes(`毎時潮位　${h.name}<`))
      throw new Error(`Prediction station mismatch: ${path}`);
    const predictor = predictorFor(id);
    const points = parsePredictions(html);
    const errors = points.map(
      (p) => predictor.getWaterLevelAtTime({ time: p.time }).level - p.level,
    );
    const rmse = Math.sqrt(
        errors.reduce((s, e) => s + e * e, 0) / errors.length,
      ),
      maximum = Math.max(...errors.map(Math.abs));
    // Project regression limits; not a statement of publisher uncertainty.
    if (!Number.isFinite(rmse) || rmse > 0.03 || maximum > 0.065)
      throw new Error(
        `${path}: prediction comparison failed: RMSE ${rmse}, max ${maximum} m`,
      );
    results.push({ path, points: points.length, rmse, maximum });
  }
  if (results.length !== 4 * PREDICTION_STATIONS.length)
    throw new Error("Expected four seasonal comparisons for each station");
  return results;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, path] = process.argv.slice(2);
  if ((mode !== undefined && mode !== "--artifact") || process.argv.length > 4)
    throw new Error("Usage: node validate.ts [--artifact [database.tcdb]]");
  const result =
    mode === "--artifact"
      ? validateArtifact(
          path === undefined
            ? undefined
            : resolve(process.env["INIT_CWD"] ?? process.cwd(), path),
        )
      : validate();
  result.then(console.table).catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
