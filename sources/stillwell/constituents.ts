import { constituents as catalog } from "@slackwater/engine";
import { PUBLISHED_PRECISION } from "@slackwater/stations";
import type { StationData } from "@slackwater/database";

type HarmonicConstituent = StationData["harmonic_constituents"][number];
import type { ConstituentRow } from "./store.ts";

/** The catalog prints speeds to seven decimals of a degree per hour, so two
 *  speeds further apart than half the last digit are different lines. */
const SPEED_TOLERANCE = 5e-8;

/**
 * The catalog line a kept constituent was fitted as. Several lines share a
 * frequency and differ only in their nodal correction, and Stillwell names
 * them by rule, so a name counts only on the line the row describes: the
 * definition must have the row's speed and, where the catalog gives Doodson
 * numbers, the row's. Compounds the catalog defines by their members alone
 * are checked by speed. Throws for a row with no such definition, which the
 * engine this database builds with couldn't predict as fitted.
 */
export function resolve(row: ConstituentRow): string {
  const line = Object.hasOwn(catalog, row.name) ? catalog[row.name] : undefined;
  if (!line)
    throw new Error(
      `${row.id}: @slackwater/engine has no definition for ${row.name}`,
    );
  if (!(Math.abs(line.speed - row.speed) <= SPEED_TOLERANCE))
    throw new Error(
      `${row.id}: ${row.name} was fitted at ${row.speed}°/h, and the engine's is ${line.speed}°/h`,
    );
  const doodson = line.coefficients;
  if (
    doodson &&
    (doodson.length !== row.doodson.length ||
      doodson.some((n, i) => n !== row.doodson[i]))
  )
    throw new Error(
      `${row.id}: ${row.name} was fitted with Doodson numbers ${row.doodson.join(" ")}, and the engine's are ${doodson.join(" ")}`,
    );
  return line.name;
}

/**
 * A fit's kept constituents as a record stores them: under the engine's name
 * for the line, in Stillwell's order, at the source's stored precision. A
 * constituent that rounds to no amplitude isn't stored.
 */
export function storedConstituents(
  source: string,
  rows: readonly ConstituentRow[],
): HarmonicConstituent[] {
  const precision = PUBLISHED_PRECISION[source];
  if (!precision) throw new Error(`no stored precision for source ${source}`);
  const stored: HarmonicConstituent[] = [];
  const names = new Set<string>();
  for (const row of [...rows].sort((a, b) => a.rank - b.rank)) {
    if (!row.kept) continue;
    if (
      row.amplitude_m === null ||
      row.phase_deg === null ||
      !Number.isFinite(row.amplitude_m) ||
      !Number.isFinite(row.phase_deg) ||
      row.amplitude_m < 0
    )
      throw new Error(`${row.id}: kept ${row.name} has no usable constants`);
    const name = resolve(row);
    if (names.has(name))
      throw new Error(`${row.id}: two kept constituents resolve to ${name}`);
    names.add(name);
    const amplitude = Number(row.amplitude_m.toFixed(precision.amplitude));
    if (amplitude === 0) continue;
    const phase =
      Number((((row.phase_deg % 360) + 360) % 360).toFixed(precision.phase)) %
      360;
    stored.push({ name, amplitude, phase });
  }
  return stored;
}
