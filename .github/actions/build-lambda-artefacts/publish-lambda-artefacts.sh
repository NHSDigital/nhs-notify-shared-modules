#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob
source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/artefacts/lambda-bundle.sh"

build_dir=${1:?Bundle build directory is required}
commit=$(git rev-parse HEAD)
tag=$(lambda_artefact_tag "$commit")

oras=$(mise --locked which oras)
registry_repo="ghcr.io/${GITHUB_REPOSITORY,,}"
source_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY"
bundle="$registry_repo-lambda-builds:$tag"
manifest_file="$build_dir/manifest.json"
resolve_error=$(mktemp)
trap 'rm -f -- "$resolve_error"' EXIT

publish_image() {
  local image=$1
  local reference image_commit
  reference=$(resolve_lambda_reference "$oras" "$image" "$resolve_error") || return
  if [[ -z "$reference" ]]; then
    docker push "$image" >&2 || return
    "$oras" resolve --full-reference "$image"
    return
  fi

  image_commit=$("$oras" manifest fetch-config "$reference" |
    jq -er '.config.Labels["org.opencontainers.image.revision"]') || return
  if [[ "$image_commit" != "$commit" ]]; then
    echo "Image tag $image belongs to commit $image_commit. Expected $commit." >&2
    return 1
  fi
  printf '%s\n' "$reference"
}

discovery_tag=""
if [[ -n "${ARTEFACT_BRANCH:-}" ]]; then
  discovery_tag=$(lambda_discovery_tag "$ARTEFACT_BRANCH" "$tag" "${PR_NUMBER:-}")
fi
printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin

bundle_ref=$(resolve_lambda_reference "$oras" "$bundle" "$resolve_error")
if [[ -n "$bundle_ref" ]]; then
  if ! manifest=$(read_lambda_bundle_manifest "$oras" "$bundle_ref" "$registry_repo"); then
    echo "Could not read the existing Lambda bundle manifest at $bundle_ref." >&2
    exit 1
  fi
  if ! jq -e --arg commit "$commit" '.commit == $commit' <<< "$manifest" >/dev/null; then
    echo "Artefact tag $tag already points to a different source commit." >&2
    exit 1
  fi
  echo "Using the existing Lambda bundle at $bundle_ref"
else
  manifest=$(cat "$manifest_file")
  for dockerfile in lambdas/*/Dockerfile; do
    folder=${dockerfile%/Dockerfile}
    name=${folder##*/}
    image_ref=$(publish_image "$registry_repo-$name:$tag")
    echo "Recording $name image $image_ref"
    manifest=$(jq --arg name "$name" --arg image "$image_ref" '.images[$name] = $image' <<< "$manifest")
  done
  printf '%s\n' "$manifest" > "$manifest_file"

  cd "$build_dir"
  zips=(*.zip)
  if (( ${#zips[@]} == 0 )); then
    echo "No Lambda ZIPs found in $build_dir." >&2
    exit 1
  fi
  echo "Publishing Lambda bundle $bundle"
  "$oras" push --artifact-type application/vnd.nhs-notify.lambda-builds.v1 \
    --annotation "org.opencontainers.image.source=$source_url" \
    "$bundle" manifest.json:application/json "${zips[@]}"
fi

[[ -n "$discovery_tag" ]] || exit 0
bundle_ref=${bundle_ref:-$("$oras" resolve --full-reference "$bundle")}
references=$(jq -r --arg bundle "$bundle_ref" '.images[], $bundle' <<< "$manifest")
while IFS= read -r reference; do
  alias="${reference%@*}:$discovery_tag"
  existing=$(resolve_lambda_reference "$oras" "$alias" "$resolve_error")
  if [[ -z "$existing" ]]; then
    "$oras" tag "$reference" "$discovery_tag"
  elif [[ "$existing" != "$reference" ]]; then
    echo "Discovery tag $alias already points to a different digest." >&2
    exit 1
  fi
done <<< "$references"
