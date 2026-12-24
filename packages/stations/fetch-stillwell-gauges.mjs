import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decompress } from "fzstd";
import { parquetReadObjects } from "hyparquet";
import { pickGauges, refreshed } from "./stillwell-gauges.ts";

const SOURCE = "https://stillwell.openwaters.io/stations.parquet";
const CREDIT = "Stillwell, Open Waters (https://openwaters.io), CC BY 4.0";
const OUT = fileURLToPath(
  new URL("../../metadata/stillwell-gauges.json", import.meta.url),
);
const COLUMNS = [
  "id",
  "tide_station",
  "live",
  "commercial_use",
  "status",
  "first",
  "last",
  "interval_s",
  "frame",
  "chart_datum",
  "preferred",
];
// For a loss that is real, such as a source withdrawn, which the comparison with the committed list would refuse.
const accept = process.argv.includes("--accept");

const text = (v) =>
  v == null ? null : v instanceof Date ? v.toISOString() : String(v);

// Stillwell's store asks every client to say who it is.
const res = await fetch(SOURCE, {
  headers: {
    "User-Agent":
      "slackwater-database/1.0 (+https://github.com/openwatersio/slackwater-database)",
  },
  signal: AbortSignal.timeout(60_000),
});
if (!res.ok)
  throw new Error(`Stillwell returned ${res.status} for its station list`);
const file = await res.arrayBuffer();
// The store writes zstd, which hyparquet reads through a decompressor it is given.
const rows = await parquetReadObjects({
  file,
  columns: COLUMNS,
  compressors: { ZSTD: (input) => decompress(input) },
});
const gauges = pickGauges(
  rows.map((r) => ({
    ...r,
    first: text(r.first),
    last: text(r.last),
    interval_s: r.interval_s == null ? null : Number(r.interval_s),
  })),
  Date.now(),
);
const count = Object.keys(gauges).length;
if (!count) throw new Error(`no gauges picked from ${rows.length} stations`);
const verdict = accept
  ? "take"
  : refreshed(JSON.parse(readFileSync(OUT, "utf8")).gauges, gauges);
if (verdict !== "take")
  throw new Error(`${verdict}; run with --accept if the loss is real`);
// Written beside the list and moved over it, so a write cut short never leaves half a list for the build.
writeFileSync(
  `${OUT}.new`,
  `${JSON.stringify({ source: SOURCE, credit: CREDIT, gauges }, null, 2)}\n`,
);
renameSync(`${OUT}.new`, OUT);
console.log(
  `${count} tide stations have a gauge to ask, from ${rows.length} stations`,
);
