# Changelog fragments

A module or feature PR does not edit `CHANGELOG.md`, the package version, a version pin or `computed-hashes.json`.
It adds ONE fragment here, named after the module: `packages/cli/changes/<module>.md`.

- Plain text bullets, one change per bullet, starting with `Added:`, `Changed:`, `Fixed:` or `Tidied:`, written for a user.
- No dates and no version numbers: the stop conductor puts the fragments under the release heading in the release PR.
- A bullet names only what a user can see in the release it ships in. A change that stays switched off says so.
