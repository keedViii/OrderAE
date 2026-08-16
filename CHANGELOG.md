# Changelog

## v1.5.0
- Identical filenames group under their full name and take priority over a shared numbered base, so eleven copies of `IMG_5572` no longer land in a generic `IMG` bucket.

## v1.4.0
- Strip file extensions before reading the index. `0628.mp4` was being parsed as base `0628.mp` with index `4`, which gave single files their own folders and left `.mov` files ungrouped entirely.
- Duplicate imports group on their own, with no index needed.

## v1.3.0
- A lone numbered item stays put. The folder is created on the run after a sibling appears.

## v1.2.0
- Bracketed indices, so `0704 (1)` and `images [3]` are read as numbered.
- Items join an existing folder regardless of the group-size threshold, so re-runs absorb new imports.

## v1.1.0
- Rescan items inside the script's own category folders, leaving other folders untouched.
- An unnumbered item joins its numbered set, so `graph` files with `graph 2`.
- Audio detected by media properties when the extension is unknown.

## v1.0.0
- Initial release.
