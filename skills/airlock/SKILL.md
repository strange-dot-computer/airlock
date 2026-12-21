---
name: airlock
description: >
  Manage private staging and public repository workflows with Airlock.
  TRIGGER when authoring changes in an Airlock staging repository, promoting
  a staging PR to public, recovering patch drift, or syncing after a public
  merge. SKIP ordinary single-repository development and read-only questions
  unrelated to Airlock repository workflows.
---

# Airlock

## Repository boundaries

Read `.staging/config.json` in staging to identify the repositories,
`defaultPublicDir`, staging-only and public-only paths, transforms, and checks.
Use the configured public checkout (typically `public/<repo>/` under the main
staging checkout).

| Surface | Workflow |
| --- | --- |
| Shared product files | Author in staging and export to public. |
| Changeset files | Author in staging and export with the product change. |
| Staging-only overlay | Merge into staging main. |
| Public checkout | Inspect and publish Airlock's projection. |

Never edit product files directly in the public checkout.

## Author in staging

1. Work on a staging feature branch based on staging main.
2. Make product changes and run the relevant local checks in staging.
3. Add release metadata in `.changeset/*.md` for releasable changes. Use the
   configured `changeset.dir` if the repository specifies one.
4. Commit the changes and prepare the staging PR.

If `changeset.requireFor` is configured, export requires a changed Markdown
changeset directly inside the changeset directory when shared changes match
a required glob. An unchanged, deleted, nested, or README changeset cannot
satisfy the gate.

## Separate overlay and product PRs

Merge staging-only overlay PRs into staging main. Typical overlay paths are:

- `.staging/**`
- `AGENTS.md`
- `.agents/**`
- `.github/workflows/disclosure-gate.yml`

Check the configured `stagingOnly` patterns for repository-specific paths.

Keep product changes in a product PR. Never merge a product PR into staging
main. Promote it to public and use the post-merge sync workflow to bring the
merged product changes back to staging main.

## Promote a product PR

1. From the staging feature branch, run the disclosure check.

   ```sh
   airlock check --target staging
   ```

2. Ensure the public checkout is clean. Export compares the projection with
   public main using the recorded upstream revision.

3. Export the feature branch.

   ```sh
   airlock export --branch <name>
   ```

   Export reuses the staging `HEAD` commit subject by default. Pass
   `--message <subject>` to override the public commit subject.

   Use `--no-changeset` only for genuinely non-releasable changes. If export
   requires a changeset for a releasable change, author it in staging and retry.

4. In the public checkout, inspect the exported diff against public main
   and run the relevant checks. Verify that the projection contains the
   intended product changes and excludes staging-only content.
   Push the exported branch and open the public PR.

5. From the staging feature branch, record the public PR URL.

   ```sh
   airlock track exported --public-pr <url>
   ```

6. Return the public checkout to `main`.

### Recover from a stale upstream revision

If export reports a stale `.staging/upstream-rev`, switch staging to main
(or use its existing main checkout), ensure it is clean, and run:

```sh
airlock sync
```

Rebase the staging feature branch onto the synchronized staging main,
rerun the staging check, and retry export.

## Recover from patch drift

If edits near a hunk in `.staging/patches/*.patch` break export, sync,
or parity, ensure the public checkout represents the intended public
baseline and run from staging:

```sh
airlock patch refresh
```

Review the regenerated patch diff to verify the staging-only changes it
expresses. Retry the failed operation after confirming the patch is correct.

## After the public PR merges

1. From the staging feature branch, record the public merge and close the
   staging PR unmerged.

   ```sh
   airlock track merged --public-pr <url>
   ```

2. Switch staging to main and synchronize the merged public changes.

   ```sh
   airlock sync
   ```

3. Verify that the public checkout is on current main and confirm parity.

   ```sh
   airlock parity
   ```

   If parity reports differences, investigate the projection and patch queue
   before promoting another product PR.
