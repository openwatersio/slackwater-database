import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parquetReadObjects } from "hyparquet";
import { compressors } from "hyparquet-compressors";

/** Stillwell's public store. */
export const STORE_URL = "https://stillwell.openwaters.io/";

/** The store answers 403 without a project's name, version and URL. The
 *  version is this reader's, raised when what it asks of the store changes. */
export const USER_AGENT =
  "slackwater-database/1 (https://github.com/openwatersio/slackwater-database)";

/** One row of `<source>/fits.parquet`: a station Stillwell tried to fit. A
 *  row with a `reason` has no constants, and its fit columns are null. */
export interface FitRow {
  id: string;
  fitted: Date;
  reason: string | null;
  version: string | null;
  since: Date | null;
  /** Exclusive: the start of the held-out year. */
  until: Date | null;
  hours: number | null;
  years: number | null;
  z0_m: number | null;
  node_corrections: string | null;
  /** `@slackwater/engine@<version>` */
  engine: string;
  held_out: number | null;
  held_out_hours: number | null;
  held_out_rms_m: number | null;
  held_out_ratio: number | null;
  variance_explained: number | null;
  /** JSON: the year files read, epochs, errata and a digest of them. */
  inputs: string;
}

/** One row of `<source>/constituents.parquet`: a candidate of one fit. */
export interface ConstituentRow {
  id: string;
  version: string;
  name: string;
  rank: number;
  /** Multiples of τ, s, h, p, N′ and p′, then the phase constant in quarter cycles. */
  doodson: number[];
  /** Degrees per hour. */
  speed: number;
  kept: boolean;
  inferred: boolean | null;
  reason: string | null;
  amplitude_m: number | null;
  /** Greenwich phase lag, in degrees, UTC. */
  phase_deg: number | null;
}

/** One row of `<source>/datums.parquet`: the datums of one fit with
 *  constants, as heights above the station's zero in its current epoch. A
 *  row with a `reason` has no observed datums. */
export interface DatumRow {
  id: string;
  version: string;
  fitted: Date;
  reason: string | null;
  since: Date | null;
  /** Exclusive. */
  until: Date | null;
  months: number | null;
  observed_hours: number | null;
  inferred_hours: number | null;
  observed: Record<string, number> | null;
  predicted_since: Date | null;
  predicted_until: Date | null;
  predicted: Record<string, number> | null;
  /** `@slackwater/datums@<version>` */
  package: string;
}

/** A station's row in `stations.parquet`, with only the columns the importer
 *  reads. `frame` and `tide_station` are left out, and of `datums` the
 *  importer takes one entry, the chart datum's: the record's tidal datums
 *  come from the fit's own row in `<source>/datums.parquet`. */
export interface StationRow {
  id: string;
  source: string;
  source_id: string;
  name: string | null;
  lat: number | null;
  lon: number | null;
  country_code: string | null;
  license: string | null;
  commercial_use: boolean | null;
  attribution: string | null;
  /** Series Stillwell links to the same gauge, such as `gesla/<id>`. */
  same_as: string[] | null;
  source_url: string | null;
  /** The datum Stillwell chooses for the station's charts. */
  chart_datum: string | null;
  /** The zero the station's levels are on, such as `PNP`, a gauge zero. */
  datum: string | null;
  /** What to add to a level on `datum` to put it on each named datum, in
   *  meters: the negative of that datum's height above the station's zero. */
  datums: Record<string, number> | null;
  /** Where each entry of `datums` came from: `source`, `computed` or
   *  `slackwater-database`. */
  datums_source: Record<string, string> | null;
}

export interface SourceFiles {
  fits: FitRow[];
  constituents: ConstituentRow[];
  datums: DatumRow[];
  stations: StationRow[];
}

const STATION_COLUMNS = [
  "id",
  "source",
  "source_id",
  "name",
  "lat",
  "lon",
  "country_code",
  "license",
  "commercial_use",
  "attribution",
  "same_as",
  "source_url",
  "chart_datum",
  "datum",
  "datums",
  "datums_source",
];

/** A file's bytes: from `dir` when given, a copy of the store laid out as the
 *  store is, else from the store itself. */
async function bytes(path: string, dir?: string): Promise<ArrayBuffer> {
  if (dir) {
    const file = await readFile(join(dir, path));
    return file.buffer.slice(
      file.byteOffset,
      file.byteOffset + file.byteLength,
    );
  }
  const response = await fetch(new URL(path, STORE_URL), {
    headers: { "User-Agent": USER_AGENT },
  });
  if (!response.ok)
    throw new Error(`${STORE_URL}${path}: HTTP ${response.status}`);
  return response.arrayBuffer();
}

async function rows<T>(
  path: string,
  dir?: string,
  columns?: string[],
): Promise<T[]> {
  const file = await bytes(path, dir);
  return (await parquetReadObjects({
    file,
    compressors,
    ...(columns ? { columns } : {}),
  })) as T[];
}

/** Stillwell's fit files for one source, and that source's stations.
 *  `<source>/references.parquet` isn't among them: it holds scores of this database's
 *  own records, which nothing here is built from. */
export async function readSource(
  source: string,
  dir?: string,
): Promise<SourceFiles> {
  if (!/^[a-z0-9_-]+$/.test(source))
    throw new Error(`not a Stillwell source: ${source}`);
  const [fits, constituents, datums, stations] = await Promise.all([
    rows<FitRow>(`${source}/fits.parquet`, dir),
    rows<ConstituentRow>(`${source}/constituents.parquet`, dir),
    rows<DatumRow>(`${source}/datums.parquet`, dir),
    rows<StationRow>("stations.parquet", dir, STATION_COLUMNS),
  ]);
  return {
    fits,
    constituents,
    datums,
    stations: stations.filter((s) => s.source === source),
  };
}
