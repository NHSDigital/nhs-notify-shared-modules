#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

build_dir=${1:?Bundle build directory is required}
commit=$(git rev-parse HEAD)
tag=${ARTEFACT_TAG:-sha-$commit}
if [[ ! "$tag" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
  echo "Invalid OCI artefact tag: $tag" >&2
  exit 1
fi

oras=$(mise --locked which oras)
registry_repo="ghcr.io/${GITHUB_REPOSITORY,,}"
source_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY"
bundle="$registry_repo-lambda-builds:$tag"
manifest="$build_dir/manifest.json"
scratch=$(mktemp -d "$RUNNER_TEMP/lambda-publish.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

resolve_existing() {
  local reference=$1
  if ! "$oras" resolve --full-reference "$reference" 2>"$scratch/resolve-error"; then
    if ! grep -Eiq 'not found|404' "$scratch/resolve-error"; then
      echo "Could not resolve $reference." >&2
      cat "$scratch/resolve-error" >&2
      return 1
    fi
  fi
}

branch_tag() {
  local branch=${ARTEFACT_BRANCH:-}
  [[ -n "$branch" ]] || return 0

  local prefix version="$tag" version_hash prefix_length
  prefix=$(printf '%s' "$branch" | LC_ALL=C tr '[:upper:]' '[:lower:]' |
    LC_ALL=C sed -E 's/[^a-z0-9]+/-/g; s/^-//; s/-$//')
  prefix=${prefix:-branch}
  if [[ -n "${PR_NUMBER:-}" ]]; then
    prefix="pr-$PR_NUMBER-$prefix"
  fi
  # Reserve space for the branch prefix and keep long version tags unique.
  if (( ${#version} > 123 )); then
    version_hash=$(printf '%s' "$version" | shasum -a 256 | cut -d ' ' -f 1)
    version="${version:0:58}-$version_hash"
  fi
  prefix_length=$((127 - ${#version}))
  printf '%s-%s\n' "${prefix:0:prefix_length}" "$version"
}

tag_published_artefacts() {
  local bundle_ref=$1 published_manifest=$2
  local references reference alias existing
  [[ -n "$discovery_tag" ]] || return 0

  references=$(jq -r --arg bundle "$bundle_ref" '.images[], $bundle' "$published_manifest")
  while IFS= read -r reference; do
    alias="${reference%@*}:$discovery_tag"
    existing=$(resolve_existing "$alias")
    if [[ -z "$existing" ]]; then
      "$oras" tag "$reference" "$discovery_tag"
    elif [[ "$existing" != "$reference" ]]; then
      echo "Discovery tag $alias already points to a different digest." >&2
      return 1
    fi
  done <<< "$references"
}

publish_image() {
  local image=$1
  local reference config_digest image_commit
  reference=$(resolve_existing "$image") || return
  if [[ -z "$reference" ]]; then
    docker push "$image" >&2 || return
    "$oras" resolve --full-reference "$image"
    return
  fi

  config_digest=$("$oras" manifest fetch "$reference" | jq -er '.config.digest') || return
  image_commit=$("$oras" blob fetch --output - "${reference%@*}@$config_digest" |
    jq -er '.config.Labels["org.opencontainers.image.revision"]') || return
  if [[ "$image_commit" != "$commit" ]]; then
    echo "Image tag $image belongs to commit $image_commit. Expected $commit." >&2
    return 1
  fi
  printf '%s\n' "$reference"
}

discovery_tag=$(branch_tag)
printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin

existing_bundle=$(resolve_existing "$bundle")
if [[ -n "$existing_bundle" ]]; then
  "$oras" pull "$existing_bundle" -o "$scratch"
  if ! jq -e --arg commit "$commit" '.commit == $commit' "$scratch/manifest.json" >/dev/null; then
    echo "Artefact tag $tag already points to a different source commit." >&2
    exit 1
  fi
  echo "Using the existing Lambda bundle at $existing_bundle"
  tag_published_artefacts "$existing_bundle" "$scratch/manifest.json"
  exit 0
fi

for dockerfile in lambdas/*/Dockerfile; do
  folder=${dockerfile%/Dockerfile}
  name=${folder##*/}
  image_ref=$(publish_image "$registry_repo-$name:$tag")
  echo "Recording $name image $image_ref"
  jq --arg name "$name" --arg image "$image_ref" '.images[$name] = $image' \
    "$manifest" > "$build_dir/manifest.tmp"
  mv "$build_dir/manifest.tmp" "$manifest"
done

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
if [[ -n "$discovery_tag" ]]; then
  bundle_ref=$("$oras" resolve --full-reference "$bundle")
  tag_published_artefacts "$bundle_ref" manifest.json
fi
