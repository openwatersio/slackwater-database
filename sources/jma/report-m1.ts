// Compares four readings of JMA's M1 with JMA's hourly tables for 2019 to 2026,
// each year against that year's own constants. M1's nodal correction turns with
// the Moon's perigee once in 8.85 years, so a single year can't tell them apart.
//
//   npm run report:m1 -w sources/jma
//
// Changes no tracked file. The first run fetches 48 pages from JMA, 3 s apart,
// into tmp/jma-m1, and later runs read them from there.

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createTidePredictor } from "@slackwater/engine";
import type { ConstituentDefinition } from "@slackwater/database";
import { verifySnapshot } from "./import.ts";
import { parseHarmonics } from "./jma.ts";

const STATIONS = ["TK", "NH", "TA"];
const YEARS = [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const CACHE = join(import.meta.dirname, "..", "..", "tmp", "jma-m1");
const BASE = "https://www.data.jma.go.jp/kaiyou";

/** A page's parsed contents, cached only if it parses. */
async function page<T>(
  name: string,
  url: string,
  parse: (text: string) => T,
): Promise<T> {
  const path = join(CACHE, name);
  if (existsSync(path)) return parse(await readFile(path, "utf8"));
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok)
    throw new Error(`Request failed (${response.status}): ${url}`);
  const text = await response.text();
  const parsed = parse(text);
  await writeFile(path, text);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  return parsed;
}

/** 24 hourly heights in cm, then yymmdd: https://www.data.jma.go.jp/kaiyou/db/tide/suisan/readme.html */
function parseYear(text: string, year: number) {
  const lines = text.split("\n").filter((line) => line.trim());
  const days = (Date.UTC(year + 1, 0) - Date.UTC(year, 0)) / 86_400_000;
  const dates = new Set(lines.map((line) => line.slice(72, 78)));
  if (lines.length !== days || dates.size !== days)
    throw new Error(
      `${year}: expected ${days} days, read ${lines.length} lines and ${dates.size} dates`,
    );
  return lines.flatMap((line) => {
    const [y, month, day] = [72, 74, 76].map((i) =>
      Number(line.slice(i, i + 2)),
    ) as [number, number, number];
    if (2000 + y !== year) throw new Error(`Unexpected date in: ${line}`);
    // JHOD averages two years' nodal terms on these days, so JMA may too.
    if ((month === 1 && day === 1) || (month === 12 && day === 31)) return [];
    return Array.from({ length: 24 }, (_, hour) => {
      const height = line.slice(hour * 3, hour * 3 + 3);
      if (!/^ *-?\d+$/.test(height)) throw new Error(`Bad height in: ${line}`);
      return {
        time: Date.UTC(year, month - 1, day, hour - 9),
        level: Number(height) / 100,
      };
    });
  });
}

// A name the engine has no nodal formula for takes only its members' correction.
const uncorrected = (members: [string, number][]): ConstituentDefinition => ({
  name: "M1_REPORT",
  speed: 14.492052,
  coefficients: [1, 0, 0, 0, 0, 0, 0],
  members,
});
// `turn` is added to the stored phase, which is JMA's plus 90°.
const READINGS: Record<
  string,
  { turn: number; definition?: ConstituentDefinition }
> = {
  "JHOD's M1": { turn: 0 },
  "No correction": { turn: -90, definition: uncorrected([]) },
  "Half of M2's": { turn: -90, definition: uncorrected([["M2", 0.5]]) },
  "Catalog's M1C": { turn: -90 },
};

await mkdir(CACHE, { recursive: true });
const { harmonics } = await verifySnapshot();
const columns = Object.keys(READINGS);
const squares: number[][] = columns.map(() => []);
console.log(`| Station-year | ${columns.join(" | ")} |`);
console.log(`| --- |${" --: |".repeat(columns.length)}`);
for (const id of STATIONS)
  for (const year of YEARS) {
    const gauge = harmonics.find((h) => h.id === id)!;
    const { constituents } = await page(
      `${id}-${year}.html`,
      `${BASE}/db/tide/suisan/harms60.php?stn=${id}&year=${year}&tyear=${year}`,
      (html) => parseHarmonics(html, gauge),
    );
    const points = await page(
      `${id}-${year}.txt`,
      `${BASE}/data/db/tide/suisan/txt/${year}/${id}.txt`,
      (text) => parseYear(text, year),
    );
    const row = Object.values(READINGS).map(({ turn, definition }, i) => {
      const levels = new Map(
        createTidePredictor(
          constituents.map((c) =>
            c.name === "M1C"
              ? {
                  ...c,
                  name: definition?.name ?? c.name,
                  phase: c.phase + turn,
                }
              : c,
          ),
          definition ? { definitions: [definition] } : {},
        )
          .getTimelinePrediction({
            start: new Date(points[0]!.time),
            end: new Date(points.at(-1)!.time),
            timeFidelity: 3600,
          })
          .map(({ time, level }) => [+time, level]),
      );
      // The tide-table zero can change between years, so compare about the mean.
      const errors = points.map((p) => levels.get(p.time)! - p.level);
      const mean = errors.reduce((sum, e) => sum + e, 0) / errors.length;
      const square =
        errors.reduce((sum, e) => sum + (e - mean) ** 2, 0) / errors.length;
      squares[i]!.push(square);
      return (1000 * Math.sqrt(square)).toFixed(1);
    });
    console.log(`| ${id} ${year} | ${row.join(" | ")} |`);
  }
const pooled = squares.map((s) =>
  (1000 * Math.sqrt(s.reduce((a, b) => a + b) / s.length)).toFixed(1),
);
console.log(`| All, RMS mm | ${pooled.join(" | ")} |`);
