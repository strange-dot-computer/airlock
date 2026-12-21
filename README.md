# Airlock

Airlock maintains a private staging repository and a public open-source repository. Define which files belong to each repository and how shared files differ, then synchronize and export changes with disclosure checks before publication.

## Getting started

Install Airlock with Node.js 22 or later (or run the compiled CLI with Bun). Git is required for repository operations, and the GitHub CLI is required for PR tracking.

```sh
pnpm add -D @strange-dot-computer/airlock
pnpm exec airlock init
```

Edit `.staging/config.json` to identify the repositories, their local checkout paths, staging-only and public-only files, reversible transforms, and disclosure rules. Keep the configuration and patches in staging. Clone the public repository into the configured `defaultPublicDir`, relative to the main staging checkout.

The init command also installs the [Airlock agent skill](skills/airlock/SKILL.md) into `.agents/skills/airlock/`. To install the skill separately, run `npx skills add strange-dot-computer/airlock`.

## Workflow

| Command | Purpose |
| --- | --- |
| `airlock sync` | Import public main into staging main and record its revision. |
| `airlock check --target staging` | Check shared staging content for disclosure violations. |
| `airlock export --branch feature/example` | Create a local public branch from public main with transformed staging changes. |
| `airlock snapshot /tmp/public-preview` | Write and validate a standalone public projection. |
| `airlock parity` | Compare shared public files with the staging projection. |
| `airlock patch refresh` | Regenerate existing patches against the current public baseline. |
| `airlock track exported --public-pr URL` | Record the public PR in the staging PR body. |
| `airlock track merged --public-pr URL` | Update the marker and close the staging PR. |

Export checks the recorded public revision before creating a branch. Sync again when public main advances. Export commits locally so you can inspect the result before pushing it.

## Configuration

`stagingOnly` and `publicOnly` accept repository-relative paths and glob patterns such as `internal/**` and `**/*.secret`. `transforms.replace` contains exact string swaps, with required matches by default. Patches in `.staging/patches` express public-to-staging changes in filename order. Export reverses patches before reversing replacements.

To require release metadata for selected product changes, add the optional `changeset` setting to `.staging/config.json`.

```json
"changeset": {
  "dir": ".changeset",
  "requireFor": ["src/**"]
}
```

`dir` defaults to `.changeset`. If the exported diff matches any of the nonempty `requireFor` globs, export requires a new or modified Markdown changeset directly in that directory, excluding README.md. Author changesets in staging. For a genuinely non-releasable change, use `airlock export --branch feature/example --no-changeset`.

Configure `disclosure` with required files, license text, binary extensions, forbidden regular expressions, public-only forbidden expressions, per-file pattern overrides, and optional shell checks. `airlock check --target public --root PATH --config ABSOLUTE_CONFIG_PATH --skip-git` checks an independent public directory. Disclosure checks operate on the current file contents, so review the exported diff before publishing.

## Library

```ts
import { loadConfig, check, snapshot } from '@strange-dot-computer/airlock';

const config = loadConfig(process.cwd());
const violations = check({ root: process.cwd(), config, target: 'staging' });
if (violations.length === 0) snapshot('/tmp/public-preview');
```

The library exports configuration validation, glob matching, disclosure checks, transforms, and repository operations. Airlock has zero runtime npm dependencies.
