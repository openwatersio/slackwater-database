import { expect, test } from "vitest";
import type { QualityResult } from "../evaluate-quality.ts";
import { stillwellReport } from "../stillwell-report.ts";

const factors = {
  epoch: 0,
  recency: 0,
  source: 0,
  quality: 0,
  amplitude: 0,
  coverage: 0,
};
const result = (id: string, fields: Partial<QualityResult>): QualityResult => ({
  id,
  accepted: false,
  score: 0,
  factors,
  issues: [],
  ...fields,
});
const fit = (id: string, name: string) => ({
  id,
  name,
  source: { stillwell: {} },
});

test("lists the rejected fits under their reasons, in the order the checks run", () => {
  const report = stillwellReport(
    [
      fit("smhi/1", "Kept"),
      fit("smhi/2", "Lake | gauge"),
      fit("smhi/3", "Lost"),
      fit("smhi/4", "No datum"),
      { id: "ticon/a", name: "Relay", source: {} },
    ],
    [
      result("smhi/1", { accepted: true }),
      result("smhi/2", {
        reason: "range",
        issues: ["Modeled tidal range 1.00cm < 2cm threshold", "a note"],
      }),
      result("smhi/3", { reason: "duplicate", redundant: "ticon/a" }),
      result("smhi/4", {
        reason: "chart_datum",
        issues: ["Stillwell names no chart datum for its station"],
      }),
      result("ticon/a", { reason: "datum" }),
    ],
  );
  expect(report).toContain(
    "3 of the 4 records read from Stillwell are rejected.",
  );
  expect(report.match(/^## .*$/gm)).toEqual([
    "## Chart datum",
    "## Tidal range under the threshold",
    "## Another record of the gauge ranks higher",
  ]);
  expect(report).toContain(
    "| smhi/2 | Lake \\| gauge | Modeled tidal range 1.00cm < 2cm threshold; a note |  |",
  );
  expect(report).toContain("| smhi/3 | Lost |  | ticon/a |");
  expect(report).not.toContain("ticon/a | Relay");
  expect(report).not.toContain("Kept");
});

test("keeps a reason it has no heading for", () => {
  expect(
    stillwellReport(
      [fit("smhi/1", "Odd")],
      [result("smhi/1", { reason: "novel" })],
    ),
  ).toContain("## novel");
});
