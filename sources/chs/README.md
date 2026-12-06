# CHS tide station identity

`stations.json` lists CHS tide identities outside the curated ports, with each station's Slackwater ID, name, aliases and position. The release links those identities and the curated CHS records to public station codes from [the reviewed cross-reference](../../metadata/PROVENANCE.md#chs-station-codes). Clients can resolve IWLS requests by the five-digit code.

Ids are the ones Slackwater iOS ships, because devices key fitted models by them.

To refresh from IWLS (about 20 minutes, because every station is probed for predictions):

    npm run import -w sources/chs

A station keeps its id while an IWLS station sits within 200 m of it, or within 10 km and carries exactly its name. A new station gets its public code as `chs/<code>`. Refresh the reviewed cross-reference after importing new stations. A station within 200 m of a tide port this repo owns (a station file with `provider: chs`) is that port's water and is skipped.

A station IWLS stops listing or serving is kept and reported, because one empty probe must not cost a station its id. To remove the reported stations, rerun with `-- --prune`; `npm run stations` then moves them to their stations' `retired_sources`, which keeps their slugs and ids from ever being used again. Check every one first.
