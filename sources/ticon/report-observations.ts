/**
 * What a TICON gauge's own GESLA-4 observations show that its constants can't:
 * the evidence behind CLOCK_ERROR_RECORDS and OBSERVATION_ERROR_RECORDS
 * (packages/stations/filtering.ts).
 *
 *   npm run report:observations -w sources/ticon            the floor share of every published or listed record
 *   npm run report:observations -w sources/ticon -- <id>... the tide month by month, for the named records
 *
 * Downloads GESLA into `tmp/` when it isn't there.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureGeslaData } from "@slackwater/datum-data";
import type { Sample } from "@slackwater/datums";
import {
  CLOCK_ERROR_RECORDS,
  load,
  OBSERVATION_ERROR_RECORDS,
  readStationFiles,
} from "@slackwater/stations";
import { parseTiconSamples } from "./samples.ts";

/** How close to the floor a reading counts as on it, in metres. */
const FLOOR_BAND = 0.03;
const MONTH_MS = 28 * 86_400_000;
const SPEEDS = {
  M2: 28.9841042,
  S2: 30,
  N2: 28.4397295,
  K1: 15.0410686,
  O1: 13.9430356,
};

/** The share of hourly readings within FLOOR_BAND of the 1st percentile. */
export function floorShare(samples: Sample[]): number {
  const onHour = samples.filter((s) => +s.time % 3_600_000 === 0);
  // Some records are never sampled on the hour.
  const levels = (onHour.length ? onHour : samples)
    .map((s) => s.level)
    .sort((a, b) => a - b);
  if (!levels.length) return 0;
  const floor = levels[Math.floor(levels.length * 0.01)]!;
  return levels.filter((l) => l < floor + FLOOR_BAND).length / levels.length;
}

type Tide = Record<keyof typeof SPEEDS, [cos: number, sin: number]>;

/** The tide fitted to one 28-day stretch at a time: M2's amplitude in metres,
 *  and how many hours later than in the first stretch the tide arrives. */
export function monthlyTide(samples: Sample[]) {
  const months = new Map<number, Sample[]>();
  const start = samples.length ? +samples[0]!.time : 0;
  for (const s of samples) {
    if (+s.time % 3_600_000) continue;
    const month = Math.floor((+s.time - start) / MONTH_MS);
    if (!months.has(month)) months.set(month, []);
    months.get(month)!.push(s);
  }
  let first: Tide | undefined;
  return [...months]
    .filter(([, month]) => month.length > 450)
    .map(([month, readings]) => {
      const tide = fitTide(readings);
      first ??= tide;
      return {
        from: new Date(start + month * MONTH_MS).toISOString().slice(0, 10),
        amplitude: Math.hypot(...tide.M2),
        hoursLater: hoursLater(first, tide),
      };
    });
}

/** The delay, to 0.1 h, that best turns `from` into `to`. M2 alone repeats
 *  every 12.42 h, so it can't tell 5 h late from 7.4 h early; K1 and O1 can. */
function hoursLater(from: Tide, to: Tide): number {
  let best = { hours: 0, misfit: Infinity };
  for (let tenths = -130; tenths <= 130; tenths++) {
    const hours = tenths / 10;
    let misfit = 0;
    for (const name of ["M2", "K1", "O1"] as const) {
      const turn = (SPEEDS[name] * hours * Math.PI) / 180;
      const [c, s] = from[name];
      misfit += Math.hypot(
        c * Math.cos(turn) - s * Math.sin(turn) - to[name][0],
        c * Math.sin(turn) + s * Math.cos(turn) - to[name][1],
      );
    }
    if (misfit < best.misfit) best = { hours, misfit };
  }
  return best.hours;
}

/** Least squares on a mean and the five largest constituents, by the normal
 *  equations. */
function fitTide(readings: Sample[]): Tide {
  const names = Object.keys(SPEEDS) as (keyof typeof SPEEDS)[];
  const size = 1 + 2 * names.length;
  const a = Array.from({ length: size }, () => new Float64Array(size + 1));
  for (const { time, level } of readings) {
    const hours = +time / 3_600_000;
    const row = [1];
    for (const name of names) {
      const angle = (((SPEEDS[name] * hours) % 360) * Math.PI) / 180;
      row.push(Math.cos(angle), Math.sin(angle));
    }
    row.push(level);
    for (let i = 0; i < size; i++)
      for (let j = 0; j <= size; j++) a[i]![j]! += row[i]! * row[j]!;
  }
  for (let i = 0; i < size; i++)
    for (let k = 0; k < size; k++) {
      if (k === i) continue;
      const factor = a[k]![i]! / a[i]![i]!;
      for (let j = i; j <= size; j++) a[k]![j]! -= factor * a[i]![j]!;
    }
  const at = (i: number) => a[i]![size]! / a[i]![i]!;
  return Object.fromEntries(
    names.map((name, i) => [name, [at(1 + 2 * i), at(2 + 2 * i)]]),
  ) as Tide;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = await ensureGeslaData();
  const read = async (id: string) =>
    parseTiconSamples(id, await readFile(join(dir, id), "utf-8"));
  const ids = process.argv.slice(2);
  for (const id of ids) {
    const samples = await read(id);
    const { harmonic_constituents } = await load("ticon", id);
    const m2 = harmonic_constituents.find((c) => c.name === "M2")!.amplitude;
    console.log(
      `${id}: M2 ${m2} m in the constants, ${(floorShare(samples) * 100).toFixed(0)}% of readings on the floor`,
    );
    const months = monthlyTide(samples);
    if (!months.length) console.log("  no stretch has enough hourly readings");
    for (const m of months)
      console.log(
        `  ${m.from}  M2 ${m.amplitude.toFixed(2)} m  ${m.hoursLater.toFixed(1).padStart(5)} h later`,
      );
  }
  if (!ids.length) {
    const rows: { id: string; share: number }[] = [];
    for (const { computed } of readStationFiles())
      for (const [id, { quality }] of Object.entries(computed?.sources ?? {}))
        if (
          (id.startsWith("ticon/") && quality?.accepted) ||
          id in CLOCK_ERROR_RECORDS ||
          id in OBSERVATION_ERROR_RECORDS
        )
          rows.push({ id, share: floorShare(await read(id.slice(6))) });
    rows.sort((a, b) => b.share - a.share);
    console.log(
      `${rows.length} published or listed TICON records, by share of readings on the floor`,
    );
    for (const { id, share } of rows.filter((r) => r.share > 0.05))
      console.log(`  ${(share * 100).toFixed(0).padStart(3)}%  ${id}`);
  }
}
