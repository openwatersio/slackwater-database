# Contributing

The project layout, local setup, the checks CI runs, how a release is cut, and the traps that have cost someone real time.

Every change follows the org-wide [rigor rules](https://github.com/openwatersio/.github/blob/main/docs/agents/rigor.md). The first of them: when something fails or looks wrong, find the cause and fix it there instead of working around it.

See the org-wide [writing style](https://github.com/openwatersio/.github/blob/main/docs/agents/writing-style.md) for prose in commits, pull requests, issues, and docs.

## Scientific accuracy

Scientific accuracy comes first. When the scientifically correct change and the convenient one differ, make the correct one, even when it is larger, touches more packages, or changes which stations ship. A smaller diff, a narrower review, or unchanged quality results are never reasons to keep something that is wrong.

- Keep each source's values at the precision it publishes. Carry that precision through our conversions to metres and UTC, and remove the float noise those conversions add (`PUBLISHED_PRECISION` in [packages/stations/station.ts](packages/stations/station.ts)). Stored digits are the publisher's, not a statement of accuracy.
- A quality gate must only decide on differences larger than the uncertainty of the analysis, never on stored digits. A comparison between two values inside their shared uncertainty is noise, and a gate that rejects or accepts on it is wrong. The tolerance and its sources are in [packages/stations/filtering.ts](packages/stations/filtering.ts). The 2 cm [tidal range](docs/quality-evaluation.md#tidal-range) cutoff is an exception: it is a project definition, applied to the unrounded range without a tolerance.
- Below detection is not missing. A small or zero amplitude is a measured value, and the code must treat it as one. Only a source's own marker for a constituent it did not determine, such as NOAA's amplitude 0 with phase 0, means missing.
- When a change exposes a wrong result elsewhere (a gate, a label, a datum), fix the wrong result. Do not pick an option because it hides the problem.
- Back each claim with a measurement on the real data or a cited source, and say plainly when an argument does not hold. A threshold with no published basis is documented as this project's definition.

Source records in `data/` retain a validated ISO alpha-2 `country_code`. Preserve a provider’s known ISO identity at import; display names can change. `npm run refresh:country-codes -w packages/stations` backfills legacy records after validating the whole inventory, inserting only the identity field.

## Layout

- `spikes/` — separately installed experiments and historical comparisons. Each documents its checks, which run outside normal CI.
- `packages/database` — the published `@slackwater/database` package and the FlatBuffers builder. Its format is documented in [docs/database-format.md](docs/database-format.md).
- `packages/stations` — station identity, quality evaluation, and the station-file writer.
- `packages/datums` — GESLA and UHSLC observation inputs and sea-region classification. Datum calculations use the published `@slackwater/datums` package.
- `packages/harmonic-analysis` — GESLA parsing, constituent-line scoring, and helpers for the fits this database makes with `@slackwater/engine`.
- `packages/tcd` — the XTide-compatible TCD writer.
- `packages/swift` — the Swift reader and writer, built on generated FlatBuffers accessors. The generated sources are committed, because SwiftPM consumers cannot run `flatc`.
- `packages/kotlin` — the generated Kotlin/JVM reader. The generated sources are committed, because Gradle composite-build consumers cannot run `flatc`.
- `sources/*` — one directory per upstream provider: `bsh`, `chs`, `dmi`, `jhod`, `jma`, `kartverket`, `linz`, `noaa`, `noaa-current`, `rws`, `ticon`.
- `stations/` — one file per published station: its records, URL, redirects and curated fields. See [stations/README.md](stations/README.md).
- `data/`, `metadata/`, `schemas/` — downloaded source data, reviewed reference snapshots, and the FlatBuffers schemas.

## Getting started

```sh
npm ci
npm run check
```

`.mise.toml` pins Node 24, npm 11.19.0 and `flatc` 25.9.23; CI selects the same Node with `actions/setup-node` and gets `flatc` from `jdx/mise-action`. A fresh checkout or worktree needs `mise trust` before anything builds, or `pretest` dies with `spawnSync flatc ENOENT`.

## Commands

Run `gh actions-lock` after adding, removing, or renaming a workflow or changing an action reference, and commit the generated lockfile with the workflow changes. Install it with `gh extension install github/gh-actions-lock`; Dependabot updates entries for action version bumps in onboarded workflows.

From the repo root:

| Command                              | Does                                                                                                                            |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                      | Lint, test and validate, which CI runs. Run it before pushing; set `PUBLISHED_REF=origin/main` to add CI's published-URL check. |
| `npm run build`                      | Generate the database and build `@slackwater/database`                                                                          |
| `npm test`                           | Build, typecheck, then run every workspace's `test` script                                                                      |
| `npm run stations`                   | Evaluate quality and rewrite the [station files](stations/README.md) after a code or data change                                |
| `npm run merge -w packages/stations` | Make the confident merges `report:merges` lists; `-- <slug>...` also merges the review groups those slugs survive as            |
| `npm run validate`                   | Fail on any station file `npm run stations` would change; `PUBLISHED_REF=<ref>` also checks published URLs against that ref     |
| `npm run pack:local`                 | Build and pack `@slackwater/database` into `tmp/pack` (or `-- <dir>`) and print the tarball's path, for consumers to test       |
| `npm run lint` / `npm run format`    | Prettier check / write                                                                                                          |

Each workspace uses the same verbs, run with `-w <workspace>`:

| Verb                                       | Means                                                                                                                                                                                                                                                                          | Where                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `import`                                   | Pull a source's data into `data/`                                                                                                                                                                                                                                              | `sources/noaa`, `noaa-current`, `ticon`, `kartverket`, `linz`, `chs`, `dmi`, `jhod`, `jma`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `refresh:<name>`                           | Refresh a pinned snapshot or fixture; review the diff before committing                                                                                                                                                                                                        | `refresh:country-codes`, `refresh:places`, `refresh:water-bodies`, `refresh:maritime-zones`, `refresh:lat-hat`, `refresh:chs-fit` (`packages/stations`), `refresh:sea-regions` (`packages/datums`), `refresh:uhslc` (`sources/ticon`), `refresh:lock`, `refresh:golden` (`sources/noaa-current`), `refresh:fixtures`, `refresh:tide-tables` (`sources/kartverket`), `refresh:jhod` (`sources/jhod`), `refresh:jma` (`sources/jma`)                                                                                                                                                                                                                    |
| `report:<name>`                            | Diagnostics that change no tracked file; `report:ticon-datums`, `report:score-line` and `report:observations` first download GESLA into `tmp/`                                                                                                                                 | `report:quality`, `report:merges`, `report:lat-hat`, `report:ticon-datums`, `report:chs-fit-age` (`packages/stations`), `report:score-line` (`packages/harmonic-analysis`), `report:predictions` (`sources/noaa`, NOAA's own predictions against the database's, fetched live), `report:observations` (`sources/ticon`, what a gauge's own readings show that its constants can't), `report:m1` (`sources/jma`, readings of JMA's M1 against its tables for 2019 to 2026), `report:drift` (`sources/noaa-current`); `report:country-resolver` (`packages/stations`, reproduces the [historical migration comparison](docs/country-resolver-spike.md)) |
| `validate`, `validate:<name>`              | Check a source's data against its publisher's predictions (`kartverket`, `rws`, `dmi`, `jhod`, `jma`, `bsh`) or its own schema (`noaa-current`); `rws`, `dmi` and `bsh` also write reports and caches. `validate:chs-fit` checks each CHS results snapshot against its release | `sources/kartverket`, `sources/rws`, `sources/noaa-current`, `sources/dmi`, `sources/jhod`, `sources/jma`, `sources/bsh`, `validate:chs-fit` (`packages/stations`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `test:docker`, `test:swift`, `test:kotlin` | Tests that need Docker, a Swift toolchain or JDK 17, run in their own CI jobs                                                                                                                                                                                                  | `packages/tcd`, `packages/swift`, `packages/kotlin`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

`npm test` builds the database and runs `npm run test:built`, which typechecks the workspaces with `tsc -p tsconfig.node.json` before their tests. Use that path for a standalone typecheck. It inherits `exactOptionalPropertyTypes` from `tsconfig.base.json`, so spread a possibly-undefined optional field conditionally.

CI runs `npm run test:built` after `npm ci` has built the database. Use `npm test` after editing the build inputs so the tests see your changes. The JMA workspace test reads the bundled database and compares 4,032 hourly tide heights against the agency tables. To run that check on a candidate release file, use `npm run validate:artifact -w sources/jma -- /path/to/stations.tcdb`.

The database tests also compare 1,331 verified hourly NOAA gauge readings across Boston, Pensacola, Friday Harbor and Juneau. To check a release artifact, run `SLACKWATER_TCDB=/absolute/path/to/stations.tcdb npm exec --offline -- vitest run test/observed-heights.test.ts` in `packages/database`. The [gauge fixtures](packages/database/test/fixtures/noaa-hourly) document the reference release, dates, quality flags and 1 cm regression allowance.

If `npm run validate` reports that station files are stale, run `npm run stations`, review the station-file diff, and commit it.

The Swift job uses the runner-provided compiler; `.mise.toml` pins the Node/npm and schema-generator tools. Follow the shared [Swift toolchain guidance](https://github.com/openwatersio/.github/blob/main/docs/agents/swift.md) for local compiler selection, Xcode SDK compatibility and installation or runner changes.

The Swift job additionally regenerates the committed Swift and fails on drift:

```sh
npm run generate -w swift && git diff --exit-code -- packages/swift/Sources
test -z "$(git ls-files --others --exclude-standard -- packages/swift/Sources)"
```

The Kotlin job does the same for the committed Kotlin, then builds a [separate consumer](packages/kotlin/smoke) through a composite build:

```sh
npm run generate -w kotlin && git diff --exit-code -- packages/kotlin/src
cd packages/kotlin && ./gradlew -p smoke run --args="$PWD/src/test/fixture.tcdb"
```

CI runs Gradle on JDK 25; the JDK 17 toolchain compiles the code and runs the tests and consumer. CI also runs the consumer with Gradle on JDK 17.

## Test an engine and database package together

After `npm ci` in this checkout, run the two candidate tarballs through the same JMA and NOAA checks used for a database release:

```sh
npm run test:pair -- /path/to/slackwater-engine.tgz /path/to/slackwater-database.tgz
```

Use `npm pack -w packages/engine` in the engine repository and `npm run pack:local` in this repository to produce the inputs. The command installs both in a temporary consumer, verifies their SHA-512 digests and the engine resolved by the database, then checks the bundled database against 24 weeks of JMA tide tables and eight weeks of NOAA observations. The fresh install needs registry access for dependencies or a populated npm cache with `npm_config_offline=true`.

## Releases

Follow the shared [release preparation checklist](https://github.com/openwatersio/.github/blob/main/docs/agents/releases.md#release-preparation-checklist) before publication.

Dispatch a release from main after its push or manual CI run passes. If the original run has expired, dispatch CI on main and wait for that exact commit to pass.

```sh
gh workflow run publish.yml --ref main
```

GitHub dispatches the workflow definition at the selected ref, including definitions stored on old tags. Protecting historical refs at the publishing boundary requires a GitHub environment restricted to main and the matching environment on the npm trusted publisher. Repository maintainers must coordinate both settings when adopting that restriction. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)

Before dispatching it, test the release in each consumer. This step is required. The version is the UTC date, so only one release a day can publish, and twice a published release had problems a consumer found afterwards. From an up-to-date `main`:

```sh
npm run pack:local   # builds and packs packages/database, printing the tarball's path
```

The tarball carries the version a release dispatched that UTC day would publish, such as `1.0.1-beta.20261103`, derived the way `publish.yml` derives it, so a consumer that reads the release date from the version sees one. `packages/database/package.json` keeps its floor version.

Install that tarball in each consumer and run its full build and tests against it:

- [openwaters.io](https://github.com/openwatersio/openwaters.io), which publishes the station pages: in `stations/`, `npm ci`, `npm install --ignore-scripts <tarball>`, then `npm run build`, `npm run typecheck` and `npm test`, in that order. If the build stops because the region index changed, follow [its instructions](https://github.com/openwatersio/openwaters.io/blob/main/stations/README.md#where-paths-come-from) to update it. Then check the website's station redirects against that build: at the root, `npm ci`, `npm install --ignore-scripts <tarball> -w website` and `npm run check:station-redirects -w website`. The `stations` CI job runs the same build, tests and redirect check on a pull request, but only for a published version, so run them by hand for the tarball. Skip the website's own tests here: one requires the website, API and `stations/` to use the same database, which they can't until the release is out.
- [slackwater.xyz](https://github.com/openwatersio/slackwater.xyz): `npm install --ignore-scripts <tarball>`, then `npm run build`, `npm run typecheck`, `npm test` and `npm run test:agents`, in that order. Both sites set `strict-allow-scripts`, which refuses a local tarball's `prepare` script; a registry install never runs it, so `--ignore-scripts` installs the tarball the way the release will arrive. The build comes first because it writes `src/routeTree.gen.ts`, which is gitignored and which typecheck and the tests import; the site's own CI runs them in this order. One test fails until the release is out: it compares the database version with the OpenCPN counts, and `node tools/count-opencpn.mjs` recounts them from the published `.tcd`.
- [slackwater-ios](https://github.com/openwatersio/slackwater-ios): in `tools/`, `npm install <tarball>` and `npm test`, which regenerates the bundle with `build:data` and tests it. Then build and test the app on that bundle. A release ships the Swift reader with the `stations.tcdb` it reads, so point the app's package at a checkout of this repository at the commit you packed. The project is `Slackwater.xcodeproj/project.xcproj`, JSON that Xcode reads directly. Replace the `slackwater-database` entry's `"kind": "remote"`, `repository` and `version` with `"kind": "local"` and `"path"`, then run `./scripts/test.sh --full`. A local package takes its directory's name as its identity, and the app's targets refer to the package as `slackwater-database`, so check the commit out into a directory with that name. Otherwise those references must be renamed to match. Revert the override, and re-resolve `Package.resolved`, before committing anything. The `tools/` tests never compile the app, so they cannot catch a reader change the app does not build against.

Passing means each consumer's bump is ready to open, not that its failures match `main`'s. A failure a `main` tarball shares is drift that bump has to fix, so fix it in the consumer before dispatching. Then read what the release changes in each, because a defect found after publishing waits for the next UTC day's release:

- slackwater-ios: diff the regenerated `Slackwater/Resources/` against the committed bundle. Every tide station that leaves `stations.json` lands in `station-successors.json`, where a saved favorite moves to the station that now holds its route, or in `station-tombstones.json`, where the favorite is lost for good. A tombstone beside a new record of the same gauge is a merge this repo missed, so fix it here before publishing.
- openwaters.io: after the build in `stations/`, compare its sitemaps with the live ones. CI doesn't do this. The first command lists every station and place page the release adds or removes, in every language, and the second lists only the removed ones:

  ```sh
  node tools/indexnow.mjs changed .output/indexnow.txt
  grep -rhoE '<loc>[^<]+' .output/public --include=sitemap.xml | sed 's/<loc>//' | LC_ALL=C sort -u | LC_ALL=C comm -23 .output/indexnow.txt -
  ```

  Every URL that leaves must reach its station's new page through `formerPaths`, or be one the quality pass now withholds, which lands on the nearest place page. A new page with a `-<provider>-<id>` slug beside an existing page of the same name is usually that same missed merge.

Dispatch `publish.yml` only when all three bumps are ready. Don't commit any consumer's install of the tarball; they pin the published version once it is out.

Use `gh workflow run publish.yml --ref <branch> -f rehearsal=true` to run the artifact build and installed-package accuracy checks on a branch. The rehearsal skips release reservation and publication. A fresh production build must use the current tip of main. To retry downstream publication jobs with the original artifacts, use the failed-jobs rerun below.

For an older npm release whose GitHub tag was never created, dispatch with `-f legacy_run='<original-run-id>'`. The path check verifies the retained `prepared-release` npm archive against npm's published SHA-512 and checks that the run used a commit from the build's history. It then validates paths against that commit. If the archived bytes have expired, the check stops until the release source can be verified and its GitHub tag restored.

`packages/database/package.json` holds a **floor** version such as `1.0.1-beta.0`. The workflow replaces its last segment with today's date to derive `1.0.1-beta.20261103`, publishes to npm, then tags and creates the GitHub release with the `.tcd` and `.tcdb` assets and the package's `NOTICE` and `LICENSE`.

If publication stops after the build succeeds, run `gh run rerun <run-id> --failed` on the original workflow run while the original build attempt’s prepared artifact is available. This keeps the build's UTC date, commit and bytes, including after midnight. The publish job skips npm when its registry SHA-512 matches the prepared tarball and stops on different bytes. GitHub resumes uploads for the same commit and preserves completed assets with matching SHA-256 digests. A new dispatch or a rerun of the build derives its version from the UTC date at build time. Changed bytes for a published daily version need a new day's release.

During npm prerelease publishing, a data release that needs a consumer compatibility change starts a new prerelease base in a reviewed PR, such as `1.0.0-beta.0` to `1.0.1-beta.0`. An existing dependency range such as `^1.0.0-beta.20261102` rejects `1.0.1-beta.*`; coordinated consumers opt in with new pins after the required preflight. Each derived release version must sort above the last published version. For stable releases, the `X.Y.0` floor derives `X.Y.<date>`, which sorts above prereleases on the same major and minor version.

This isolates npm prerelease ranges only. The floating `beta` dist-tag still moves to the newest release, and SwiftPM range pins have different rules; use exact versions for controlled rollouts. Old npm caret ranges can accept a later stable `1.x` release, so review consumer upgrades before leaving prerelease mode. Stable breaking changes follow the README's major-version policy. A file change that older readers would misread also raises the [format version](docs/database-format.md#format-version), and can ship only once the apps reading the file carry a reader that checks it.

The workflow publishes the release with GitHub-generated notes and the tag as its title, so finish it right after the run, following the org's [release notes guidance](https://github.com/openwatersio/.github/blob/main/docs/agents/releases.md#release-notes). Retitling and editing a published release is safe; the publish workflow does not run on edits.

- Set the title to a short headline of what changed for apps and developers using the station data, in sentence case with no period and no version: `gh release edit <tag> --repo openwatersio/slackwater-database --title "<headline>"`.
- Edit the generated notes (`gh release edit <tag> --repo openwatersio/slackwater-database --notes-file <file>`, or the release page). Open with a sentence or two on what is new and who it is for, list breaking changes first, then one bullet per change people will notice, each linking its pull request. Drop entries nobody using the data would notice: chores, CI, test changes, and dependabot bumps, except a runtime dependency change that matters to consumers.
- The daily betas stay marked as prereleases.

Three things that look like failures and are not:

- The npm registry can take twenty minutes to show a new version after the publish step succeeds, while the step's log says "Your package is being processed".
- `npm view` reports stale dist-tags during that window.
- npm's `latest` tag points at the original `1.0.0-beta.0` release, independently of the current floor. The publish step adds `--tag beta` only when the version contains a `-`, so the first stable publish will move `latest` by npm's own default. Install `@slackwater/database@beta` until then. This was filed once and closed as not planned (#206).

Verify a release against the registry rather than the run log, since the publish step passes before npm has propagated. Install `@slackwater/database@beta` into a scratch directory and read the affected stations back.

A release is not finished until all three consumers pin it. Bump them to the same version in the same pass, so the app and the sites name, place, and credit every station alike.

openwaters.io goes after two npm packages. [`slackwater` and `@slackwater/api`](https://github.com/openwatersio/slackwater) each pin the database exactly, so release both on the new version first. Then bump the database in `stations/`, `website/`, `api/` and the root package together, along with those two packages; [its contributing guide](https://github.com/openwatersio/openwaters.io/blob/main/CONTRIBUTING.md) has the install command. Its CI builds and tests the station pages and checks the redirects on that pull request. If the release moves a station, follow the [deploy order](https://github.com/openwatersio/openwaters.io/blob/main/stations/README.md#where-paths-come-from) there, which updates slackwater.xyz last.

In slackwater.xyz, run `node tools/count-opencpn.mjs` after the bump and update `src/content/opencpn.md` to the figures it prints. It downloads the release's `.tcd`, so it can't run before the GitHub release exists.

slackwater-ios pins it in three places: `tools/package.json` (then `npm install` in `tools/` for its lockfile), the `slackwater-database` package's `version` in `Slackwater.xcodeproj/project.xcproj`, and the app's `Package.resolved`, re-resolved after the project changes. It then regenerates its bundle with `cd tools && npm run build:data`. [slackwater-android](https://github.com/openwatersio/slackwater-android) has no database pin of its own. `upstream.lock.json` copies its station files from a slackwater-ios commit, so Android follows once the iOS bump merges.

## Gotchas

**The repo was renamed.** `openwatersio/tide-database` redirects to `openwatersio/slackwater-database`, so an old clone's `origin` keeps working and `gh` resolves through the redirect without saying so. A local checkout directory named `tide-database` is the same repo.

**Build-time lookups are not an indexing problem.** Every boundary lookup runs while the database builds — the iOS app does none — and over ~11k stations they were measured at 187 ms for water bodies, 268 ms for maritime zones, and ~135 ms to load the GeoJSON. There is nothing there for a spatial index to save, so don't reach for FlatGeobuf or an R-tree. When one of these is slow it is algorithmic: the Baltic chart-datum check took 2–6 s because it had no bounding-box test, and adding one (#214) took it to ~20 ms with a byte-identical `.tcdb`. Look for a missing bbox prefilter first.

**The first build in a checkout is slower.** Classing rotary currents predicts three years for every harmonic record with minor-axis constants, about four minutes of CPU time spread across the machine's threads: 26 s on a 20-core Mac. The build caches each ratio in `tmp/rotary/ratios.json` under a hash of its model inputs, the rule and the engine version, so later builds in the same checkout take seconds, and deleting the file only costs that time again. CI restores the newest saved `tmp/rotary` with `actions/cache` (the branch's own, else main's) before `npm ci` builds, and saves it under a hash of the file when the build changed it, so a CI job predicts only the records missing from that save. See [the database format](docs/database-format.md#rotary-stations).

The coastline audit (`position-audit.ts`, ~3 s) is dominated by 98 onshore stations running ~1,150 spiral probes each. A nearest-segment distance would fix it, but it shifts `metresInland` and every station file's `computed` block would change, so it is left alone deliberately.
