import { existsSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import semver from "semver";
import { parse } from "yaml";
import type { StationData } from "@slackwater/database";
import { DATA_DIR, normalize, save } from "@slackwater/stations";
import { storedConstituents } from "./constituents.ts";
import { buildRecord, CHART_SURFACE_MAX_FROM_LAT } from "./record.ts";
import { readSource, type ConstituentRow, type SourceFiles } from "./store.ts";

const ROOT = join(import.meta.dirname, "..", "..");

/** The Stillwell sources whose fits this importer writes, each to
 *  `data/<source>/`, with the credits its stations carry in Stillwell
 *  (`attribution`), every one of which the source's one credit line in its
 *  metadata.yaml names. A source with a data directory keyed by the agency's
 *  own codes (`kartverket`, `jma`, `dmi`) can't be added: its fits would
 *  collide with those records. */
export const SOURCES: Record<string, { attributions: string[] }> = {
  smhi: { attributions: ["SMHI"] },
  pegelonline: {
    attributions: [
      "Wasserstraßen- und Schifffahrtsverwaltung des Bundes (WSV), PEGELONLINE",
      // The Hamburg gauges, which the port authority runs.
      "Wasserstraßen- und Schifffahrtsverwaltung des Bundes (WSV), PEGELONLINE; Hamburg Port Authority, via Wasserstraßen- und Schifffahrtsverwaltung des Bundes, www.kuestendaten.de",
    ],
  },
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
 * What to do with each of a source's fit rows. Every fit with constants
 * becomes a record, whatever other records this database holds of the gauge:
 * which record of a gauge ships is the quality evaluation's to decide. A fit
 * waits only when its record can't say what the station asks of it, a chart
 * datum or a credit.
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

    // `normalize` gives a record without a chart datum this database's own
    // choice, and the choice is Stillwell's, so the fit waits for it. Most
    // such stations are river gauges above the tide, whose fits needn't
    // make a record at all, so the hold comes before one is built.
    if (station.chart_datum === null) {
      outcomes.push({
        id: fit.id,
        status: "held",
        reason: "Stillwell gives its station no chart datum",
      });
      continue;
    }

    const fitKey = `${key(fit)} ${+fit.fitted}`;
    const datumRow = datums.get(fitKey);
    if (!datumRow) throw new Error(`${fit.id}: no row in datums.parquet`);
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
    if (!Object.hasOwn(record.datums ?? {}, station.chart_datum))
      throw new Error(
        `${fit.id}: its chart datum, ${station.chart_datum}, isn't among its datums`,
      );

    // An agency's chart surface far from the fit's own LAT isn't a low-water
    // surface of this gauge: a land-survey level given where no chart is
    // drawn, or a surface carried from another gauge.
    // The fit's own row holds the chart datum, or the height is the agency's.
    const own = { ...datumRow.predicted, ...datumRow.observed };
    if (!Object.hasOwn(own, station.chart_datum)) {
      const gap = record.datums![station.chart_datum]! - record.datums!["LAT"]!;
      if (!(Math.abs(gap) <= CHART_SURFACE_MAX_FROM_LAT)) {
        outcomes.push({
          id: fit.id,
          status: "held",
          reason: `its chart datum, ${station.chart_datum}, is ${Math.abs(gap).toFixed(2)} m ${gap > 0 ? "above" : "below"} the fit's LAT`,
        });
        continue;
      }
    }
    // One credit line per source is all a record carries, so a station that
    // asks for a credit the line doesn't name waits for one of its own.
    if (!profile.attributions.includes(station.attribution ?? "")) {
      outcomes.push({
        id: fit.id,
        status: "held",
        reason: `its credit, ${station.attribution}, isn't one SOURCES lists for ${source}`,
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
  };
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
