/**
 * Print, as Markdown, every record read from Stillwell (sources/stillwell)
 * that the quality evaluation rejects, grouped by the reason. A record is
 * imported as Stillwell gives it, so this is the list of what Stillwell would
 * have to change, or a better record replace, before each one is published.
 *
 * Usage: npm run report:stillwell -w packages/stations > stillwell.md
 */
import {
  evaluateQuality,
  loadAllStations,
  type QualityResult,
} from "./evaluate-quality.ts";

/** What each `reason` of a quality result means for a fit. */
const REASONS: Record<string, string> = {
  coordinates: "Position",
  timing: "Clock error",
  datum: "Datums that contradict their definitions",
  chart_datum: "Chart datum",
  range: "Tidal range under the threshold",
  superseded: "The gauge's operator publishes its own constants",
  constituents: "Essential constituents",
  seasonal: "Seasonal contamination",
  duplicate: "Another record of the gauge ranks higher",
};

interface Fit {
  id: string;
  name: string;
  source: object;
}

const isFit = (station: Fit): boolean =>
  (station.source as { stillwell?: unknown }).stillwell !== undefined;

/** A table cell: no pipe ends it and no newline ends its row. */
const cell = (text: string) =>
  text.replaceAll("|", "\\|").replaceAll(/\s+/g, " ");

/** The report for these records and their quality results. */
export function stillwellReport(
  stations: Fit[],
  results: QualityResult[],
): string {
  const quality = new Map(results.map((r) => [r.id, r]));
  const fits = stations.filter(isFit);
  const rejected = fits.filter((s) => !quality.get(s.id)!.accepted);
  const groups = new Map<string, Fit[]>();
  for (const station of rejected) {
    const reason = quality.get(station.id)!.reason ?? "unknown";
    (groups.get(reason) ?? groups.set(reason, []).get(reason)!).push(station);
  }
  // In the order the checks run, with any reason this list doesn't know last.
  const order = [
    ...Object.keys(REASONS),
    ...[...groups.keys()].filter((r) => !Object.hasOwn(REASONS, r)).sort(),
  ].filter((reason) => groups.has(reason));
  return [
    "# Stillwell records the quality evaluation rejects",
    "",
    `${rejected.length} of the ${fits.length} records read from Stillwell are rejected.`,
    "",
    ...order.flatMap((reason) => {
      const members = groups.get(reason)!;
      return [
        `## ${REASONS[reason] ?? reason}`,
        "",
        `\`${reason}\`: ${members.length}`,
        "",
        "| Record | Name | Issues | Published instead |",
        "|---|---|---|---|",
        ...members.map((station) => {
          const result = quality.get(station.id)!;
          return `| ${station.id} | ${cell(station.name)} | ${cell(result.issues.join("; "))} | ${result.redundant ?? ""} |`;
        }),
        "",
      ];
    }),
  ].join("\n");
}

if (import.meta.main)
  console.log(
    stillwellReport(await loadAllStations(), await evaluateQuality()),
  );
