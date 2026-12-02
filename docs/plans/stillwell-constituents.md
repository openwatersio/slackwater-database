# Packaging Stillwell's fitted constituents

slackwater-database ships TICON-4's harmonic constants for most of its stations, with datums reduced from GESLA-4. Both carry errors we keep finding: local time labeled as UTC, records filed under the wrong gauge, swapped constituent definitions, and Sa and Ssa fitted to river flow. Both also lag their originators by a year or more. [Stillwell](https://github.com/openwatersio/stillwell) holds originator records for most of TICON's contributors, in UTC, flagged, with datum epochs and per-station licenses, and fits harmonic constants from them. This plan covers slackwater-database's side: reading those fits, deciding which ship, and packaging them in the database.

## The split

Stillwell's [decision 7](https://github.com/openwatersio/stillwell/blob/main/docs/plans/plan.md#decisions) divides the work:

- **Stillwell fits and measures.** It decides which values a fit reads, runs the fit, scores it on a held-out year, reduces its tidal datums and publishes every fit with its measurements, including fits nobody would ship. It sets no threshold for publishing and doesn't round. [Harmonic fits](https://github.com/openwatersio/stillwell/blob/main/docs/fits.md) describes the method and its references: one value for each hour, the window, the least-squares fit with nodal corrections in the design matrix, robust weights, the lines a fit starts from (all 378 of the engine's catalog, in a priority order), the Rayleigh test against each line's comparison constituent, a signal-to-noise cut of 12, the names given to lines that share a frequency, Sa and Ssa, the yearly scatter, Schureman's nodal corrections, the held-out scores and the tidal datums. The work is Stillwell's [phase 6](https://github.com/openwatersio/stillwell/blob/main/docs/plans/plan.md#phase-6-fits-from-the-store) and its HRoI track.
- **slackwater-database decides what ships.** It reads the fit files and no observations, and keeps its own gates on range and quality, the gate against TICON on the held-out scores, merges, IDs and links, the license vocabulary, the choice of chart datum, constituent definitions in the database format, and the TCD export.

Data flows one way, from Stillwell to slackwater-database ([stillwell#744](https://github.com/openwatersio/stillwell/pull/744)). Stillwell is ending its own use of this repo's station data: the offsets in its `stations.parquet`, `tide_station`, the reference scores, clock checks and the TICON inventory. Until it has, some of Stillwell's files hold this repo's own values, and reading them here would make each repo built from the other. So the importer reads `fits/`, `constituents/` and `fits/datums/`, and names, positions and terms from `stations.parquet`. It reads `fits/references/` once Stillwell pins the `@slackwater/database` release it scores, the first step of that track, which holds no Stillwell fit.

Where Stillwell or [`@slackwater/engine`](https://github.com/openwatersio/slackwater) falls short, the fix goes there, as an issue or a pull request with the evidence, and slackwater-database waits for it or works on other gauges meanwhile. A workaround here comes only when the upstream project can't fix it, and it names the issue that explains why.

## What the database reads

Four files per source in Stillwell's public store, defined in [`src/store/files.ts`](https://github.com/openwatersio/stillwell/blob/main/src/store/files.ts) and described in the [files reference](https://stillwell.openwaters.io/docs/reference/files/). SMHI is the only source published so far. Stillwell's Monthly job fits each source within a budget, largest tides first, and GESLA's first fit is under way.

- **`fits/<source>.parquet`**, one row per station Stillwell tried to fit. It holds the window (`since`, `until`, `hours`, `years`), the mean level `z0_m`, the nodal correction family (`node_corrections`), the fitting engine and version (`engine`), the held-out year and its scores (`held_out`, `held_out_rms_m`, `variance_explained`, the band RMS and the high and low water differences), the same RMS over the fitted years and the ratio of the two (`fitted_rms_m`, `held_out_ratio`), the lines left standing in the residual (`residual_lines`, `residual_lines_rms_m`), `mean_range_m`, which values counted as final, and the year files read (`inputs`). A station Stillwell couldn't fit has a row with a `reason` and no constants. The importer reads `fitted` and `reason`, and never infers a missing fit from a missing row.
- **`constituents/<source>.parquet`**, one row per fitted station and candidate, joined to its fit on `id` and `version`. It holds the constituent's `name`, `doodson` numbers and `speed`, whether it was `kept` and if not why, the amplitude and phase with their intervals, its `snr`, and the yearly scatter. A line fitted under another name has `reason` `named` and the name used in `conflict`. A short record's L2 and 2N2 are `inferred` from its M2 and N2, with no interval.
- **`fits/datums/<source>.parquet`**, one row per fit with constants, joined on `id`, `version` and `fitted`. It holds the observed datums reduced by [`@slackwater/datums`](https://www.npmjs.com/package/@slackwater/datums) over the fit's own window, and the predicted ones (HAT, LAT, MHW, MLW and the rest) over `DATUM_EPOCH`, as heights above the station's zero in its current epoch. A row with a `reason` has no observed datums.
- **`fits/references/<source>.parquet`**, one row per fit and record of this repo at the same gauge: the record's scores on the fit's held-out year, the `@slackwater/database` release and the digest of the constants scored, how the gauge was linked, whether the record's analysis span covers the held-out year (`seen`), the nodal corrections it was predicted under, and the standard error of the difference in residual variance (`variance_difference_se_m2`). The gate against TICON reads it, once Stillwell pins the release it scores.

Names, positions, license, commercial use and attribution come from the station's row in `stations.parquet`, joined by `id`. A fit is under its station's terms. The importer doesn't read `datums`, `datums_source` or `tide_station` there: until Stillwell's independence track is done, those hold this repo's own values.

The store answers 403 to a request without a project User-Agent. Every reader here sends one.

## Constituent definitions

A harmonic constant means something only with the definition it was analyzed under: its Doodson numbers, its phase constant, and its nodal correction. Prediction has to use the same one. A name alone doesn't fix it, since names take their meaning from whatever the engine's catalog says when the prediction runs, and the same name means different lines at different agencies.

The database carries them ([database format](../database-format.md#constituent-definitions)):

- A shared table of definitions: for each catalog line the file uses, its speed, Doodson numbers and phase constant, and the members its nodal correction combines, with the other spellings the file uses as aliases. The build copies these from the engine's catalog.
- Each source can replace a shared definition or add a name for its own stations, as `constituent_definitions` in its `metadata.yaml`, and declares the nodal corrections its constants were analyzed with, as `node_corrections`. NOAA declares Schureman's, with its own SIGMA1, and Kartverket declares Foreman's ([#447](https://github.com/openwatersio/slackwater-database/pull/447)). The readers in JavaScript, Swift and Kotlin hand an app each station's set, and the build refuses a set the engine would refuse.
- Readers that predate a source's set, and apps that don't pass it, predict with the engine's catalog and IHO's corrections. So a set that only declares corrections, or defines a name whose stored constants don't change, alters nothing for them, and ships now. A change that would alter what they predict waits until the apps pass definitions.

What waits for the apps ([#238](https://github.com/openwatersio/slackwater-database/issues/238)):

- Phases stored as the source published them, referred to UTC (Kartverket's also out of Terrestrial Time), against the source's own definition. TICON's M3, S3, T3, SGM, R3, 3L2, 2MK5 and 2MO5 sit on the engine's lines against a different equilibrium argument (#239), so its eight offsets become TICON definitions and `TICON_ARGUMENT_OFFSET` goes away. TICON-4's manual swaps MKS2 and 3N2 (#76, [slackwater#359](https://github.com/openwatersio/slackwater/issues/359)). Kartverket's `SA`, `S1` and `OQ2` become Kartverket definitions under those names rather than `SA_KV`, `S1_KV` and `OQ2_KV`, so those entries can leave the engine's catalog, and the `SA_KV` special case in the seasonal checks goes away.
- Everything in this repo that resolves constituents by name moves onto the definitions: `packages/tcd`, the seasonal checks in `packages/stations/filtering.ts` and `evaluate-quality.ts`, and `packages/stations/lat-hat.ts` and `validate-datums.ts`.

Stillwell's fits need these from the importer:

- **The family comes from the fit row.** Stillwell fits use Schureman's corrections, and decision 7 allows fits under another family beside them later. A record takes its family from the row's `node_corrections`, not from a constant in the importer. The database declares it per source, so the importer refuses a source whose rows name more than one family until the format can carry it per record. A Stillwell source declares Schureman's and needs no definitions of its own, so its fits don't wait for the apps. An app that predicts them with IHO's corrections differs as it does for NOAA's constants today: about 1 mm RMS at NOAA's calibration gauges ([#447](https://github.com/openwatersio/slackwater-database/pull/447)).
- **Lines match by Doodson numbers and speed, not by name.** Several lines share a frequency and differ only in their nodal correction, so Stillwell names them by rule ([`src/fit/names.ts`](https://github.com/openwatersio/stillwell/blob/main/src/fit/names.ts)): NO1's line is fitted as M1, L2's as 2MN2 with NKM2 beside it, the line below 2N2 as 2MK2, and a compound built on L2 under the catalog's name for the same frequency without it, except six (MKL2S2, 2MSL8, 3ML8, 3MSL10, 2SML8 and MSKL8) that keep their own names and L2's correction. The importer resolves each kept constituent to a definition by its `doodson` and `speed` columns, then by name among the definitions on that line, and refuses a constituent with no matching definition. 2MK3 is defined by its members (M2, M2 and K1), which t_tide and UTide call MO3 with another correction.
- **Every catalog line can appear.** A fit starts from all 378 of the engine's catalog lines and keeps what its record supports: a median of 186 over 19 years at Stillwell's test gauges, and 207 different names across SMHI's 64 fits. The shared table grows to match. A kept constituent whose name the engine version the database builds with doesn't know is refused, so the database's engine is never older than the one in the fit row's `engine`.
- **M1.** Under Schureman, M1 takes the correction of Schureman's eq. 194 to 196, which the engine has applied correctly since 1.0.0-beta.14 ([slackwater#552](https://github.com/openwatersio/slackwater/pull/552)). Files from the 1.0.3 prereleases on already need that engine. Whether the definitions table can carry M1 for a source that declares Schureman without anything more from #238 is still to confirm. Until it is, a fit that keeps M1 doesn't ship. None of SMHI's fits keeps M1.

## Goals

- Constants at least as good as TICON's at every gauge where we publish Stillwell's fit, and better wherever the record allows, shown on a held-out year the fit hasn't seen.
- Coverage TICON lacks: originator gauges it never had, Baltic and river gauges it drops, and records that have grown since GESLA-4 was cut.
- Each published station says what it was fitted from, which constituents it has, and how well it scored. IHO Resolution 1/2019 asks for the constituent list and the analysis period with any prediction ([IHO TWCWG](https://iho.int/uploads/user/Services%20and%20Standards/TWCWG/TWCWG5/TWCWG5_2020_3.2.1_EN_IHO_Reslution_1-2019_v1.0.pdf)).
- TICON becomes a fallback, and then a comparison, as each contributor converts.

## Non-goals

- Shipping gauges with no tide to speak of. Stillwell fits them anyway, and the gates here leave them out. NOAA predicts no tides on the Great Lakes. The [tidal range gate](../quality-evaluation.md#tidal-range) judges a record by the range its constants predict, not the observed one, which seiches and seasonal swings widen: Cobourg's modeled 4 mm falls below the 20 mm floor.
- Replacing constants an agency publishes itself, for now. NOAA, Kartverket, JMA and the rest stay as they are, and Stillwell calibrates its fits against them. Where calibration shows a fit beats an agency's published constants on held-out observations, for instance where NOAA's analysis is decades old, replacing them becomes worth considering later.
- Reading observations. Anything that needs them, such as a residual report or a clock check, runs in Stillwell.
- Reading agencies' own constants from Stillwell. Stillwell plans to import NOAA's, Kartverket's, LINZ's, JMA's and the Japan Coast Guard's published constants and datums into `fits/official/` ([Datums go with their harmonics](https://github.com/openwatersio/stillwell/blob/main/docs/plans/plan.md#datums-go-with-their-harmonics)). This repo's importers for those agencies stay as they are; moving them onto Stillwell's files is a later decision.

## What ships

One importer, `sources/stillwell`, turns fit rows into station records. A source's differences live in its `metadata.yaml` and a small profile, never in code paths.

- **Gates on the fit's measurements.** The quality evaluation's existing gates apply, read from Stillwell's files where they can be: the tidal range gate from the predicted MHW less MLW over `DATUM_EPOCH` in `fits/datums/`, the same modeled range the gate uses for TICON's records, and the constituent checks from the kept rows. A gate this repo adds, such as one on `variance_explained`, the yearly scatter, `held_out_ratio` or a short window, is set here with its evidence, since Stillwell publishes no threshold.
- **The gate against TICON.** A fit replaces TICON at a gauge when it scores no worse on the held-out year than every TICON record of that gauge, beyond the measurement error, under the `decideHeldOut` and `scoresWorse` rules (see [Code to reuse](#code-to-reuse)). The scores are `fits/references/`, the error is `variance_difference_se_m2`, and the verdict stays here. A score counts only while its `digest` matches the record's constants in the release being built, computed as Stillwell's `constantsDigest` does. TICON stays where it doesn't, and where the error can't be measured, since an unmeasured error must not let any fit win. Where TICON's analysis covers the held-out year (`seen`), its score stands, but the year favors TICON, so a fit that still wins replaces it and one that loses doesn't. At SMHI that is 111 of 113 scores. The held-out result decides between the two, not the quality score's source factor: on `main`, a record whose source isn't in `SOURCE_PRIORITY` ranks below most of TICON's relays of the same gauge. A gauge with no TICON record publishes when its fit passes the gates above.
  - Stillwell scores this repo's records from `@slackwater/database@1.0.1-beta.20261107`, the release it is pinning, under IHO's corrections and the engine's catalog by name, which is how apps predict TICON today. A record this repo changes after that release, such as one refitted for a mislabeled clock, keeps TICON until a score of its new constants exists.
  - Stillwell will move to TICON-4 read from its own files ([stillwell#744](https://github.com/openwatersio/stillwell/pull/744)). Those phases carry TICON's eight argument offsets, which this repo's records have taken out, so the scores have to predict those lines with TICON's definitions, and the digests compare only once both sides hash the same phases. Both hold once TICON's definitions land here and records store TICON's phases as published.
- **Precision.** Stillwell publishes unrounded values. The importer stores amplitudes at 1 mm and phases at 0.01°, as `dmi` does, with its own `PUBLISHED_PRECISION` entry. A kept constituent that rounds to 0 mm isn't stored.
- **Disclaimers.** A gauge with large yearly scatter in M2, S2, K1 or O1 is river-influenced or changing, and gets a disclaimer. A gauge whose Sa and Ssa yearly standard error is large against the tidal range gets the seasonal label and a disclaimer.
- **Datums** come from `fits/datums/`: observed datums reduced from the fit's own series and window, and HAT, LAT and the other predicted datums over `DATUM_EPOCH` (2007 through 2025), both by `@slackwater/datums`, the calculator this repo uses for its own records ([datums.md](../datums.md)). A fit whose datums row has a `reason` has no observed datums and takes the harmonic family, as a TICON record without observations does. Which datum is a station's chart datum, by country and by sea, stays here. Stillwell compared its reductions with NOAA's at 20 gauges (MSL within 1 mm, MLLW within an RMS of 9 mm) and with Kartverket's at 24 ([Tidal datums](https://github.com/openwatersio/stillwell/blob/main/docs/fits.md#tidal-datums)).
- **Names and positions** come from Stillwell's `stations.parquet`, the originator's own, rather than TICON's. That fixes the misspelled and inconsistent German and Swedish names (#344, #345) and the UHSLC gauges TICON puts in the wrong place (#374, #375) at every gauge that converts.
- **The record** keeps the Stillwell source, id and fit `version`, the window and held-out year, the nodal family, the engine that fitted it, and the held-out scores it shipped on. Re-reading that version gives the same constants.
- **IDs** match Stillwell's: `<source>/<source id>`, such as `pegelonline/9340030` and `smhi/2069`, with the source id encoded as Stillwell encodes it in file paths, so an id with a `/` can't become a directory. The quality evaluation reads a fit's source from the record, not from the text after the id's last `-`, which would match a `SOURCE_PRIORITY` key for an id such as `…-wsv`. A station's ID then names the series it was fitted from, and the link to Stillwell (#402) is the ID itself. Some source names already have data directories here, keyed by the agency's own codes: `kartverket`, `jma` and `dmi`. Fits for those sources aren't written there. If one ever ships, it needs an ID that can't collide with the existing record, and that's decided then.
- **Links** run one way: a record names the Stillwell series it was built from (a subordinate station names its reference gauge's), and `@slackwater/database` exposes it. Stillwell holds no column that names a record here: `tide_station` leaves its `stations.parquet` once the apps ask its API by series ID ([stillwell#744](https://github.com/openwatersio/stillwell/pull/744)). That is #402, one way.
- **Merges.** A fit joins the station of the TICON records it replaces, through the gauge Stillwell links them to, not by proximity. They count as the same gauge only where Stillwell's level comparison in `stations/matches.parquet` finds their levels agree within 1 cm with no lag. Those TICON records stay in the station as duplicates and keep their old paths as redirects. `report:merges` reviews the result for every contributor that converts.
- **Licenses** come from the station's `license` and `commercial_use` in `stations.parquet`, mapped onto the database's license vocabulary, with Stillwell's own CC BY 4.0 over them. Stillwell's identifiers such as OGL v3 and Etalab 2.0 get entries in `LICENSE_NAMES` and the TCD restrictions. A license missing from `LICENSE_NAMES` drops the attribution notice silently, and one missing from the TCD restrictions throws, so the importer refuses a license that isn't in both. A source's `sources/<source>/metadata.yaml` credits the originator and Stillwell and marks the source `authoritative: false`, since the constants are Stillwell's analysis, not the agency's. Credit is one line per source today, so a fit whose inputs need more, such as UHSLC's per-contributor credits, needs a per-record credit in the schema first, and those gauges wait for it. That per-record credit is the chain of custody in #53, and it's how UHSLC gets the credit #376 asks for. A fit from a series that isn't cleared for commercial use ships as non-commercial, like the record it replaces. Where TICON's copy is cleared and the originator's isn't (UHSLC's four withheld contributors, JODC, BOM), TICON's constants stay until the originator agrees. Stillwell keeps fits from restricted series in its restricted store until the operator agrees, and this repo reads only the public store.
- **The TCD export.** Every kept name must resolve in `@slackwater/engine` and in the TCD's constituent table. libtcd holds at most 255 constituents across the whole file, and nothing counts them before the TCD compile. Fits that start from the whole catalog pass that limit together: SMHI's alone keep 207 names. So the export needs a rule for which constituents it keeps, and `npm run validate` gains a check that fails when the union of the names it exports would pass the limit. High-order compounds are also why qtVlm can't load our TCD (#106). A TCD file holds one table of node factors and equilibrium arguments per constituent, shared by every station, and `packages/tcd` computes them with IHO's corrections, so a Schureman source exports under IHO's, as NOAA's does ([packages/tcd/README.md](../../packages/tcd/README.md)).

## HRoI

HRoI predicts high and low waters directly, as corrections to their mean times and heights after each lunar transit. It is BSH's method for the German coast ([Müller-Navarra 2013](https://www.bsh.de/DE/PUBLIKATIONEN/_Anlagen/Downloads/Meer_und_Umwelt/Berichte-des-BSH/Berichte-des-BSH_50_de.pdf); [Boesch and Müller-Navarra 2019](https://doi.org/10.5194/os-15-1363-2019)). Stillwell fits it at German and Dutch gauges on the North Sea and its tidal rivers, under its [HRoI track](https://github.com/openwatersio/stillwell/blob/main/docs/plans/plan.md#hroi-track) ([stillwell#664](https://github.com/openwatersio/stillwell/pull/664)), and publishes it without a gate. An HRoI fit is a fit under decision 7: Stillwell fits it from WSV's and RWS's observed levels, never from BSH's predictions, and nothing names BSH as the source of its predictions, as BSH asked (#335). Its file is defined with the first fit, about 650 numbers a gauge, refitted each year on the latest 19 years, and the implementation moves from Stillwell's `src/hroi` into `@slackwater/engine`. The four Baltic gauges in BSH's tables keep harmonic fits. Fitted to observed levels at six Dutch gauges, it had the lowest event-time error of any method, 7.5 to 9.2 minutes at Vlissingen and Bath against 10 to 13 for the harmonic fit ([hroi-evaluation.md](https://github.com/openwatersio/stillwell/blob/main/docs/hroi-evaluation.md)).

This repo's side:

- An HRoI table on a station in the database format, read by the engine's HRoI prediction. Stillwell's evaluation chooses the curve between the extremes: the harmonic curve warped through HRoI's events, or mean curves by range or event.
- A set of harmonic constants on every HRoI station, so readers that predate the table, and the TCD export, still predict.
- The gate: HRoI ships at a gauge when its event-time RMS on the held-out years beats the harmonic fit's by more than the gauge's own spread between those years, the measure Stillwell's evaluation sets before it scores any fit. BSH's tables are a comparison, never training data (#335).
- The rank of a PEGELONLINE fit against TICON's record of the gauge.
- A release order of engine, apps and then database.

## Operations

- **Monthly update.** Stillwell's Monthly job refits a gauge when a year file it read gets a new version or its record grows by a year ([stillwell#659](https://github.com/openwatersio/stillwell/pull/659)). The importer here runs monthly too, pins the fit version of each record, and opens its update as a pull request to review, as the NOAA import does.
- **Review.** `report:merges` goes with every PR that changes Stillwell-fitted data.
- **Residual report.** Stillwell's planned monthly residual report covers the stations it has fitted. Records here that aren't Stillwell's fits get no residual report from it. Their check is the reference scores: each fit at a gauge scores the gauge's other records on its held-out year, and a TICON record that scores far worse than the fit comes back here.
- **The TICON inventory** moves here from Stillwell ([stillwell#744](https://github.com/openwatersio/stillwell/pull/744)): the report of which store series is the originator of each TICON record, which orders the conversion. It reads this repo's records and Stillwell's public `stations.parquet`, and runs in this repo's CI.

## Code to reuse

The closed PRs that fitted inside this repo carry the decision half of this plan. Their fitting, scoring and Stillwell reader moved to Stillwell (`src/fit/`), and these pieces carry over:

| Piece                                                                                                             | Where                                                                                                   | Goes to                                                   |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| The held-out verdict: measurement-error margin, distance bound, constants digest (`decideHeldOut`, `scoresWorse`) | `packages/stations/evaluate-quality.ts` and `filtering.ts` on `claude/stillwell-importer-61ec81` (#450) | [What ships](#what-ships), the gate against TICON         |
| Merging a fit into the station of the TICON records it was scored against (`planMerges`)                          | `packages/stations/merges.ts` on the same branch                                                        | [What ships](#what-ships), merges                         |
| Mapping Stillwell's license ids onto the database's, most restrictive input first (`LICENSES`, `fitLicense`)      | `sources/stillwell/record.ts` on the same branch                                                        | [What ships](#what-ships), licenses                       |
| Building a record and its Stillwell provenance (`buildRecord`, `StillwellProvenance`), and the schema fields      | `sources/stillwell/record.ts` and `schemas/station.schema.json` on the same branch                      | The importer                                              |
| SMHI and PEGELONLINE source metadata and credit                                                                   | `sources/smhi/metadata.yaml` and `sources/pegelonline/metadata.yaml` on the same branch                 | The importer                                              |
| Names and positions from Stillwell metadata, curated German gauge names                                           | `sources/water-levels/lake.ts` and `stations/tide/de/` on `feat/wsv-lake-fits`                          | The importer                                              |
| TICON records fitted from another gauge's data (`MISFILED_RECORDS`, Uddevalla)                                    | `packages/stations/filtering.ts` on `feat/wsv-lake-fits`                                                | Quality evaluation; the data error also goes to Stillwell |

The branch's fitting, its reader of observations, its erratum decisions and its settle cutoff don't carry over: Stillwell's flags and each source's `settles_after_months` decide what a fit reads.

## Needs from upstream

From Stillwell:

- Reference scores that stay comparable when Stillwell moves from the pinned release to TICON-4's own files: TICON's eight lines predicted with TICON's definitions, and digests over the phases as TICON publishes them ([stillwell#744](https://github.com/openwatersio/stillwell/pull/744)).
- A level comparison in `stations/matches.parquet` for every linked pair. 142 linked pairs of PEGELONLINE and GESLA series have none, so those fits can't be merged with TICON's records of the gauge.
- Calibration against JCG's published constants, RWS's astronomical tide and BSH's tables, before those sources ship here. NOAA's ([fit calibration](https://github.com/openwatersio/stillwell/blob/main/docs/results/fit-calibration.md)) and Kartverket's ([Kartverket calibration](https://github.com/openwatersio/stillwell/blob/main/docs/results/kartverket-calibration.md)) are done.
- A first fit of each source, which Stillwell runs from its Ingest workflow once the calibration covers the source.
- The filter behind any source's hourly values and where each value is stamped in its interval, as source metadata. A one-hour mean stamped at the start of its hour is 30 minutes early, 14.5° of M2, and scales M2 by 0.989, which at Cuxhaven's 1.5 m M2 is 16 mm. Stillwell's fits don't correct for it yet, so sources with such values (UHSLC, some GESLA contributors) wait here until they do.
- An explanation for every year GESLA holds that the originator series lacks (#400): not yet backfilled, outside the originator's archive, or dropped by QC. Stillwell plans to join only the years the originator can't supply, at an offset measured where the two overlap, with the fit naming both series.
- A test of fits from records under a year and from windows with long gaps. Stillwell's test of the catalog rule covers records of 1, 2, 5 and 19 years, and a fit takes any window that spans half a year.

From `@slackwater/engine`: HRoI's model and prediction.

## Related issues

Parts of this plan:

| Issue                                                    | Where it goes                                                           |
| -------------------------------------------------------- | ----------------------------------------------------------------------- |
| #399 Re-fit the remaining TICON contributors             | Contributors convert through Stillwell's fits, in the order of work     |
| #400 Combine series year by year                         | Stillwell: why originator series lack years GESLA holds                 |
| #401 Monthly report of predictions against observations  | Stillwell's residual report for its fits; reference scores for the rest |
| #402 Link tide stations and Stillwell series both ways   | [What ships](#what-ships), IDs and links, one way                       |
| #403 Record which series and gauge zero datums come from | [What ships](#what-ships), datums from the fit                          |
| #404 Re-fit stations each year                           | [Operations](#operations), monthly update                               |
| #238 Let each source define its own constituents         | [Constituent definitions](#constituent-definitions)                     |
| #447 Nodal corrections per source (PR, merged)           | [Constituent definitions](#constituent-definitions)                     |
| #53 Full chain of custody                                | [What ships](#what-ships), licenses and credit                          |
| #106 qtVlm can't load our TCD                            | [What ships](#what-ships), the TCD export                               |
| #146 Updating to GESLA 4.1                               | Stillwell's GESLA source is 4.1 with its clock fixes                    |
| #408 Fill short data gaps in datums (PR)                 | Its method moves to `@slackwater/datums` (slackwater#570)               |

Sources whose fits come through Stillwell, once it carries them under terms that allow it:

| Issue                                                           | Status here                                                                                                                                                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #148 Expand tide-height coverage                                | Parent of the source issues below                                                                                                                                                                      |
| #138 UHSLC hourly data                                          | Waits on per-record credit, the hourly filter metadata and UHSLC's commercial terms ([stillwell#80](https://github.com/openwatersio/stillwell/issues/80))                                              |
| #124 IOC Sea Level Station Monitoring Facility                  | Restricted, so it needs IOC data in Stillwell's restricted store and VLIZ's agreement first ([Stillwell decision 8](https://github.com/openwatersio/stillwell/blob/main/docs/plans/plan.md#decisions)) |
| #324 Re-derive CMEMS stations under Copernicus Marine's licence | Copernicus Marine becomes a Stillwell source request                                                                                                                                                   |
| #152 Rijkswaterstaat tide heights                               | RWS fits and HRoI from Stillwell. RWS's own constants, if it publishes them, would still come first                                                                                                    |
| #380 Dutch gauges with no usable record                         | Ship once RWS's history back to 1990 is in Stillwell and fitted                                                                                                                                        |
| #154 Marine Institute tide heights                              | Fits from Stillwell, at gauges whose predictions are harmonic                                                                                                                                          |
| #335 BSH tide heights                                           | BSH's tables are a comparison and HRoI's reference, never training data                                                                                                                                |

TICON records with known faults, fixed at each gauge when its originator's series converts:

| Issue      | Gauge and fault                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| #290       | Apia's old UHSLC record runs two hours late                                                                                          |
| #289       | Settlement Point's UHSLC record points at the wrong station                                                                          |
| #355       | Koper and Andratx (CMEMS relays) publish almost no tide. Their originators aren't in Stillwell yet, so they're source requests there |
| #374, #375 | UHSLC gauges in the wrong place                                                                                                      |
| #344, #345 | Misspelled and inconsistent German and Swedish names                                                                                 |
| #376       | UHSLC isn't credited                                                                                                                 |

## Order of work

1. The data step of constituent definitions (#238) once the apps pass each station's set: TICON's and Kartverket's own definitions, and the code here that resolves names. Stillwell's fits don't wait for it, but TICON's comparable reference scores do.
2. `sources/stillwell` on SMHI: read the four files, the gates, precision, IDs, names, links, licenses and credit, and the schema fields for the fit's provenance, with the docs they change (`CONTRIBUTING.md`, `docs/database-format.md`, `docs/quality-evaluation.md`). The TCD rule for the 255-constituent limit lands with it. SMHI's fits at gauges with a TICON record wait for step 3.
3. The gate against TICON and merges, from `fits/references/` and `stations/matches.parquet`.
4. The TICON inventory, moved here.
5. PEGELONLINE, then the remaining contributors in the inventory's order, each after Stillwell calibrates its source. GESLA's fits cover the gauges whose originator Stillwell doesn't hold, under each record's contributor's terms, and come after the originators', since a GESLA fit of a gauge an originator also serves is the same tide from an older copy.
6. The monthly import as a pull request.
7. HRoI in the format and the engine, then at the German and Dutch gauges.

## Open questions

- Whether a gate on `variance_explained`, the yearly scatter, `held_out_ratio` or the window's length is needed beyond the range gate, and where it sits. Stillwell's catalog rule leaves 15 of 118 gauges worse by half a millimeter or more on a one-year record, and Hamburg's `held_out_ratio` of 1.26 marks a tide that changed under dredging.
- Which constituents the TCD export keeps under libtcd's limit of 255: XTide's set, so qtVlm can load it (#106), or the largest lines across stations up to the limit.
- How large the database file grows with fits that keep a median of 186 constituents, against TICON's 50 at most.
- Whether slackwater#241 lands before or with the data step of the format change.
- Whether the database reads agencies' constants from Stillwell's `fits/official/` once it has them, in place of its own importers.
