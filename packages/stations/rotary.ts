/**
 * The rotary class of each harmonic current record (`current.rotary`), from
 * current-charts §10 in openwatersio/slackwater-ios: the strongest cross-axis
 * speed a record's model produces over a calendar year, over its strongest
 * along-axis speed, averaged over ROTARY_YEARS. slackwater-ios's
 * `tools/rotary-ratio.mjs` reports the same ratio, and the two must agree
 * near the cutoff.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { createCurrentPredictor } from "@slackwater/engine";
import type {
  ConstituentDefinition,
  DatabaseConstituents,
  HarmonicConstituent,
  NodeCorrections,
  StationInput,
} from "@slackwater/database";
// From source: the database's own build runs this before its dist exists.
import {
  definitionIndex,
  stationDefinitions,
} from "../database/src/constituent-definitions.ts";

/**
 * A mean ratio at or above this is rotary. current-charts §10 sets it between
 * the reversing channels, which stay at 0.47 or below, and open water whose
 * direction sweeps the compass, from 0.62 up.
 */
export const ROTARY_CUTOFF = 0.55;

/**
 * Six years apart, close to a third of the 18.6-year nodal cycle, so their
 * mean stands in for the whole cycle (current-charts §10). These exact years,
 * so the database and slackwater-ios's report agree.
 */
export const ROTARY_YEARS = [2026, 2032, 2038] as const;

/** The engine's 10-minute timeline step, in seconds, as the report samples. */
const STEP = 600;

/** What the engine predicts a record's vector from, as a reader of the file hands it over. */
export interface RotaryModel {
  constituents: HarmonicConstituent[];
  minorConstituents: HarmonicConstituent[];
  floodDirection?: number;
  ebbDirection?: number;
  meanFlow?: number;
  minorMeanFlow?: number;
  azimuth?: number;
  definitions: ConstituentDefinition[];
  nodeCorrections?: NodeCorrections;
  latitude?: number;
}

// The file stores these as 32-bit floats; predict from what readers get.
const f32 = Math.fround;
const stored = (constituents: HarmonicConstituent[]) =>
  constituents.map(({ name, amplitude, phase }) => ({
    name,
    amplitude: f32(amplitude),
    phase: f32(phase),
  }));

/**
 * The model the file stores for `station`, or undefined for a record outside
 * the class: a subordinate reduces from its reference's major-axis events, and
 * a CHS gate or a record without minor-axis constants has no cross-axis flow.
 */
export function rotaryModel(
  station: StationInput,
  constituents: DatabaseConstituents,
  shared: ReadonlyMap<string, ConstituentDefinition> = definitionIndex(
    constituents.definitions,
    "shared definitions",
  ),
): RotaryModel | undefined {
  const current = station.current;
  if (
    station.kind !== "current" ||
    station.type === "subordinate" ||
    !current ||
    current.offsets ||
    current.chs_fit ||
    !current.minor_constituents?.length ||
    !station.harmonic_constituents?.length
  )
    return undefined;
  const source = station.source
    ? constituents.sources?.get(station.source.name)
    : undefined;
  const own = definitionIndex(
    source?.constituent_definitions ?? [],
    station.source?.name ?? station.id,
  );
  const names = [
    ...station.harmonic_constituents,
    ...current.minor_constituents,
  ].map(({ name }) => name);
  const nodeCorrections = source?.node_corrections;
  const optional = (value: number | undefined) =>
    value === undefined ? undefined : f32(value);
  const model: RotaryModel = {
    constituents: stored(station.harmonic_constituents),
    minorConstituents: stored(current.minor_constituents),
    definitions: stationDefinitions(names, own, shared),
  };
  const scalars = {
    floodDirection: optional(current.flood_direction),
    ebbDirection: optional(current.ebb_direction),
    meanFlow: optional(current.mean_flow),
    minorMeanFlow: optional(current.minor_mean_flow),
    azimuth: optional(current.azimuth),
  };
  for (const [key, value] of Object.entries(scalars))
    if (value !== undefined) model[key as keyof typeof scalars] = value;
  if (nodeCorrections && nodeCorrections !== "iho")
    model.nodeCorrections = nodeCorrections;
  // Foreman's formulas take the latitude of the station whose constants they correct.
  if (nodeCorrections === "foreman") model.latitude = station.latitude!;
  return model;
}

/**
 * One calendar year's strongest cross-axis speed over its strongest
 * along-axis speed, in UTC, from the engine's 10-minute timeline.
 */
export function yearRatio(model: RotaryModel, year: number): number {
  const { constituents, ...options } = model;
  const timeline = createCurrentPredictor(
    constituents,
    options,
  ).getTimelinePrediction({
    start: new Date(Date.UTC(year, 0, 1)),
    end: new Date(Date.UTC(year + 1, 0, 1)),
    timeFidelity: STEP,
  });
  let along = 0;
  let cross = 0;
  for (const { speed, magnitude } of timeline) {
    // A vector predictor gives every sample its full speed; without it the
    // cross-axis flow is unknown, not zero.
    if (magnitude === undefined)
      throw new Error(`${year}: the engine gave a sample no magnitude`);
    along = Math.max(along, Math.abs(speed));
    cross = Math.max(
      cross,
      Math.sqrt(Math.max(0, magnitude ** 2 - speed ** 2)),
    );
  }
  const ratio = cross / along;
  // No along-axis flow leaves the ratio undefined: neither class is known.
  if (!Number.isFinite(ratio))
    throw new Error(
      `${year}: no finite rotary ratio (cross ${cross} kn over along ${along} kn)`,
    );
  return ratio;
}

/** The ratio for each of ROTARY_YEARS; `label` names the record in an error. */
export function yearRatios(model: RotaryModel, label = "model"): number[] {
  return ROTARY_YEARS.map((year) => {
    try {
      return yearRatio(model, year);
    } catch (error) {
      throw new Error(`${label}: ${(error as Error).message}`, {
        cause: error,
      });
    }
  });
}

export const meanRatio = (years: readonly number[]) =>
  years.reduce((a, b) => a + b, 0) / years.length;

const ENGINE_VERSION: string = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.resolve("@slackwater/engine"))),
      "..",
      "package.json",
    ),
    "utf8",
  ),
).version;

// This file's own text stands for the rule, so any edit to how a ratio is
// computed predicts every record again.
const RULE = createHash("sha256")
  .update(readFileSync(fileURLToPath(import.meta.url)))
  .digest("hex");

/**
 * A key for everything a ratio depends on: the model, the years, the step,
 * this file's rule and the engine version. Two records with the same key have
 * the same ratios.
 */
export function modelKey(model: RotaryModel): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        engine: ENGINE_VERSION,
        rule: RULE,
        years: ROTARY_YEARS,
        step: STEP,
        model,
      }),
    )
    .digest("hex");
}

/** By model key, each of ROTARY_YEARS' ratios. */
type Cache = Record<string, number[]>;

const isYearRatios = (value: unknown): value is number[] =>
  Array.isArray(value) &&
  value.length === ROTARY_YEARS.length &&
  value.every((r) => typeof r === "number" && Number.isFinite(r) && r >= 0);

/** The cache's well-formed entries; anything else is predicted again. */
function readCache(path: string): Cache {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object") return {};
  return Object.fromEntries(
    Object.entries(parsed).filter(([, years]) => isYearRatios(years)),
  );
}

/** A model to predict, with the record id that names it in an error. */
export interface RotaryJob {
  label: string;
  model: RotaryModel;
}

/** Computes ratios for `jobs` across worker threads, in input order. */
async function computeAll(
  jobs: RotaryJob[],
  threads: number,
): Promise<number[][]> {
  const workers = Math.min(jobs.length, threads);
  if (workers <= 1)
    return jobs.map(({ label, model }) => yearRatios(model, label));
  const chunks: RotaryJob[][] = Array.from({ length: workers }, () => []);
  jobs.forEach((job, i) => chunks[i % workers]!.push(job));
  const results = await Promise.all(
    chunks.map(
      (chunk) =>
        new Promise<number[][]>((resolve, reject) => {
          const worker = new Worker(
            new URL("./rotary-worker.ts", import.meta.url),
            { workerData: chunk },
          );
          worker.once("message", resolve);
          worker.once("error", reject);
          worker.once("exit", (code) => {
            if (code !== 0)
              reject(new Error(`rotary worker stopped with exit code ${code}`));
          });
        }),
    ),
  );
  return jobs.map((_, i) => results[i % workers]![Math.floor(i / workers)]!);
}

/**
 * Each in-scope record's mean ratio, by id. Ratios are cached in `cachePath`
 * under their model key, so a rebuild only predicts records whose model, the
 * engine or the rule changed: every NOAA record together takes about four
 * minutes of CPU time otherwise, split across `threads` worker threads.
 */
export async function rotaryRatios(
  stations: readonly StationInput[],
  constituents: DatabaseConstituents,
  {
    cachePath,
    threads = availableParallelism(),
  }: { cachePath?: string; threads?: number } = {},
): Promise<Map<string, number>> {
  const shared = definitionIndex(
    constituents.definitions,
    "shared definitions",
  );
  const keyed = stations.flatMap((station) => {
    const model = rotaryModel(station, constituents, shared);
    return model ? [{ id: station.id, model, key: modelKey(model) }] : [];
  });
  const cache = cachePath ? readCache(cachePath) : {};
  const missing = [
    ...new Map(
      keyed
        .filter(({ key }) => !cache[key])
        .map(({ id, key, model }) => [key, { label: id, model }]),
    ),
  ];
  const computed = await computeAll(
    missing.map(([, job]) => job),
    threads,
  );
  missing.forEach(([key], i) => (cache[key] = computed[i]!));
  // Only the keys in use, so the cache never outgrows the bundle.
  const kept = Object.fromEntries(keyed.map(({ key }) => [key, cache[key]!]));
  if (
    cachePath &&
    (missing.length || Object.keys(kept).length !== Object.keys(cache).length)
  ) {
    // A name of its own, so two builds in one checkout never share a file.
    const temporary = `${cachePath}.${process.pid}-${randomUUID()}.tmp`;
    mkdirSync(dirname(cachePath), { recursive: true });
    try {
      writeFileSync(temporary, JSON.stringify(kept));
      renameSync(temporary, cachePath);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  return new Map(keyed.map(({ id, key }) => [id, meanRatio(cache[key]!)]));
}

/**
 * Sets `current.rotary` on each record whose mean ratio reaches the cutoff,
 * and clears it everywhere else.
 */
export function markRotary(
  stations: readonly StationInput[],
  ratios: ReadonlyMap<string, number>,
): void {
  for (const { id, current } of stations) {
    if (!current) continue;
    if ((ratios.get(id) ?? 0) >= ROTARY_CUTOFF) current.rotary = true;
    else delete current.rotary;
  }
}
