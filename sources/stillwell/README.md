# Fits from Stillwell

[Stillwell](https://github.com/openwatersio/stillwell) holds originator water-level records and fits harmonic constants from them. It publishes every fit with its measurements and sets no threshold. This importer reads those fit files and no observations, decides which fits become records, and writes one record per gauge to `data/<source>/<source id>.json`. The fitting method is Stillwell's [Harmonic fits](https://github.com/openwatersio/stillwell/blob/main/docs/fits.md), and the plan for this side is [docs/plans/stillwell-constituents.md](../../docs/plans/stillwell-constituents.md).

```sh
npm run import -w sources/stillwell -- smhi
npm run import -w sources/stillwell -- smhi --dir /path/to/store/copy
```

A run takes one source from `SOURCES` in [import.ts](import.ts). `--dir` reads a copy of the store laid out as the store is, in place of [stillwell.openwaters.io](https://stillwell.openwaters.io). It prints one line of JSON per fit row, with what became of it, and a count.

## What it reads

Three files per source, and the source's rows of `stations.parquet` ([store.ts](store.ts)):

- `fits/<source>.parquet`: the window, the nodal corrections, the engine that fitted it and the held-out scores. A row with a `reason` has no constants.
- `constituents/<source>.parquet`: every candidate of every fit, of which the importer stores the kept ones.
- `fits/datums/<source>.parquet`: observed and predicted datums, as heights above the station's zero.
- `stations.parquet`: name, position, country, chart datum, license, commercial use, credit and the series Stillwell links to the same gauge.

Data flows one way, from Stillwell to this database. The importer doesn't read `fits/references/`, which holds scores of this database's own records, or the `datums`, `datums_source`, `frame` and `tide_station` columns of `stations.parquet`, which hold this database's own values. Which datum is a station's chart datum is Stillwell's choice, so the record takes `chart_datum` as Stillwell gives it.

The store refuses a request without a project's User-Agent, so `store.ts` sends one.

## What becomes a record

Each fit row ends as one of:

- `unfitted`: Stillwell gives a reason and no constants.
- `held`: the gauge already has a record here, either a TICON record of a GESLA series Stillwell links the station to, or any record within 500 m, the farthest at which the quality evaluation can call two records duplicates. Which of the two ships is for the held-out verdict to decide, and until the importer has it the fit isn't written. Every SMHI fit is held: each of its 64 gauges with constants has a TICON record. A fit is also held when its station's credit in Stillwell isn't the one `SOURCES` gives its source, since a record carries one credit line per source. And a fit is held when Stillwell gives its station no chart datum, which this database doesn't choose for it.
- `saved`: a record in `data/<source>/`.

A saved record goes through the [quality evaluation](../../docs/quality-evaluation.md) like any other. A gauge with no tide to speak of is written and then rejected by the tidal range gate, which judges the range its constants predict.

The import reads every fit's rows into a record before it holds any, and stops, without writing anything, on a file it shouldn't see: fits under more than one family of nodal corrections or a family the source's `metadata.yaml` doesn't declare, a fit from a newer `@slackwater/engine` than the database builds with, a kept constituent with no matching definition or no finite constants, a license with no mapping, a station without a name, position, country or source URL, a chart datum the record's datums don't hold, datums that aren't numbers or are predicted over another epoch than `DATUM_EPOCH`, an empty inventory, or two rows for one fit. It also stops if a file already in `data/<source>/` would no longer be written, since dropping a record retires a published station.

## The record

- **Constituents.** Each kept constituent resolves to the line of the engine's catalog with its name, and must have that line's speed and Doodson numbers ([constituents.ts](constituents.ts)). Several lines share a frequency and differ only in their nodal correction, and Stillwell names them by rule, so the name alone doesn't identify the line. A compound the catalog defines by its members has no Doodson numbers there and is checked by speed. Amplitudes are stored to 1 mm and phases to 0.01°, and a kept constituent that rounds to 0 mm isn't stored.
- **Nodal corrections.** The record's source declares the family in its `metadata.yaml`, and the fit rows must name the same one. Stillwell fits with Schureman's.
- **Datums.** Where Stillwell reduced observed datums, the means (MHHW, MHW, MSL, MTL, MLW, MLLW) are the observed ones, and the astronomical extremes are Stillwell's predictions over `DATUM_EPOCH`, moved from the fit's mean level onto the observed mean sea level, as TICON's are. The record then stores `harmonic_mean_range`, the MHW less MLW its stored constants predict, for the tidal range gate. Where it couldn't, the whole family is Stillwell's prediction. All are heights above the station's zero.
- **License.** The station's `license` maps onto this database's license vocabulary through `LICENSES` in [record.ts](record.ts), and the record takes the more restrictive of it and Stillwell's own CC BY 4.0.
- **Provenance.** `source.stillwell` holds the series, the fit's `version`, when it was fitted and by which engine, the nodal corrections, the hours and years of the window and the held-out scores. `epoch` is the fit's window. The record's ID is the Stillwell series ID.

## Adding a source

A source needs a `sources/<source>/metadata.yaml` with its `name`, credit and `node_corrections`, an entry in `PUBLISHED_PRECISION`, a mapping in `LICENSES` for every license its stations carry, and an entry in `SOURCES` with the credit its stations carry in Stillwell. `kartverket`, `jma` and `dmi` have data directories keyed by the agency's own codes, so fits for them can't be written under those names.

## Tests

[test/fixtures](test/fixtures) holds three SMHI stations cut from Stillwell's files (CC BY 4.0, Open Waters, from SMHI's observations): Stockholm with a 19-year fit, Varberg with a 4-year one, and Draghällan with none.

## Limits

- The hold doesn't find a record of the gauge that Stillwell doesn't link the station to and that this database places more than 500 m away.
- The importer can't check a fit's `version` against its constants, since the digest is Stillwell's. A constituents file missing a row would give a record with a constituent short.
- No test compares a record's predictions with an independent reference. Stillwell scores each fit on its held-out year and calibrates its method against NOAA's and Kartverket's constants; this importer checks that what it stores is what Stillwell published.
- `harmonic_mean_range` is calculated when a fit is imported, and nothing recalculates it between imports.
