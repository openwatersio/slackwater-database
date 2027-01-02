#!/usr/bin/env node
// Decide which REFMAR records can use the zéro hydrographique (ZH) as chart
// datum, and write the decisions to chart-zero.json.
//
//   node sources/ticon/check-chart-zero.ts path/to/RAM.csv <edition year>
//
// RAM.csv comes from SHOM's Références Altimétriques Maritimes package:
// https://diffusion.shom.fr/ (Licence Ouverte 2.0).
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { StationData } from "@slackwater/database";
import { DATA_DIR } from "@slackwater/stations";
import type { ChartZeroDecision } from "./chart-zero.ts";

const SERVICE =
  "https://services.data.shom.fr/maregraphie/service/completetidegauge";
/** Mean levels further apart than this hold a record back for review. */
const MEAN_LEVEL_SCREEN = 0.1;
/** The RAM gives mean levels to 0.01 m, so a smaller excess decides nothing. */
const MEAN_LEVEL_TOLERANCE = 0.01;
/** Records held back for a reason the screens below don't see. */
const HOLDS: Record<string, string> = {
  "nantes_usine_brulee-399-fra-refmar":
    "shares its RAM site with nantes_salorges-6143-fra-refmar, whose mean level does not confirm the zero",
};

interface Gauge {
  id_ram?: string | null;
  verticalRef?: {
    zero_hydro?: string | null;
    zh_ref?: string | null;
    nom_ref?: string | null;
  } | null;
}

async function gauge(number: string): Promise<Gauge> {
  const response = await fetch(`${SERVICE}/${number}`, {
    headers: { Referer: "https://data.shom.fr/" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`SHOM ${number}: ${response.status}`);
  return (await response.json()) as Gauge;
}

const number = (value: string | null | undefined) => {
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`Not a number: ${value}`);
  return parsed;
};
const round = (value: number) => Number(value.toFixed(3));

function decide(
  station: StationData,
  { id_ram, verticalRef }: Gauge,
  sites: Map<string, Record<string, string>>,
): ChartZeroDecision {
  const id = station.source.id;
  const site = id_ram ? sites.get(id_ram) : undefined;
  const meanLevel = number(site?.["NM"]);
  const lowestTide = number(site?.["PBMA"]);
  const zero = number(verticalRef?.zh_ref);
  const ramZero = number(site?.["ZH_Ref"]);
  const msl = station.datums["MSL"];
  const difference =
    station.datum_frame === "gauge" &&
    msl !== undefined &&
    meanLevel !== undefined
      ? round(msl - meanLevel)
      : undefined;
  const evidence = {
    ...(id_ram ? { site: id_ram } : {}),
    ...(meanLevel === undefined ? {} : { mean_level: meanLevel }),
    ...(lowestTide === undefined ? {} : { lowest_tide: lowestTide }),
    ...(difference === undefined ? {} : { msl_difference: difference }),
    ...(zero === undefined
      ? {}
      : { zero_elevation: zero, elevation_datum: verticalRef!.nom_ref! }),
  };
  const held = (reason: string) => ({ chart_zero: false, ...evidence, reason });
  if (verticalRef?.zero_hydro !== "zero_hydrographique")
    return held("SHOM does not reference the gauge to the ZH");
  if (station.datum_frame !== "gauge")
    return held("the record has no gauge zero");
  if (difference === undefined)
    return held("the RAM has no mean level for the gauge");
  if (zero !== ramZero)
    return held("SHOM's gauge service and the RAM place the ZH differently");
  if (Math.abs(difference) > MEAN_LEVEL_SCREEN + MEAN_LEVEL_TOLERANCE)
    return held("the record's mean level does not confirm the zero");
  if (HOLDS[id]) return held(HOLDS[id]);
  return { chart_zero: true, ...evidence };
}

const [path, edition] = process.argv.slice(2);
if (!path || !/^\d{4}$/.test(edition ?? ""))
  throw new Error("Usage: check-chart-zero.ts path/to/RAM.csv <edition year>");
const [header, ...lines] = (await readFile(path, "utf8"))
  .replace(/^\uFEFF/, "")
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => line.split("\t"));
const sites = new Map(
  lines.map((cells) => {
    const row = Object.fromEntries(header!.map((key, i) => [key, cells[i]!]));
    return [row["SITE"]!, row];
  }),
);
const root = join(DATA_DIR, "ticon");
const files = (await readdir(root))
  .filter((name) => name.endsWith("-fra-refmar.json"))
  .sort();
const stations: Record<string, ChartZeroDecision> = {};
for (let i = 0; i < files.length; i += 4)
  await Promise.all(
    files.slice(i, i + 4).map(async (name) => {
      const station = JSON.parse(
        await readFile(join(root, name), "utf8"),
      ) as StationData;
      const id = station.source.id;
      const code = id.match(/-(\d+)-fra-refmar$/)![1]!;
      stations[id] = decide(station, await gauge(code), sites);
    }),
  );
await writeFile(
  new URL("chart-zero.json", import.meta.url),
  JSON.stringify(
    {
      source: "SHOM, Références Altimétriques Maritimes",
      edition,
      license: "Licence Ouverte 2.0",
      method:
        "REFMAR heights are measured from the ZH, so CD is 0 in the gauge frame.",
      stations: Object.fromEntries(
        Object.entries(stations).sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
    },
    null,
    2,
  ) + "\n",
);
const values = Object.entries(stations);
console.log(
  `${values.filter(([, v]) => v.chart_zero).length} of ${values.length} records use the ZH.`,
);
for (const [id, v] of values.filter(([, v]) => !v.chart_zero))
  console.log(`${id}\t${v.msl_difference ?? ""}\t${v.reason}`);
