# Fits from Stillwell

[Stillwell](https://github.com/openwatersio/stillwell) holds originator water-level records and fits harmonic constants from them. It publishes every fit with its measurements and sets no threshold. This importer reads those fit files and no observations, and writes one record per fit to `data/<source>/<source id>.json`. The fitting method is Stillwell's [Harmonic fits](https://github.com/openwatersio/stillwell/blob/main/docs/fits.md), and the plan for this side is [docs/plans/stillwell-constituents.md](../../docs/plans/stillwell-constituents.md).

```sh
npm run import -w sources/stillwell -- smhi
npm run import -w sources/stillwell -- pegelonline
npm run import -w sources/stillwell -- smhi --dir /path/to/store/copy
```

A run takes one source from `SOURCES` in [import.ts](import.ts). `--dir` reads a copy of the store laid out as the store is, in place of [stillwell.openwaters.io](https://stillwell.openwaters.io). It prints one line of JSON per fit row, with what became of it, and a count.

## What it reads

Three files per source, and the source's rows of `stations.parquet` ([store.ts](store.ts)):

- `<source>/fits.parquet`: the window, the nodal corrections, the engine that fitted it and the held-out scores. A row with a `reason` has no constants.
- `<source>/constituents.parquet`: every candidate of every fit, of which the importer stores the kept ones.
- `<source>/datums.parquet`: observed and predicted datums, as heights above the station's zero.
- `stations.parquet`: name, position, country, chart datum, license, commercial use, credit, the series Stillwell links to the same gauge, and the offset from the station's zero to its chart datum.

Data flows one way, from Stillwell to this database. The importer doesn't read `<source>/references.parquet`, which holds scores of this database's own records, or the `frame` and `tide_station` columns of `stations.parquet`, which hold this database's own values. Which datum is a station's chart datum is Stillwell's choice, so the record takes `chart_datum` as Stillwell gives it. Of the station's `datums` column the importer takes one entry, the chart datum's, and only where the fit's own datums don't hold that datum and `datums_source` says the offset is the source's or carried from another series of the gauge. An offset Stillwell took from this database stops the import.

The store refuses a request without a project's User-Agent, so `store.ts` sends one.

## What becomes a record

Each fit row ends as one of:

- `unfitted`: Stillwell gives a reason and no constants.
- `held`: the record can't say what the station asks of it. Stillwell gives the station no chart datum, which this database doesn't choose for it; or its chart datum is an agency's surface more than 0.5 m from the fit's own LAT; or the station's credit in Stillwell isn't one `SOURCES` lists for its source, since a record carries one credit line per source and that line names every credit listed.
- `saved`: a record in `data/<source>/`.

Every other fit with constants is saved, whatever other records this database holds of the gauge. A saved record goes through the [quality evaluation](../../docs/quality-evaluation.md) like any other, and the evaluation decides which record of a gauge ships. A fit takes the top source score, since TICON's record of the gauge analyzes GESLA's copy of the same series, and the score's other factors, the length and age of the record, decide between the two. TICON's relay of an originator names the originator's station in its own id, which [sources/ticon/provenance.ts](../ticon/provenance.ts) declares. The evaluation ranks the fit against that relay as one gauge, and `npm run merge -w packages/stations` joins the fit to the relay's station, whose URL redirects when its name changes. Of SMHI's 64 fits with constants, 54 are saved and 43 are accepted, each leading a station that also holds TICON's records. 5 fail the tidal range gate, 5 lack one of M2, S2, K1 and O1, 1 loses to TICON (Varberg's, fitted from 1886 to 1890), and 10 are held for a chart datum.

PEGELONLINE serves every gauge of Germany's federal waterways, most of them on rivers above the tide. Of its 589 fits with constants, 446 are held because Stillwell gives the station no chart datum, which is every gauge away from the coast and the tidal rivers, and 10 because their chart surface is far from the fit's LAT (see [The record](#the-record)). The other 133 are saved: 126 are accepted and lead their stations, 5 fail the tidal range gate (gauges on the lagoons of the Baltic coast), and 2, the outer gauges of the Krückau and Pinnau barriers, lose to a TICON record: Krückau's to TICON's record of the same gauge, and Pinnau's to TICON's record of the inner gauge 40 m away, as TICON's own outer record does.

A fit without a chart datum is held before its other rows are read, so the checks below cover the fits that have one. The import stops, without writing anything, on a file it shouldn't see: fits under more than one family of nodal corrections or a family the source's `metadata.yaml` doesn't declare, a fit from a newer `@slackwater/engine` than the database builds with, a kept constituent with no matching definition or no finite constants, a license with no mapping, a station without a name, position, country or source URL, a chart datum that neither the fit's datums nor Stillwell's offsets hold, an offset to it that Stillwell took from this database, datums that aren't numbers or are predicted over another epoch than `DATUM_EPOCH`, an empty inventory, or two rows for one fit. It also stops if a file already in `data/<source>/` would no longer be written, since dropping a record retires a published station.

## The record

- **Constituents.** Each kept constituent resolves to the line of the engine's catalog with its name, and must have that line's speed and Doodson numbers ([constituents.ts](constituents.ts)). Several lines share a frequency and differ only in their nodal correction, and Stillwell names them by rule, so the name alone doesn't identify the line. A compound the catalog defines by its members has no Doodson numbers there and is checked by speed. Amplitudes are stored to 1 mm and phases to 0.01°, and a kept constituent that rounds to 0 mm isn't stored.
- **Nodal corrections.** The record's source declares the family in its `metadata.yaml`, and the fit rows must name the same one. Stillwell fits with Schureman's.
- **Datums.** Where Stillwell reduced observed datums, the means (MHHW, MHW, MSL, MTL, MLW, MLLW) are the observed ones, and the astronomical extremes are Stillwell's predictions over `DATUM_EPOCH`, moved from the fit's mean level onto the observed mean sea level, as TICON's are. The record then stores `harmonic_mean_range`, the MHW less MLW its stored constants predict, for the tidal range gate. Where it couldn't, the whole family is Stillwell's prediction. All are heights above the station's zero.
- **Chart datum.** The chart datum Stillwell names is the fit's own datum of that name where the fit has one, such as LAT or MSL. Where it is an agency's fixed surface, such as SKN (Seekartennull) at most German gauges, no reduction of the series gives it, so its height is the offset Stillwell carries for the station, and the record's disclaimer says so. SKN at a PEGELONLINE gauge is BSH's value, which Stillwell carries through NHN, and the source's credit line names BSH. A chart is drawn on a low-water surface, so a fit whose surface is more than 0.5 m from its own LAT is held (`CHART_SURFACE_MAX_FROM_LAT` in [record.ts](record.ts)). PEGELONLINE's 98 surfaces fall into two groups: 88 within 0.39 m, and 10 from 0.52 m to 4.9 m away. Nine of those are upriver gauges where BSH gives NHN as SKN, up to 2 m above low water, and one is Geesthacht, where Stillwell links the gauge above the weir to BSH's gauge below it. The bound is this database's own, set between the two groups.
- **Name.** A source that writes its names in capitals throughout, as PEGELONLINE does, has each word capitalized and its gauge abbreviations kept ("Pinnau-Sperrwerk AP", "List auf Sylt"). The source's spelling stays, so "GROSSE" becomes "Grosse". Any other name is stored as the source writes it.
- **License.** The station's `license` maps onto this database's license vocabulary through `LICENSES` in [record.ts](record.ts), and the record takes the more restrictive of it and Stillwell's own CC BY 4.0.
- **Provenance.** `source.stillwell` holds the series, the fit's `version`, when it was fitted and by which engine, the nodal corrections, the hours and years of the window and the held-out scores. `epoch` is the fit's window. The record's ID is the Stillwell series ID.

## Adding a source

The source must be the originator of its series: a fit takes the top source score because TICON's record analyzes a copy of that series, which isn't true of a fit of GESLA's or CMEMS's copy, and such a source needs a rule of its own in `scoreSource` first. A source needs a `sources/<source>/metadata.yaml` with its `name`, credit, `node_corrections` and `authoritative: false`, a rule in [sources/ticon/provenance.ts](../ticon/provenance.ts) for how TICON's relays of it name its stations, an entry in `PUBLISHED_PRECISION`, a mapping in `LICENSES` for every license its stations carry, and an entry in `SOURCES` with the credits its stations carry in Stillwell, each of which the credit line in `metadata.yaml` names. `kartverket`, `jma` and `dmi` have data directories keyed by the agency's own codes, so fits for them can't be written under those names.

## Tests

[test/fixtures](test/fixtures) holds three SMHI stations cut from Stillwell's files (CC BY 4.0, Open Waters, from SMHI's observations): Stockholm with a 19-year fit, Varberg with a 4-year one, and Draghällan with none.

## Limits

- A fit is ranked against a TICON record of its gauge only where `provenance.ts` declares the link and the two lie within 10 km, or where the two lie within 500 m. Elsewhere both can be accepted until a person merges them.
- The remaining pages of a gauge aren't merged by the import. Where a fit leads a station, a CMEMS or BfG copy of the same gauge can still have a page of its own without an accepted record, as at Borkum, until a person merges it with `npm run merge`.
- `datums_source` says an offset is the source's own or carried from another series of the gauge, and the importer takes either. Stillwell can carry an offset it first took from this database and mark it carried, which the file doesn't show. The bound on a surface's distance from the fit's LAT is the check on what arrives.
- A fit from a short record can lack the annual terms TICON's record has. Stockholm Frihamnen's 2-year fit leads its station without Sa or Ssa, and so without the seasonal label TICON's record carries.
- The importer can't check a fit's `version` against its constants, since the digest is Stillwell's. A constituents file missing a row would give a record with a constituent short.
- No test in the repository's checks compares a record's predictions with an independent reference. For German gauges [sources/bsh](../bsh/README.md) compares them with BSH's tide tables, on request and over the network. Stillwell scores each fit on its held-out year and calibrates its method against NOAA's and Kartverket's constants; this importer checks that what it stores is what Stillwell published.
- `harmonic_mean_range` is calculated when a fit is imported, and nothing recalculates it between imports.
