# Releasing

Releases use **Semantic Versioning** (`vMAJOR.MINOR.PATCH`). The version in
`package.json` is the source of truth and must match the Git tag. Releases are
published from the repository; no npm package is published.

## Checklist

1. Update `version` in `package.json` and the matching entry in
   `CHANGELOG.md`.
2. Run `npm run typecheck && npm run build && npm test`.
3. Merge the change to `main`, then create an annotated tag:

   ```bash
   git switch main
   git pull --ff-only
   git tag -a v1.0.0 -m "RelayDesk v1.0.0"
   git push origin v1.0.0
   ```

4. Confirm the CI workflow passes for the tagged commit. The repository does
   not currently publish container images or create releases automatically;
   publish release notes and container artifacts only when those workflows
   have been configured and verified.
5. Check the tag and release notes on the repository page.

## npm

`package.json` is marked `"private": true`. RelayDesk is an application, not
an npm library. Do not run `npm publish`.

## If a release is wrong

Do not move a published tag. Publish a patch release, or mark the GitHub
Release as a pre-release and document the issue in the changelog. If a tag is
retagged before publication, coordinate any rerun manually.
