# Publishing omp-orca

## One-time setup

1. Confirm that the TypeScript sources and README can be public. The unscoped
   npm name `omp-orca` is public even if the GitHub repository is private.
   Enable 2FA on the npm account that will own the package.
2. If the package does not exist yet, register it with the first release from
   a clean, reviewed checkout. Run `bun run test` and `npm pack --dry-run --ignore-scripts`,
   inspect the file list, then run `npm login` and `npm publish --access public --ignore-scripts`.
   This publishes the version in `package.json` immediately. Never reuse that version.
3. Merge `.github/workflows/publish.yml` into `main`. Protect `main` and create
   a GitHub tag ruleset for `v*`. Limit creation to release maintainers and
   prevent tag updates and deletions. Anyone who can push a release tag could
   choose a commit with a different workflow.
4. Create the GitHub environment `npm`. Under **Selected branches and tags**,
   add only a **Tag** rule for `v*`. Leave required reviewers off for automatic
   publication. Check that the repository's plan enforces these restrictions.
5. When the next version is ready, add a GitHub Actions trusted publisher in the
   npm package settings. Use owner `chaindead`, repository `omp-orca`, workflow
   filename `publish.yml` and environment `npm`. Allow direct `npm publish`.
   Leave `npm dist-tag` disabled. Set publishing access to **Require two-factor
   authentication and disallow tokens**. No npm secret is needed in GitHub.
6. Publish through the workflow within two days of creating the trust relationship
   or recreate it if it expires.

## Release a stable version

Fetch and review the commit on `origin/main`. Replace the example version with
a new, higher version. Pushing the tag authorizes a public release.

```sh
git fetch origin main
git log -1 origin/main
git tag -a v1.0.1 origin/main -m "Release 1.0.1"
git push origin refs/tags/v1.0.1
```

Only new `vMAJOR.MINOR.PATCH` tags trigger publication. CI checks the commit
is on `main` and runs the tests. A separate job checks out the same commit,
sets the package version from the tag in its own workspace and publishes to
npm with OIDC. No version commit or GitHub Release is required.

[npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) ·
[GitHub tag rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)
