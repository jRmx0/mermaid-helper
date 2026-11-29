# mermaid-helper

- Plan work in GitHub Issues of `jRmx0/mermaid-helper` (milestone per release). No project board.
- Knowledge (design, how-tos, decisions) lives in `wiki/` in this repo, edited through PRs. Never edit the GitHub wiki.
- The plugin itself lives in `plugins/mermaid-helper/`; repo-level files (README, this file, `wiki/`) are not shipped.
- Current design: `wiki/Design.md`.

## Branches

| Branch | Purpose |
|---|---|
| `release` | Default branch, releases only. The marketplace installs from it. Changes arrive only by PR from `development`; each release is tagged (`v0.1.0`). |
| `development` | Integration branch. All work lands here by PR. |
| `feature/<issue>-<slug>`, `fix/<issue>-<slug>`, `docs/<issue>-<slug>` | One per issue, branched from `development`, deleted after merge. Example: `feature/8-plugin-manifests`. |

- Both `release` and `development` are protected: PR required, no force push, no deletion.
- Open PRs against `development` (pass `--base development`; the default branch is `release`). PR body: `Closes #<issue>`.
- A workflow closes the issues a PR names with `Closes|Fixes|Resolves #N` when it merges into `development` (GitHub itself only does so on `release`).
- Merge: issue branches into `development` with squash; `development` into `release` with a merge commit, then tag.
- Agents may squash-merge a reviewed PR into `development`. Merging into `release` needs the user's explicit OK.
