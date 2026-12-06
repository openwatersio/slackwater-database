import {
  LICENSE_NAMES,
  type NodeCorrections,
  type StationData,
} from "@slackwater/database";
import { meanTidalRange, type PartialStationData } from "@slackwater/stations";
import { computeDatums, DATUM_EPOCH } from "@slackwater/datums";
import type { DatumRow, FitRow, StationRow } from "./store.ts";

interface LicenseTerms {
  type: string;
  url: string;
  commercial_use: boolean;
  /** How much the license asks of a redistributor; the higher binds. */
  rank: number;
}

/** Stillwell's license ids (`license` in stations.parquet) as this database
 *  records them. An id not here stops the import, so a new license is a
 *  decision. */
export const LICENSES: Record<string, LicenseTerms> = {
  "CC-BY-4.0": {
    type: "cc-by-4.0",
    url: "https://creativecommons.org/licenses/by/4.0/",
    commercial_use: true,
    rank: 1,
  },
  // Data licence Germany, Zero: no conditions, so Stillwell's own terms bind.
  "DL-DE-ZERO-2.0": {
    type: "dl-de-zero-2.0",
    url: "https://www.govdata.de/dl-de/zero-2-0",
    commercial_use: true,
    rank: 0,
  },
};

/** Stillwell's own data is CC BY 4.0, Open Waters, over each station's terms
 *  (https://stillwell.openwaters.io/docs/guides/terms/). */
export const STILLWELL_LICENSE = "CC-BY-4.0";

/**
 * The license a fit carries: the more restrictive of Stillwell's own and its
 * station's. Throws for a license with no mapping, for a station whose
 * commercial-use flag contradicts its license, and for a license the
 * attribution notice doesn't name, which the notice would drop silently. The
 * TCD's restrictions include every license the notice names.
 */
export function fitLicense(
  station: Pick<StationRow, "id" | "license" | "commercial_use">,
): StationData["license"] {
  const own = station.license ? LICENSES[station.license] : undefined;
  if (!own)
    throw new Error(
      `${station.id}: no mapping for Stillwell license ${station.license}`,
    );
  if (station.commercial_use !== own.commercial_use)
    throw new Error(
      `${station.id}: commercial_use is ${station.commercial_use} under ${station.license}`,
    );
  const terms = [LICENSES[STILLWELL_LICENSE]!, own].sort(
    (a, b) => b.rank - a.rank,
  )[0]!;
  if (!LICENSE_NAMES[terms.type])
    throw new Error(
      `${station.id}: ${terms.type} has no attribution notice in LICENSE_NAMES`,
    );
  return {
    type: terms.type,
    commercial_use: terms.commercial_use,
    url: terms.url,
  };
}

/** What a record keeps of its fit, in the data file only: re-reading
 *  `version` of `series` from Stillwell gives the same constants. */
export interface StillwellProvenance {
  /** The Stillwell series, `<source>/<source id>`. */
  series: string;
  /** The series Stillwell links to the same gauge. */
  same_as: string[];
  /** The chart datum Stillwell names for the station, null where it names
   *  none. */
  chart_datum: string | null;
  /** Stillwell's digest of the fit's window and kept constants. */
  version: string;
  /** When Stillwell ran the fit. */
  fitted: string;
  /** `@slackwater/engine@<version>`, the engine that fitted it. */
  engine: string;
  node_corrections: string;
  /** Hours of observations in the window, and the years they span. */
  hours: number;
  years: number;
  /** Stillwell's digest of the year files, epochs and errata the fit read. */
  inputs: string;
  /** The year the fit didn't see, and how its predictions scored on it. */
  held_out: {
    year: number;
    hours: number;
    /** Residual RMS in the tidal band, in meters. */
    rms_m: number;
    variance_explained: number;
    /** `rms_m` over the same RMS on the fitted years. */
    ratio: number | null;
  };
}

/** Datums only a prediction gives; the means come from observations where
 *  the fit's series supports a reduction. */
const PREDICTED_ONLY = [
  "HAT",
  "LAT",
  "HHWLT",
  "LLWLT",
  "MHWS",
  "MLWS",
  "NLLW",
  "ALLW",
  "TLT",
];
const OBSERVED_MEANS = ["MHHW", "MHW", "MSL", "MTL", "MLW", "MLLW"];

const day = (date: Date) => date.toISOString().slice(0, 10);
/** The last day of a period whose end is exclusive. */
const lastDay = (until: Date) => day(new Date(+until - 1));

type DatumFields = Pick<
  PartialStationData,
  "datums" | "datums_source" | "datum_frame" | "datum_epoch" | "datum_coverage"
>;

/**
 * A record's datums from its fit's row in `<source>/datums.parquet`, as heights above
 * the station's zero. With observed datums the means are the observed ones,
 * and the astronomical extremes are the predicted ones moved onto the
 * observed mean sea level: the prediction stands on the fit's mean level,
 * and a reader predicts about the record's MSL, so an extreme left on the
 * fit's level would sit off the predicted curve by the difference between
 * the two. Without observed datums the whole family is predicted.
 *
 * Stillwell predicts no datums for a fit whose constants make no high or low
 * water, such as a river gauge's seasonal terms. Its record keeps the
 * observed means alone, or no datums.
 */
export function fitDatums(row: DatumRow): DatumFields {
  const { predicted, observed } = row;
  if (predicted) {
    if (!row.predicted_since || !row.predicted_until)
      throw new Error(`${row.id}: predicted datums without their period`);
    if (
      +row.predicted_since !== +DATUM_EPOCH.start ||
      +row.predicted_until !== +DATUM_EPOCH.end
    )
      throw new Error(
        `${row.id}: datums predicted over ${day(row.predicted_since)} to ${day(row.predicted_until)}, not this database's datum epoch`,
      );
    const required = [...OBSERVED_MEANS, "HAT", "LAT"];
    const unusable = [
      ...required.filter((k) => !(k in predicted)),
      ...Object.keys(predicted).filter((k) => !Number.isFinite(predicted[k])),
    ];
    if (unusable.length)
      throw new Error(
        `${row.id}: predicted datums without a finite ${[...new Set(unusable)].join(", ")}`,
      );
  }
  if (row.reason !== null) {
    if (observed)
      throw new Error(`${row.id}: observed datums beside a reason for none`);
    return predicted
      ? {
          datums: { ...predicted },
          datums_source: "harmonic",
          datum_frame: "gauge",
        }
      : {};
  }
  // Stillwell's row can lack a mean, such as MHHW, and the record keeps the
  // means it has. Mean sea level places the predicted extremes, so a row
  // always has it.
  const means = OBSERVED_MEANS.filter((k) => observed?.[k] != null);
  const missing = [
    ...means.filter((k) => !Number.isFinite(observed?.[k])),
    ...(means.includes("MSL") ? [] : ["MSL"]),
  ];
  if (
    !observed ||
    missing.length ||
    !row.since ||
    !row.until ||
    row.months === null ||
    row.observed_hours === null ||
    row.inferred_hours === null ||
    ![row.months, row.observed_hours, row.inferred_hours].every(
      Number.isFinite,
    ) ||
    !(row.since < row.until)
  )
    throw new Error(
      `${row.id}: observed datums without ${missing.join(", ") || "their window"}`,
    );
  const shift = predicted ? observed["MSL"]! - predicted["MSL"]! : 0;
  return {
    datums: {
      ...Object.fromEntries(
        PREDICTED_ONLY.filter((k) => predicted?.[k] !== undefined).map((k) => [
          k,
          Number((predicted![k]! + shift).toFixed(3)),
        ]),
      ),
      ...Object.fromEntries(means.map((k) => [k, observed[k]!])),
    },
    datums_source: "observed",
    datum_frame: "gauge",
    datum_epoch: { start: day(row.since), end: lastDay(row.until) },
    datum_coverage: {
      months: row.months,
      observed_hours: row.observed_hours,
      inferred_hours: row.inferred_hours,
    },
  };
}

/**
 * The height of a station's chart datum above its zero, in meters, where the
 * fit's own datums don't hold that datum: an agency's fixed surface, such as
 * Germany's SKN, which no reduction of the series gives. Stillwell carries it
 * in the station's `datums`, as the offset from the station's zero.
 * Undefined when Stillwell gives none. An offset Stillwell took from this
 * database is refused: the record would be built from the database's own
 * value.
 */
export function chartDatumHeight(
  station: Pick<
    StationRow,
    "id" | "chart_datum" | "datum" | "datums" | "datums_source"
  >,
): number | undefined {
  const name = station.chart_datum;
  if (name === null) return undefined;
  if (station.datum === name) return 0;
  const offset = station.datums?.[name];
  if (offset === undefined || offset === null) return undefined;
  if (typeof offset !== "number" || !Number.isFinite(offset))
    throw new Error(`${station.id}: its offset to ${name} isn't a number`);
  const origin = station.datums_source?.[name];
  if (origin !== "source" && origin !== "computed")
    throw new Error(
      `${station.id}: its offset to ${name} comes from ${origin ?? "nowhere Stillwell names"}`,
    );
  // `+ 0` keeps a datum at the station's zero from being stored as -0.
  return Number((-offset).toFixed(3)) + 0;
}

export interface RecordInputs {
  /** The data directory and id prefix, Stillwell's source. */
  source: string;
  /** `name` in the source's metadata.yaml. */
  sourceName: string;
  station: StationRow;
  fit: FitRow;
  datums: DatumRow;
  constituents: StationData["harmonic_constituents"];
}

/** The data record for one fit with constants, before `normalize`. */
export function buildRecord(input: RecordInputs): PartialStationData {
  const { station, fit } = input;
  if (
    station.lat === null ||
    station.lon === null ||
    !station.country_code ||
    !station.name
  )
    throw new Error(`${station.id}: no name, position or country in Stillwell`);
  if (!station.source_url)
    throw new Error(`${station.id}: no source URL in Stillwell`);
  if (
    fit.version === null ||
    fit.since === null ||
    fit.until === null ||
    fit.hours === null ||
    fit.years === null ||
    fit.node_corrections === null ||
    fit.held_out === null ||
    fit.held_out_hours === null ||
    fit.held_out_rms_m === null ||
    fit.variance_explained === null
  )
    throw new Error(`${fit.id}: a fit with constants lacks its measurements`);
  if (
    !(fit.since < fit.until) ||
    ![fit.hours, fit.years, fit.held_out_hours].every(Number.isFinite)
  )
    throw new Error(`${fit.id}: its window or its hours aren't in order`);
  const scores = [fit.held_out_rms_m, fit.variance_explained];
  if (fit.held_out_ratio !== null) scores.push(fit.held_out_ratio);
  if (scores.some((n) => !Number.isFinite(n)))
    throw new Error(`${fit.id}: a held-out score isn't a number`);
  const inputs = (JSON.parse(fit.inputs) as { digest?: unknown }).digest;
  if (typeof inputs !== "string" || !inputs)
    throw new Error(`${fit.id}: its inputs have no digest`);
  const datums = fitDatums(input.datums);
  // A chart datum the fit's own set holds is the fit's. Any other is the
  // agency's surface, at the height Stillwell carries for the station.
  const chart = station.chart_datum;
  const surface =
    chart !== null && !Object.hasOwn(datums.datums ?? {}, chart)
      ? chartDatumHeight(station)
      : undefined;
  if (surface !== undefined)
    datums.datums = { ...datums.datums, [chart!]: surface };
  // The tidal range gate judges the tide the stored constants make, so the
  // range comes from them as stored, not from Stillwell's unrounded ones.
  // Constants Stillwell predicts no datums from have none, nor does a fit
  // that kept no constituent of 1 mm, and the gate rejects their record.
  const modeled =
    datums.datums_source === "observed" &&
    input.datums.predicted &&
    input.constituents.length
      ? meanTidalRange(
          computeDatums(
            input.constituents,
            {},
            { nodeCorrections: fit.node_corrections as NodeCorrections },
          ).datums,
        )
      : undefined;
  const provenance: StillwellProvenance = {
    series: station.id,
    same_as: [...(station.same_as ?? [])].sort(),
    chart_datum: station.chart_datum,
    version: fit.version,
    fitted: fit.fitted.toISOString(),
    engine: fit.engine,
    node_corrections: fit.node_corrections,
    hours: fit.hours,
    years: fit.years,
    inputs,
    held_out: {
      year: fit.held_out,
      hours: fit.held_out_hours,
      rms_m: fit.held_out_rms_m,
      variance_explained: fit.variance_explained,
      ratio: fit.held_out_ratio,
    },
  };
  const start = day(fit.since);
  const end = lastDay(fit.until);
  return {
    name: station.name,
    country: station.country_code,
    country_code: station.country_code,
    latitude: station.lat,
    longitude: station.lon,
    type: "reference",
    source: {
      name: input.sourceName,
      id: station.source_id,
      published_harmonics: false,
      url: station.source_url,
      stillwell: provenance,
    } as StationData["source"],
    license: fitLicense(station),
    harmonic_constituents: input.constituents,
    ...datums,
    // Which datum is the chart datum is Stillwell's choice. A station
    // without one gets `normalize`'s for its country, since every record
    // has one, and the quality evaluation rejects it on the provenance.
    ...(station.chart_datum === null
      ? {}
      : { chart_datum: station.chart_datum }),
    ...(modeled === undefined ? {} : { harmonic_mean_range: modeled }),
    epoch: { start, end },
  };
}
