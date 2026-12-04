import { constituents as catalog } from "@slackwater/engine";

/** libtcd holds this many constituents across a whole TCD file. */
export const TCD_MAX_CONSTITUENTS = 255;

/**
 * The most one station may lose to the TCD's selection: the root sum of
 * squares of its amplitudes for the constituents left out, in the station's
 * unit (meters for a tide, knots for a current). `npm run validate` fails
 * past it, so leaving out lines a prediction would miss is a decision and
 * not a side effect of a new source. The bound is this database's own. The
 * most any station loses today is 0.018 m, at Papenburg on the Ems, 1% of
 * the same measure over all its constants.
 */
export const TCD_MAX_STATION_LOSS = 0.025;

export interface TcdStation {
  id?: string | undefined;
  type?: string | undefined;
  quality?: { accepted?: boolean | undefined } | undefined;
  harmonic_constituents?:
    readonly { name: string; amplitude: number }[] | undefined;
}

export interface TcdSelection {
  /** Each constituent the export writes, with its largest amplitude at any station. */
  kept: Map<string, number>;
  /** Each constituent left out, likewise. */
  dropped: Map<string, number>;
  /** Each station that loses constituents, largest loss first. */
  losses: { id: string | undefined; lines: number; rss: number }[];
}

/**
 * The constituents the TCD export writes, and the ones it leaves out to fit
 * libtcd's table. The export keeps the `limit` constituents with the largest
 * amplitude at any accepted reference station, as `buildConstituentList` in
 * packages/tcd/build.ts selects them, under the engine's name for each line.
 * Tide amplitudes are in meters and current amplitudes in knots, and the
 * ranking takes each as it is stored. The TCD compiler runs in Docker, after
 * a release is under way, so validation makes the same selection first.
 */
export function tcdConstituents(
  stations: readonly TcdStation[],
  limit = TCD_MAX_CONSTITUENTS,
): TcdSelection {
  const exported = stations.filter(
    (s) => s.type === "reference" && s.quality?.accepted !== false,
  );
  const lines = (station: TcdStation) =>
    (station.harmonic_constituents ?? []).flatMap(({ name, amplitude }) => {
      const line = Object.hasOwn(catalog, name) ? catalog[name] : undefined;
      return line && amplitude !== 0 ? [{ name: line.name, amplitude }] : [];
    });
  const largest = new Map<string, number>();
  for (const station of exported)
    for (const { name, amplitude } of lines(station))
      largest.set(name, Math.max(largest.get(name) ?? 0, amplitude));
  const ranked = [...largest].sort(
    ([a, x], [b, y]) => y - x || (a < b ? -1 : 1),
  );
  const dropped = new Map(ranked.slice(limit));
  const losses = exported
    .map((station) => {
      const lost = lines(station).filter(({ name }) => dropped.has(name));
      return {
        id: station.id,
        lines: lost.length,
        rss: Math.hypot(...lost.map(({ amplitude }) => amplitude)),
      };
    })
    .filter((loss) => loss.lines > 0)
    .sort((a, b) => b.rss - a.rss);
  return { kept: new Map(ranked.slice(0, limit)), dropped, losses };
}
