---
layout: default
title: Check SDLC red lines
parent: GitHub Actions
grand_parent: Home
nav_order: 18
---

## Check SDLC red lines

Checks a repository against the 8 NHS England [SDLC engineering red lines](https://nhs.sharepoint.com/sites/X26_EngineeringCOE/SitePages/Red-lines.aspx), writes a JSON evidence report and can keep a compliance badge table in the README up to date.

### Description

The action collects evidence from the GitHub API and SonarCloud. It reports each red line as one of:

| Result | Meaning |
| ------ | ------- |
| `pass` | Automated evidence shows the red line is met |
| `fail` | Automated evidence shows the red line is not met |
| `no evidence` | The data could not be collected (for example a 403 or a missing SonarCloud key). This is never treated as a pass |
| `n/a` | Not applicable, either from the evidence or a reason recorded in the config file |
| `needs review` | The red line cannot be checked automatically and has no reviewed assessment |
| `compliant (reviewed)`, `non-compliant (reviewed)`, `clarity needed` | A reviewed assessment from the config file, used only where automation cannot decide |
| `review stale` | The reviewed assessment is older than `assessment_max_age_days` |

A reviewed assessment never overrides an automated `pass` or `fail`.

| Red line | What is checked |
| -------- | --------------- |
| SDLC-1: NHS GitHub enterprise and secure repository configuration | Organisation is allowed; default branch rules require pull request approval, code owner review, dismissal of stale approvals, signed commits and up-to-date status checks; `CODEOWNERS` and `SECURITY.md` exist; Dependabot alerts are on; forking is off for non-public repositories; private vulnerability reporting is on for public repositories |
| SDLC-2: SonarCloud quality gate and over 50% coverage | The default branch quality gate passes and includes the Sonar way conditions (new code coverage, duplication, security hotspots reviewed and new issues), and overall coverage is over 50% |
| SDLC-3: Production deployed at least once a quarter | Every GitHub environment matching `production_environment_pattern` had a successful deployment in the last 92 days |
| SDLC-4: Automated production deployments | Every production deployment in the last 92 days was made by a GitHub App (for example GitHub Actions) rather than a person |
| SDLC-5: Built daily and deployed at least every two weeks | Only when the default branch had commits in the last 14 days: a successful default branch build on each of the last 7 days, and a successful production deployment in the last 14 days |
| SDLC-6: Architect for flow | Needs a reviewed assessment |
| SDLC-7: Vulnerability management | No open critical or high Dependabot or code scanning alerts older than `vulnerability_sla_days` |
| SDLC-8: Private by default | Private repositories pass; internal or public repositories need a `visibility_justification` (internal without one needs review, public without one fails) |

The default vulnerability SLAs (14 days for critical, 30 days for high) should be confirmed against the NHS England vulnerability and patch management standard and changed in the config file if needed.

### Prerequisites

The calling workflow must install Node.js and pnpm before it runs this action.

The token needs these workflow permissions: `contents: read`, `actions: read`, `deployments: read` and `security-events: read`. Add `contents: write` and `pull-requests: write` when `create-pull-request` is `true`.

The default `GITHUB_TOKEN` cannot read some settings, such as Dependabot alerts and private vulnerability reporting. These are reported as `no evidence`. For complete evidence, pass a GitHub App or fine-grained token with read access to administration, Dependabot alerts and code scanning alerts as `github-token`.

### Inputs

| Input | Required | Default | Description |
| ----- | -------- | ------- | ----------- |
| `github-token` | No | `github.token` | Token used to read repository settings and evidence |
| `sonar-token` | No | | SonarCloud token, needed for private SonarCloud projects |
| `sonar-project-key` | No | | SonarCloud project key; overrides `sonar_project_key` in the config file |
| `config-path` | No | `.github/red-lines.yaml` | Config file, relative to the workspace. Defaults apply if it does not exist |
| `readme-path` | No | `README.md` | README to update, relative to the workspace |
| `update-readme` | No | `false` | Write the compliance block into the README |
| `create-pull-request` | No | `false` | Raise or update a pull request on branch `automation/sdlc-red-lines` when the README changes |
| `fail-on-non-compliance` | No | `false` | Fail the step when any red line fails or is assessed as non-compliant |

### Outputs

| Output | Description |
| ------ | ----------- |
| `met` | Number of red lines met (pass, reviewed compliant or not applicable) |
| `total` | Number of red lines evaluated |
| `report` | Path to the JSON evidence report |

### Configuration

All settings are optional. Unknown keys are rejected so typos are caught.

```yaml
# Organisations that count as the NHS GitHub enterprise (SDLC-1)
allowed_organisations: [NHSDigital]

# Set to false for libraries and tooling with no production environment (SDLC-3, SDLC-4, SDLC-5)
deploys_to_production: true
# Regular expression for production GitHub environment names
production_environment_pattern: "(^|-)prod(uction)?$"
# Production environments to skip, with the reason in a comment
ignored_environments: []

# SonarCloud project key (SDLC-2)
sonar_project_key: NHSDigital_example

# Workflow files that count as a daily build (SDLC-5). Empty means any successful push, schedule, workflow_dispatch or merge_group run
build_workflows: []

# Days an open alert can stay unfixed (SDLC-7)
vulnerability_sla_days:
  critical: 14
  high: 30

# Why the repository is internal or public rather than private (SDLC-8)
visibility_justification: Shared across NHS England teams

# Reviewed assessments are used only where automation cannot decide
assessment_max_age_days: 183
assessments:
  SDLC-6:
    status: Compliant # Compliant, NonCompliant, NotApplicable or MoreClarityNeeded
    assessed_by: Jane Smith
    assessed_on: 2026-01-15
    evidence: https://example.com/link-to-review
    notes: Optional notes

# Red lines that do not apply, with the reason
not_applicable:
  SDLC-2: Repository contains no application code
```

### Usage

```yaml
name: SDLC red lines

on:
  schedule:
    - cron: "0 6 * * 1"
  workflow_dispatch:

permissions:
  actions: read
  contents: write
  deployments: read
  pull-requests: write
  security-events: read

jobs:
  check-red-lines:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@<sha> # v7

      - uses: jdx/mise-action@<sha> # Installs Node.js and pnpm from mise.toml

      - name: Check SDLC red lines
        id: red-lines
        uses: NHSDigital/nhs-notify-shared-modules/.github/actions/check-red-lines@<release>
        with:
          sonar-token: ${{ secrets.SONAR_TOKEN }}
          sonar-project-key: ${{ vars.SONAR_PROJECT_KEY }}
          update-readme: "true"
          create-pull-request: "true"

      - uses: actions/upload-artifact@<sha> # v7
        with:
          name: sdlc-red-lines
          path: ${{ steps.red-lines.outputs.report }}
```

### Behaviour

- The job summary lists every sub-check behind each red line.
- The JSON report (`schemaVersion` 1) holds the automated evidence and any reviewed assessment as separate fields, so it can be collected for central red line reporting.
- With `update-readme`, the action replaces the block between `<!-- red-lines:start -->` and `<!-- red-lines:end -->`. If the markers are missing, it inserts the block after the README title and its badges. The block avoids dates so that it only changes when a result changes.
- The pull request step is skipped when running locally with [`act`](https://github.com/nektos/act).
