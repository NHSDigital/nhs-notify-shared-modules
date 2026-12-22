#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/artefacts/lambda-bundle.sh"

: "${ARTEFACT_TAG:?A release tag is required}"
commit=$(git rev-parse HEAD)
release_tag=$(lambda_artefact_tag "$commit")
discovery_tag=$(lambda_discovery_tag main "$release_tag")
oras=$(mise --locked which oras)
source_repo="ghcr.io/${GITHUB_REPOSITORY,,}"
commit_bundle="$source_repo-lambda-builds:sha-$commit"
resolve_error=$(mktemp)
trap 'rm -f -- "$resolve_error"' EXIT

printf '%s' "$GH_TOKEN" | "$oras" login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
bundle=$(resolve_lambda_reference "$oras" "$commit_bundle" "$resolve_error")
if [[ -z "$bundle" ]]; then
  echo "No published Lambda bundle found at $commit_bundle. Complete CI for $commit before releasing." >&2
  exit 1
fi
if ! manifest=$(read_lambda_bundle_manifest "$oras" "$bundle" "$source_repo"); then
  echo "Could not read the Lambda build manifest from $bundle." >&2
  exit 1
fi
if ! jq -e --arg commit "$commit" '.commit == $commit' <<< "$manifest" >/dev/null; then
  echo "Lambda bundle $bundle does not belong to release commit $commit." >&2
  exit 1
fi

# Check all destination tags before writing. Tag the bundle last so CD can use it once the images are tagged.
references=$(jq -r --arg bundle "$bundle" '.images[], $bundle' <<< "$manifest")
pending_references=()
pending_tags=()
while IFS= read -r reference; do
  for tag in "$release_tag" "$discovery_tag"; do
    target="${reference%@*}:$tag"
    existing=$(resolve_lambda_reference "$oras" "$target" "$resolve_error")
    if [[ -z "$existing" ]]; then
      pending_references+=("$reference")
      pending_tags+=("$tag")
    elif [[ "$existing" != "$reference" ]]; then
      echo "Release tag $target already points to $existing. Expected $reference." >&2
      exit 1
    fi
  done
done <<< "$references"

for index in "${!pending_references[@]}"; do
  "$oras" tag "${pending_references[index]}" "${pending_tags[index]}"
done
echo "Release $release_tag uses existing Lambda bundle $bundle."
