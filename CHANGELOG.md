# @strange.computer/airlock

## 0.2.0

### Minor Changes

- 632bfa4: Replay public commits as individual staging projections during sync, preserving authors and rewriting PR references.

## 0.1.1

### Patch Changes

- 4146219: Reuse the staging `HEAD` commit subject during `airlock export` instead of generating `"Export staging <branch>"`, add `--message` to override the exported commit message, and check exported commit messages against public disclosure patterns.

## 0.1.0

### Minor Changes

- Initial release of `@strange.computer/airlock`: declarative staging-to-public sync, reversible `replace` rules, `.staging/patches/*.patch` queue with `patch refresh`, disclosure gating, optional `changeset` export gate, GitHub PR tracking, and bundled `skills/airlock/SKILL.md`.
