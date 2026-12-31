# Spec: release smoke test

Status: draft, 2026-12-31

## Summary

Release a small addon from GitHub to npm with the generated workflow, then install it on each platform. Keep the addon's repository so that later bloodpact releases can be tested the same way.

## Problem

`test/cli.test.mjs` follows the release steps on one machine, from `bloodpact new` to importing the packed addon. It cannot run GitHub Actions or publish to npm, so these parts are untested for a new addon:

* The build jobs pass their binaries, `index.mjs` and `index.d.mts` to the publish job.
* npm accepts the platform packages and the root package through Trusted Publishing, with provenance.
* npm installs the right platform package, and the addon loads on all three platforms.

`image.blood` releases with this workflow, but it keeps `index.mjs` in Git and has its own `files` and `repository`. It cannot show that the defaults from `bloodpact new` work.

## First run

It needs an npm login, and a new public GitHub repository named `bloodpact-smoke-test` with no files in it.

1. Create the addon with the published CLI, not a local copy:

   ```bash
   npx bloodpact@latest new bloodpact-smoke-test
   cd bloodpact-smoke-test
   npm install
   npx bloodpact build
   npx bloodpact test
   ```

2. Add the remote before `init-ci`, which reads `repository` from it:

   ```bash
   git init -b main
   git remote add origin git@github.com:MylesBorins/bloodpact-smoke-test.git
   npx bloodpact init-ci
   ```

3. Publish the four placeholder packages, then turn on Trusted Publishing for `release.yml` at each link that this prints:

   ```bash
   npx bloodpact bootstrap-npm
   ```

4. Release it:

   ```bash
   git add -A
   git commit -m "initial commit"
   npm version minor
   git push -u origin main --follow-tags
   ```

Do not edit a generated file to make a step pass. If one needs an edit, that is a bug in bloodpact.

## Checks

* The CI and Release workflows pass.
* The root package on npm contains `index.mjs` and `index.d.mts`, and each platform package contains its `.node` file.
* All four packages have the same version and show provenance on npm.
* In an empty directory on macOS arm64, Linux x64 and Linux arm64, this prints `Hello from Blood, npm!`:

  ```bash
  npm init -y
  npm install bloodpact-smoke-test
  node --input-type=module -e 'import { greet } from "bloodpact-smoke-test"; console.log(greet("npm"))'
  ```

## Later runs

Run it again when a bloodpact release changes `new`, `build`, `init-ci`, `prepublish` or the generated workflows. Upgrade the addon as the README describes, run `npx bloodpact init-ci`, and release a new version. The bootstrap is needed only once.

This tests upgrades. To test a change to `bloodpact new`, replace the addon's files with newly generated ones, and keep the package name and a version higher than the last.

## Automating it

After the first run works, add a workflow to `bloodpact-smoke-test` that installs the published package on all three platforms and calls `greet`. Start it by hand, or when the Release workflow finishes.

## Open questions

* Should a bloodpact release start this test by itself? It would need a token that can push to the other repository.
* Should the install check also run on the oldest Linux that we support? The binaries need the glibc of the runner that builds them, so an older system can fail even when the runners pass.
