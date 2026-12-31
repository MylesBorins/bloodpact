# Spec: prerelease versions

Status: draft, 2026-12-31

## Summary

The generated release workflow publishes a version such as `0.2.0-beta.0` under the npm tag `beta`, so that `npm install` keeps giving people the last stable version.

## Problem

The workflow runs `npm publish` without `--tag`. npm 11 refuses to publish a prerelease version that way, so the release fails after every target has built. npm 10 publishes it as `latest`, and everyone who installs the addon gets the prerelease.

## Author experience

```bash
npm version prerelease --preid beta
git push --follow-tags
```

```bash
npm install my-addon@beta
```

There is nothing to configure.

## Design

* **Choosing the tag.** The tag is the first part of the prerelease: `0.2.0-beta.0` uses `beta`, and `1.0.0-rc.1` uses `rc`. If that part is a number, as in `1.0.0-0`, the tag is `next`, because npm refuses tags that look like versions. Stable versions use `latest`.
* **Where it is set.** `prepublish` writes `publishConfig.tag` into the root and platform `package.json` files, as it already does for `optionalDependencies`. The workflow's `npm publish` commands stay the same, so existing projects need only a newer bloodpact. If the author has set `publishConfig.tag`, `prepublish` keeps it and uses it for the platform packages too.
* **GitHub release.** The workflow passes `--prerelease` to `gh release create` when the version has a prerelease part. Existing projects need to run `init-ci` again to get this.

## To prove first

* `npm publish` uses `publishConfig.tag` for a prerelease version on the npm versions that the workflow can run.

## Tests

* Each kind of version gives the expected tag in the root and platform packages.
* `npm publish --dry-run` accepts a prepared prerelease package.
* The workflow marks only prerelease versions as GitHub prereleases.

## Not included

* Publishing a stable version of an older release line, which also needs a tag other than `latest`.
