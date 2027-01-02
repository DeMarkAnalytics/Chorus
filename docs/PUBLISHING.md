# Addresses, names and publishing

## One file for addresses and package names

`config/publishing.json` holds every address and package name of ours. Code and build jobs read it.
Texts cannot, so a command writes the values into them.

| Key | Meaning | Used for |
|---|---|---|
| `repository` | Where the source is, as `owner/name` | Source code link in the app, `package.json` files, security policy, `gh` commands in the contributor skills, image label, Kubernetes guide |
| `defaultBranch` | The branch that pull requests go to | Links to the docs, contributor notes |
| `installSource` | What `npm install -g` gets. `{version}` stands for the version in `package.json` | Every install step |
| `pluginSource` | Where the apps get the plugin catalogs, and Hermes its plugin | `chorus agents add`, plugin install steps |
| `packages` | npm names of the CLI and the OpenClaw, dsh and Pi plugins. The plugin names need a scope (`@…/`) | Setup commands, release job, `package.json` files |
| `images` | Address of our container image on Docker Hub, as a list of which the first is used. Empty means that we publish none | Image job, `scripts/docker-push.sh` |
| `chart` | Address of our Helm chart on `ghcr.io`, without `oci://` | Chart jobs, Kubernetes guide |

`repository`, `installSource` and `pluginSource` are separate on purpose. The source can move while people
still install from the old place.

To change a value:

1. Edit `config/publishing.json`. For a new `repository`, also change `links.sourceCode` in
   `public/brand/identity.json`, the address that people see in the app.
2. Run `pnpm publishing:fill` before you commit. It finds the old values in the committed file, and changes skills,
   READMEs, guides, `package.json` files and install scripts. To correct a value that you have filled but not
   committed, first restore the filled files with `git checkout`, but not `config/publishing.json`.
3. Read the difference, and run the tests. `pnpm publishing:check` only reports.

A test fails when a text differs from the file, or when one of our addresses is in a place that the command does
not know. For a new kind of place, add a rule to `scripts/publishing/fill.mjs`. Old records keep their addresses:
the changelog, blog posts, finished specs, and links to a pull request or commit. The website in
`packages/landing` belongs to upstream and is left out too. The plugin manifests (`plugin.json`) still name
upstream.

The branch lists in `test.yml`, `local-deployment.yml` and `helm-chart-publish.yml` hold `main` and today's default
branch. Add any other name there by hand. A test fails until then.

The tests of the CLI, of the install guide and of the Pi and dsh packages state the package names that they expect,
so a rename of a package changes them too.

When `installSource` becomes a package name, two texts need new words by hand: the link to the releases page in
the READMEs, and the messages of `chorus upgrade`. `src/__tests__/fork-install-sources.test.ts` expects a GitHub
release file until then.

The Docker and Helm files install upstream's image, `chorusaidlc/chorus-app`. That is not an address of ours,
so it is not in the file.

## The off switch

No GitHub job publishes anything unless the repository variable `PUBLISH_ENABLED` is `true` (Settings → Secrets and
variables → Actions → Variables). Without it, GitHub skips these jobs:

| Workflow | Job | Starts on |
|---|---|---|
| `publish-npm.yml` | `publish` | a published release |
| `docker-publish.yml` | `addresses`, `build` and `merge` | a published release, or a push to `develop` or `main` |
| `helm-chart-publish.yml` | `publish` | a change of the chart, its workflows or `config/publishing.json` on the default branch, or a manual start |

- One variable switches all three on. The image jobs are also skipped while `images` is empty. The npm job accepts only
  tags like `v1.2.3`, so it fails for a release such as `v0.25.0-demark.9`.
- The first upload to a new chart address needs a manual start with `first`.
- `scripts/docker-push.sh`, `scripts/npm-publish.sh`, `packages/openclaw-plugin/bin/publish.sh` and
  `deploy/helm/publish.sh` can also run on your own machine with your own sign-in. They do not read the variable.
- GitHub runs the workflow file of the branch or tag that starts it. A branch from before this switch does not have it.
- A manual start of `docker-publish.yml` works without the variable. It builds the image and never pushes it.
- A manual start of `publish-npm.yml` takes a version. It publishes nothing yet, with or without the variable.
