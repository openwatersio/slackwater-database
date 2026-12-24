/** The columns of Stillwell's `stations.parquet` the list is picked from. */
export interface GaugeRow {
  id: string;
  tide_station: string | null;
  live: boolean | null;
  commercial_use: boolean | null;
  status: string | null;
  /** When the series' first value is, or null while it holds none. */
  first: string | null;
  /** When its newest value is. */
  last: string | null;
  interval_s: number | null;
  frame: string | null;
  chart_datum: string | null;
  preferred: string | null;
}

export interface Gauge {
  /** The gauge's id in Stillwell, such as `coops/9447130`. */
  gauge: string;
  /** The chart datum its levels come on; the page asks only when this is the station's own. */
  datum: string;
}

/**
 * The slowest a gauge may report and still be listed. The strip breaks its
 * live line at any hole longer than 15 minutes, so a slower gauge
 * would draw nothing.
 */
export const GAUGE_MAX_INTERVAL_S = 15 * 60;

/** How long a gauge may have sent nothing and still be listed. A quiet one would be asked on every visit for nothing. */
export const GAUGE_QUIET_DAYS = 30;

/** How much of the list a refresh may lose and still be taken for Stillwell's whole list, not part of it. */
const MOST_LOST = 0.2;

/** A source with fewer gauges than this can lose most of them in an ordinary change. */
const FEWEST_FOR_A_SOURCE = 5;

/** A station id as Stillwell and the database write one: a source, a slash, a name, and nothing a URL would read otherwise. */
const ID = /^[a-z0-9][a-z0-9_-]*\/[A-Za-z0-9][A-Za-z0-9_.@-]*$/;

/**
 * One gauge for each tide station that has one the page can draw from: live,
 * active, holding values within `GAUGE_QUIET_DAYS` of `now`, free to use
 * commercially, fast enough, and with levels in the gauge's own frame. Stillwell's API notes say a `source` frame
 * can sit a few centimetres off the database's datum and an unknown one can't
 * be compared with predictions, and either would draw as a constant gap that
 * is not in the water.
 */
export function pickGauges(
  rows: GaugeRow[],
  now: number,
): Record<string, Gauge> {
  const quiet = now - GAUGE_QUIET_DAYS * 86_400_000;
  const usable = rows.filter(
    (r) =>
      r.live === true &&
      r.commercial_use === true &&
      r.status === "active" &&
      r.first !== null &&
      r.last !== null &&
      Date.parse(r.last) >= quiet &&
      ID.test(r.id) &&
      r.tide_station !== null &&
      ID.test(r.tide_station) &&
      r.chart_datum &&
      r.frame === "gauge" &&
      r.interval_s !== null &&
      r.interval_s > 0 &&
      r.interval_s <= GAUGE_MAX_INTERVAL_S,
  );
  // The series its gauge prefers, then the one that reports most often, then by id.
  usable.sort(
    (a, b) =>
      Number(b.preferred === b.id) - Number(a.preferred === a.id) ||
      a.interval_s! - b.interval_s! ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const picked = new Map<string, Gauge>();
  for (const r of usable)
    if (!picked.has(r.tide_station!))
      picked.set(r.tide_station!, { gauge: r.id, datum: r.chart_datum! });
  return Object.fromEntries(
    [...picked].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/**
 * Whether a freshly picked list should replace the one in hand: `take`, or
 * why not. A file that parsed but was not Stillwell's whole list still yields
 * a list, only a much shorter one, and taking it would quietly switch off
 * every gauge it left out.
 */
export function refreshed(
  had: Record<string, Gauge>,
  picked: Record<string, Gauge>,
): "take" | string {
  const before = Object.keys(had);
  if (!before.length) return "take";
  const gone = before.filter((id) => !(id in picked));
  if (gone.length / before.length > MOST_LOST) {
    return `the new list has lost ${gone.length} of the ${before.length} gauges listed before, too many for an ordinary change`;
  }
  // A whole source can drop out of the file and still be a small share of the list.
  const source = (id: string) => had[id]!.gauge.split("/")[0];
  for (const name of new Set(gone.map(source))) {
    const all = before.filter((id) => source(id) === name).length;
    const lost = gone.filter((id) => source(id) === name).length;
    if (all >= FEWEST_FOR_A_SOURCE && lost / all > 0.5)
      return `${name} has lost ${lost} of the ${all} gauges it had listed`;
  }
  return "take";
}
