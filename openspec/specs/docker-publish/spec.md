# docker-publish Specification

## Purpose
Automated Docker image build & push for integration branches (`develop`/`main`) and releases, with a tag policy that protects the `latest` tag (only releases update it) and injection-safe handling of branch/release tags.
## Requirements
### Requirement: Publishing needs the switch and an image address

The workflow SHALL push an image only when the repository variable `PUBLISH_ENABLED` is `true` and `images`
in `config/publishing.json` has an entry. The branch and release requirements below apply only then, and
`<image>` stands for the first entry. `scripts/docker-push.sh` does not read the variable.

#### Scenario: The switch is off

- **WHEN** `PUBLISH_ENABLED` is not `true`, and a commit is pushed to `develop` or `main` or a GitHub Release is published
- **THEN** every job of the workflow is skipped

#### Scenario: No image address

- **WHEN** `PUBLISH_ENABLED` is `true` and `images` is empty
- **THEN** the build and merge jobs are skipped, and the workflow does not fail

#### Scenario: Manual start

- **WHEN** the workflow is started by hand, with or without the variable
- **THEN** the image is built for each architecture and never pushed

### Requirement: Branch image auto-publish without `latest`

The system SHALL automatically build and push a multi-arch Docker image to
`<image>` on every push to the `develop` or `main` branch. Each
such image SHALL be tagged only with its moving branch name and SHALL NOT update
the `latest` tag or add any commit-SHA tag.

#### Scenario: Push to develop publishes a branch-tagged image

- **WHEN** a commit is pushed (including via merged PR) to the `develop` branch
- **THEN** a `linux/amd64` + `linux/arm64` image is built from the `Dockerfile`
  `production` target and pushed as `<image>:develop`
- **AND** the `<image>:latest` tag is NOT modified
- **AND** no commit-SHA tag is pushed

#### Scenario: Push to main publishes a branch-tagged image

- **WHEN** a commit is pushed to the `main` branch
- **THEN** a multi-arch image is pushed as `<image>:main`
- **AND** the `latest` tag is NOT modified

### Requirement: Release image auto-publish with `latest`

The system SHALL automatically build and push a multi-arch Docker image when a
GitHub Release is published, tagged with the release version AND updating the
`latest` tag, reusing the existing release tagging logic.

#### Scenario: Publishing a GitHub Release publishes version + latest

- **WHEN** a GitHub Release with tag `vX.Y.Z` is published
- **THEN** the workflow checks out the immutable release tag ref
- **AND** a multi-arch image is pushed as `<image>:vX.Y.Z`
- **AND** the `<image>:latest` tag is updated to the same image

### Requirement: Same-branch build de-duplication

The system SHALL ensure that only the newest commit's image is produced when
multiple pushes to the same branch occur in quick succession, by cancelling any
older in-progress branch build. Release builds SHALL NOT be cancelled.

#### Scenario: Rapid pushes to the same branch cancel the stale build

- **WHEN** a second commit is pushed to `develop` while the previous `develop`
  image build is still running
- **THEN** the older in-progress branch build is cancelled
- **AND** only the newest commit's image is built and pushed

#### Scenario: Release builds always complete

- **WHEN** a release image build is in progress and another workflow event fires
- **THEN** the release build is NOT cancelled and runs to completion

### Requirement: Reuse existing build tooling with opt-in tag control

The Docker publish flow SHALL reuse the repository's `Dockerfile`, multi-arch
build capability, and `scripts/docker-push.sh`. The script SHALL support an
opt-in `--no-latest` mode that omits the `latest` tag, and SHALL not abort its
login guard in a CI environment. Its default (local, no-flag) behavior SHALL
remain unchanged — producing the resolved tag plus `latest`. It SHALL refuse to
push when `config/publishing.json` names no image.

#### Scenario: Script omits latest when --no-latest is passed

- **WHEN** `scripts/docker-push.sh <tag> --no-latest` is invoked
- **THEN** the image is tagged only `<tag>` and the `latest` tag is not pushed

#### Scenario: Script preserves default behavior without the flag

- **WHEN** `scripts/docker-push.sh v1.2.3` is invoked without `--no-latest`
- **THEN** the image is tagged `v1.2.3` AND `latest`, as before

#### Scenario: Login guard does not block CI

- **WHEN** the script runs with `CI=true` (or `--assume-login`) after an external
  `docker login` has authenticated the runner
- **THEN** the interactive "not logged in" guard does not abort the build
- **AND** the push still fails loudly if the credentials are actually invalid
