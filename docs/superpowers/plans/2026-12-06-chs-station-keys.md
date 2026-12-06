# CHS station keys implementation plan

The [approved design](../specs/2026-12-06-chs-station-keys-design.md) preserves station routes and saved user data while making CHS codes the canonical station keys.

## Database

- [x] Test that the legacy and canonical Victoria lookups return the same release record with CHS live metadata, the route contains the canonical ID, and Malibu's derived reference is canonical.
- [x] Apply the verified key map to the release records, route membership and station references. Address historical evidence by its original ID.
- [x] Publish the old key as migration metadata and support its lookup from TypeScript, Swift and Kotlin. Verify round trips, older files and the generated release.

## Consumers

- [x] Use the published key map for saved stations, alerts and widgets. Verify model migration and mixed-version watch behavior.
- [x] Route CHS website records by explicit source type and use the public code for IWLS.
- [ ] Verify the database and consumers together before rollout. Keep the bundled old-to-new mapping for skipped-version upgrades.
