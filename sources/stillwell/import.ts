import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import semver from "semver";
import { parse } from "yaml";
import type { StationData } from "@slackwater/database";
import {
  DATA_DIR,
  distance,
  MAX_DEDUP_DISTANCE,
  normalize,
  save,
} from "@slackwater/stations";
import { storedConstituents } from "./constituents.ts";
import { buildRecord } from "./record.ts";
import { readSource, type ConstituentRow, type SourceFiles } from "./store.ts";

const ROOT = join(import.meta.dirname, "..", "..");

/** The Stillwell sources whose fits this importer writes, each to
 *  `data/<source>/`, with the credit its stations carry in Stillwell
 *  (`attribution`), which the source's one credit line in its metadata.yaml
 *  covers. A source with a data directory keyed by the agency's own codes
 *  (`kartverket`, `jma`, `dmi`) can't be added: its fits would collide with
 *  those records. */
export const SOURCES: Record<string, { attribution: string }> = {
  smhi: { attribution: "SMHI" },
};

/** Stillwell holds a source id as it is in paths only when it is made of
 *  these characters and isn't all dots (its `src/store/paths.ts`). */
const URL_SAFE = /^[\w.~-]+$/;

export interface ImportContext {
  /** `name` in `sources/<source>/metadata.yaml`. */
  sourceName: string;
  /** `node_corrections` there: the family the database declares for the source. */
  nodeCorrections: string | undefined;
  /** The `@slackwater/engine` version the database builds with. */
  engine: string;
  /** Whether `data/ticon/<id>.json` exists. */
  hasTicon: (id: string) => boolean;
  /** The ids of this database's records of other sources within the
   *  farthest distance at which the quality evaluation can call two records
   *  duplicates. */
  nearby: (latitude: number, longitude: number) => string[];
}

export interface Outcome {
  id: string;
  /** `saved`: a record to write. `held`: a fit with constants that waits.
   *  `unfitted`: Stillwell's row gives a reason and no constants. */
  status: "saved" | "held" | "unfitted";
  reason?: string;
  record?: StationData;
}

const key = (row: { id: string; version: string | null }) =>
  `${row.id} ${row.version}`;

/**
 * What to do with each of a source's fit rows. A fit at a gauge this
 * database already holds a record of is held: which of the two ships is the
 * held-out verdict's to decide, and until it runs the fit isn't written,
 * since a record in `data/` would be ranked against the other by proximity
 * and quality score. The gauge has a record when Stillwell links the station
 * to a GESLA series TICON analyzed, or when any record lies within the
 * farthest distance at which the quality evaluation can call two records
 * duplicates. A record of the gauge that Stillwell doesn't link and that is
 * placed farther off than that isn't found.
 * Throws on anything the files shouldn't hold, so a bad row stops the
 * import, not one station.
 */
export function planImport(
  source: string,
  files: SourceFiles,
  context: ImportContext,
): Outcome[] {
  const profile = SOURCES[source];
  if (!profile) throw new Error(`${source}: not a source this importer writes`);
  if (!files.fits.length) throw new Error(`${source}: no fit rows`);
  const fitted = files.fits.filter((f) => f.reason === null);
  // The database declares the family per source, so every fit of a source
  // carries the one its metadata declares.
  const families = [...new Set(fitted.map((f) => f.node_corrections))];
  if (families.some((f) => f !== context.nodeCorrections))
    throw new Error(
      `${source}: fits name nodal corrections ${families.join(", ")}, and its metadata declares ${context.nodeCorrections ?? "none"}`,
    );

  const unique = <T>(rows: T[], id: (row: T) => string, what: string) => {
    const map = new Map<string, T>();
    for (const row of rows) {
      if (map.has(id(row))) throw new Error(`${id(row)}: two ${what} rows`);
      map.set(id(row), row);
    }
    return map;
  };
  const stations = unique(files.stations, (s) => s.id, "station");
  const datums = unique(files.datums, (d) => `${key(d)} ${+d.fitted}`, "datum");
  const constituents = new Map<string, ConstituentRow[]>();
  for (const row of files.constituents) {
    const rows = constituents.get(key(row));
    if (rows) rows.push(row);
    else constituents.set(key(row), [row]);
  }

  const outcomes: Outcome[] = [];
  const ids = new Set<string>();
  for (const fit of [...files.fits].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (ids.has(fit.id)) throw new Error(`${fit.id}: two fit rows`);
    ids.add(fit.id);
    const station = stations.get(fit.id);
    if (!station) throw new Error(`${fit.id}: no row in stations.parquet`);
    if (station.chart_datum === undefined)
      throw new Error(`${fit.id}: stations.parquet has no chart_datum column`);
    if (
      fit.id !== `${source}/${station.source_id}` ||
      !URL_SAFE.test(station.source_id) ||
      /^\.+$/.test(station.source_id)
    )
      throw new Error(`${fit.id}: its source id can't name a data file`);
    if (fit.reason !== null) {
      outcomes.push({ id: fit.id, status: "unfitted", reason: fit.reason });
      continue;
    }
    // A name the engine learned after this database's version can't be
    // predicted here, so the database's engine is never older than the fit's.
    const engine = fit.engine.replace(/^@slackwater\/engine@/, "");
    if (!semver.valid(engine) || semver.gt(engine, context.engine))
      throw new Error(
        `${fit.id}: fitted with ${fit.engine}, and this database builds with ${context.engine}`,
      );

    // Every fit's rows are read into a record before any is held, so a file
    // the importer shouldn't see stops the run while its fits are all held.
    const fitKey = `${key(fit)} ${+fit.fitted}`;
    const datumRow = datums.get(fitKey);
    if (!datumRow) throw new Error(`${fit.id}: no row in fits/datums`);
    const stored = storedConstituents(source, constituents.get(key(fit)) ?? []);
    if (!stored.length) throw new Error(`${fit.id}: no kept constituents`);
    const record = normalize(
      buildRecord({
        source,
        sourceName: context.sourceName,
        station,
        fit,
        datums: datumRow,
        constituents: stored,
      }),
    );
    // Checked on the normalized record: `normalize` drops another country's
    // national datums, and keeps a chart datum it is given.
    if (
      station.chart_datum !== null &&
      !Object.hasOwn(record.datums ?? {}, station.chart_datum)
    )
      throw new Error(
        `${fit.id}: its chart datum, ${station.chart_datum}, isn't among its datums`,
      );

    const records = [
      ...new Set([
        ...(station.same_as ?? [])
          .filter((s) => s.startsWith("gesla/"))
          .map((s) => s.slice("gesla/".length))
          .filter(context.hasTicon)
          .map((s) => `ticon/${s}`),
        ...context.nearby(record.latitude, record.longitude),
      ]),
    ].sort();
    if (records.length) {
      outcomes.push({
        id: fit.id,
        status: "held",
        reason: `the gauge has ${records.join(", ")}, and the held-out verdict decides which ships`,
      });
      continue;
    }
    // `normalize` gives a record without a chart datum this database's own
    // choice, and the choice is Stillwell's, so the fit waits for it.
    if (station.chart_datum === null) {
      outcomes.push({
        id: fit.id,
        status: "held",
        reason: "Stillwell gives its station no chart datum",
      });
      continue;
    }
    // One credit line per source is all a record carries, so a station that
    // asks for another waits for a credit of its own.
    if (station.attribution !== profile.attribution) {
      outcomes.push({
        id: fit.id,
        status: "held",
        reason: `its credit, ${station.attribution}, isn't the one SOURCES gives ${source}`,
      });
      continue;
    }
    outcomes.push({ id: fit.id, status: "saved", record });
  }
  return outcomes;
}

/** What `sources/<source>/metadata.yaml` and the installed engine give a run. */
export function importContext(source: string): ImportContext {
  const metadata = parse(
    readFileSync(join(ROOT, "sources", source, "metadata.yaml"), "utf8"),
  ) as { name: string; node_corrections?: string };
  const engine = JSON.parse(
    readFileSync(
      join(ROOT, "node_modules", "@slackwater", "engine", "package.json"),
      "utf8",
    ),
  ).version as string;
  return {
    sourceName: metadata.name,
    nodeCorrections: metadata.node_corrections,
    engine,
    hasTicon: (id) =>
      URL_SAFE.test(id) && existsSync(join(DATA_DIR, "ticon", `${id}.json`)),
    nearby: nearbyRecords(source, DATA_DIR),
  };
}

/** Every record in `dataDir` outside `source`'s own directory, by distance. */
export function nearbyRecords(
  source: string,
  dataDir: string,
): ImportContext["nearby"] {
  const records: { id: string; latitude: number; longitude: number }[] = [];
  for (const dir of readdirSync(dataDir, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name === source) continue;
    for (const file of readdirSync(join(dataDir, dir.name))) {
      if (!file.endsWith(".json")) continue;
      const { latitude, longitude } = JSON.parse(
        readFileSync(join(dataDir, dir.name, file), "utf8"),
      ) as { latitude: number; longitude: number };
      records.push({
        id: `${dir.name}/${file.slice(0, -".json".length)}`,
        latitude,
        longitude,
      });
    }
  }
  return (latitude, longitude) =>
    records
      .filter(
        (r) =>
          // A degree of latitude is 111 km, so this skips the far ones.
          Math.abs(r.latitude - latitude) < 0.01 &&
          distance(latitude, longitude, r.latitude, r.longitude) <=
            MAX_DEDUP_DISTANCE,
      )
      .map((r) => r.id);
}

// Usage: npm run import -w sources/stillwell -- <source> [--dir <store copy>]
if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { dir: { type: "string" } },
  });
  const [source] = positionals;
  if (!source || !Object.hasOwn(SOURCES, source) || positionals.length > 1)
    throw new Error(
      `usage: import.ts <${Object.keys(SOURCES).join("|")}> [--dir <dir>]`,
    );
  const outcomes = planImport(
    source,
    await readSource(source, values.dir),
    importContext(source),
  );
  const saved = outcomes.filter((o) => o.status === "saved");
  // Dropping a record retires a published station, so it is a reviewed
  // change to data/, never a side effect of a fit that stopped being saved.
  const out = join(DATA_DIR, source);
  const written = new Set(saved.map((o) => `${o.record!.source.id}.json`));
  const dropped = existsSync(out)
    ? (await readdir(out)).filter((f) => f.endsWith(".json") && !written.has(f))
    : [];
  if (dropped.length)
    throw new Error(
      `${source}: this import would leave out ${dropped.join(", ")}; remove them from data/${source} first if they should go`,
    );
  for (const outcome of saved) await save(source, outcome.record!);
  for (const { record: _, ...outcome } of outcomes)
    console.log(JSON.stringify(outcome));
  const count = (status: Outcome["status"]) =>
    outcomes.filter((o) => o.status === status).length;
  console.error(
    `${source}: ${count("saved")} saved, ${count("held")} held, ${count("unfitted")} unfitted`,
  );
}
