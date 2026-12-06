# Use public CHS codes as Slackwater station keys

Slackwater uses `chs/<five-digit-code>` as the canonical key for CHS-backed tide and current stations. Victoria Harbour is `chs/07120` and Arran Rapids is `chs/08064`. Slackwater-owned records use `slackwater/<code>`. The first is `slackwater/1-malibu` for the derived Malibu Rapids current record. The candidate database has 1,081 distinct target keys, with zero collisions across 12,407 records.

## Approach

Ship the canonical keys with a versioned, one-to-one map from the old keys. The map lets readers resolve saved IDs during the transition and lets apps migrate data without a network request. A coordinated switch without a map would strand saved state on devices that skip a release. A release that only adds the CHS cross-reference lets clients join by code and leaves the name-derived identifiers in operational use.

## Database and consumers

- Rewrite CHS station membership, station-to-station references, live metadata and generated catalogues to use the canonical keys. Preserve published route slugs and redirects. Resolve legacy keys at lookup during the transition and return the canonical record. Keep old CHS fit evidence addressable under its original identifiers so the evidence snapshots still verify.
- Make the public CHS code the join key for IWLS requests. Retain explicit record type for provider selection and route handling. Update the website rule that currently treats a slash in a station ID as evidence that it can predict from bundled data.
- Feed the exact ID map into the Apple apps' existing station-successor resource for favorites, recents, alerts, widgets and links. An identity-only rename uses a zero datum shift for absolute-level alerts. Check Android and any other client that persists station IDs before switching its store.
- Migrate downloaded CHS models and online-current windows by checking and rewriting both the filename and embedded station IDs. Use a filename representation that handles slashes safely, preserve valid models on retry, and support a phone or watch still using the older version. Keep the local migration available for an upgrade from any supported pre-transition version.

## Release and retirement

Verify that old and new lookups resolve the same water, routes survive, and a device can upgrade with saved favorites, threshold alerts, downloaded models and watch pairing intact. Do the same on a fresh install. Release the database and clients with the exact same ID map. Review App Store Connect active devices by version and opt-in rate after the migration release. Those metrics cover active, opted-in devices, so use them to time retirement of runtime aliases and keep the bundled upgrade map for devices returning later.
