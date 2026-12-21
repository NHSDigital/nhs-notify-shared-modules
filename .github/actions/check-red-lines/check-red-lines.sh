#!/bin/bash

set -euo pipefail

function main() {
  if [[ -z "${TOOL_DIR:-}" ]]; then
    echo "ERROR: TOOL_DIR is not set" >&2
    exit 1
  fi

  if [[ ! -d "${TOOL_DIR}" ]]; then
    echo "ERROR: Tool directory does not exist: ${TOOL_DIR}" >&2
    exit 1
  fi

  local workspace="${GITHUB_WORKSPACE:-$(pwd)}"
  local output="${RUNNER_TEMP:-${workspace}/.tmp}/red-lines/red-lines.json"

  local args=(
    "--config" "${workspace}/${CONFIG_PATH:-.github/red-lines.yaml}"
    "--readme" "${workspace}/${README_PATH:-README.md}"
    "--output" "${output}"
  )

  if [[ -n "${GITHUB_SERVER_URL:-}" && -n "${GITHUB_REPOSITORY:-}" ]]; then
    if [[ -n "${GITHUB_RUN_ID:-}" ]]; then
      args+=("--run-url" "${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}")
    fi
    # GITHUB_WORKFLOW_REF looks like owner/repo/.github/workflows/file.yaml@refs/heads/main
    if [[ "${GITHUB_WORKFLOW_REF:-}" == */.github/workflows/* ]]; then
      local workflow_file="${GITHUB_WORKFLOW_REF##*/.github/workflows/}"
      args+=("--workflow-url" "${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/workflows/${workflow_file%@*}")
    fi
  fi

  if [[ -n "${SONAR_PROJECT_KEY:-}" ]]; then
    args+=("--sonar-project-key" "${SONAR_PROJECT_KEY}")
  fi

  if [[ "${UPDATE_README:-false}" == "true" ]]; then
    args+=("--update-readme")
  fi

  if [[ "${FAIL_ON_NON_COMPLIANCE:-false}" == "true" ]]; then
    args+=("--fail-on-non-compliance")
  fi

  echo "Installing check-red-lines dependencies..."
  (cd "${TOOL_DIR}" && pnpm install --frozen-lockfile --filter check-red-lines)

  echo "Running check-red-lines..."
  (cd "${TOOL_DIR}" && pnpm run check "${args[@]}")
}

main "$@"
