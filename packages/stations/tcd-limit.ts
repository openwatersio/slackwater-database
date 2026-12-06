import { constituents as catalog } from "@slackwater/engine";

/** libtcd holds this many constituents across a whole TCD file. */
export const TCD_MAX_CONSTITUENTS = 255;

/**
 * The constituent names the TCD export writes: the engine's name for every
 * line with an amplitude at some accepted reference station, as
 * `buildConstituentList` in packages/tcd/build.ts selects them. The TCD
 * compiler is the first thing that counts them otherwise, and it runs in
 * Docker, after a release is under way.
 */
export function tcdConstituentNames(
  stations: readonly {
    type?: string | undefined;
    quality?: { accepted?: boolean | undefined } | undefined;
    harmonic_constituents?:
      readonly { name: string; amplitude: number }[] | undefined;
  }[],
): Set<string> {
  const names = new Set<string>();
  for (const station of stations) {
    if (station.type !== "reference" || station.quality?.accepted === false)
      continue;
    for (const { name, amplitude } of station.harmonic_constituents ?? []) {
      const line = Object.hasOwn(catalog, name) ? catalog[name] : undefined;
      if (line && amplitude !== 0) names.add(line.name);
    }
  }
  return names;
}
