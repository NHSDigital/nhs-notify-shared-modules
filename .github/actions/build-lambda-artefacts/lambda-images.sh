#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

command=${1:?Expected build or publish}
commit=$(git rev-parse HEAD)
tag="${ARTEFACT_TAG:-sha-$commit}"
if [[ ! "$tag" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
  echo "Invalid OCI artefact tag: $tag" >&2
  exit 1
fi
source_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY"
registry_repo="ghcr.io/$(printf '%s' "$GITHUB_REPOSITORY" | tr '[:upper:]' '[:lower:]')"

resolve_existing() {
  local reference=$1
  local error_file="$RUNNER_TEMP/resolve-lambda-artefact-error"
  if ! "$oras" resolve --full-reference "$reference" 2>"$error_file"; then
    if ! grep -Eiq 'not found|404' "$error_file"; then
      cat "$error_file" >&2
      return 1
    fi
  fi
}

discovery_tag_for_branch() {
  local branch=${ARTEFACT_BRANCH:-}
  [[ -n "$branch" ]] || return 0

  local prefix version="$tag" version_hash prefix_length
  prefix=$(printf '%s' "$branch" | LC_ALL=C tr '[:upper:]' '[:lower:]' |
    LC_ALL=C sed -E 's/[^a-z0-9]+/-/g; s/^-//; s/-$//')
  prefix=${prefix:-branch}
  if [[ -n "${PR_NUMBER:-}" ]]; then
    prefix="pr-$PR_NUMBER-$prefix"
  fi

  # Leave room for main- if the release tag is near the OCI length limit.
  if (( ${#version} > 123 )); then
    version_hash=$(printf '%s' "$version" | shasum -a 256 | cut -d ' ' -f 1)
    version="${version:0:58}-$version_hash"
  fi
  prefix_length=$((127 - ${#version}))
  printf '%s-%s\n' "${prefix:0:prefix_length}" "$version"
}

add_discovery_tags() {
  local bundle_ref=$1 manifest=$2 references reference existing_tag
  [[ -n "$discovery_tag" ]] || return 0

  references=$(jq -r --arg bundle "$bundle_ref" '.images[], $bundle' "$manifest")
  while IFS= read -r reference; do
    existing_tag=$(resolve_existing "${reference%@*}:$discovery_tag")
    if [[ -z "$existing_tag" ]]; then
      "$oras" tag "$reference" "$discovery_tag"
    elif [[ "$existing_tag" != "$reference" ]]; then
      echo "Discovery tag $discovery_tag already points to a different digest in ${reference%@*}." >&2
      return 1
    fi
  done <<< "$references"
}

case "$command" in
  build)
    dockerfiles=(lambdas/*/Dockerfile)
    if (( ${#dockerfiles[@]} == 0 )); then
      exit 0
    fi

    source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/docker/docker.lib.sh"
    syft_image=$(name=ghcr.io/anchore/syft docker-get-image-version-and-pull)
    grype_image=$(name=ghcr.io/anchore/grype docker-get-image-version-and-pull)
    mkdir -p "$RUNNER_TEMP/grype-db"

    for dockerfile in "${dockerfiles[@]}"; do
      folder=${dockerfile%/Dockerfile}
      name=${folder##*/}
      image="$registry_repo-$name:$tag"
      archive="$RUNNER_TEMP/$name-image.tar"
      sbom="$RUNNER_TEMP/$name-syft.json"

      docker build --platform linux/amd64 --provenance=false --build-arg "BUILD_COMMIT=$commit" \
        --label "org.opencontainers.image.revision=$commit" \
        --label "org.opencontainers.image.source=$source_url" --tag "$image" "$folder"
      docker save "$image" -o "$archive"
      docker run --rm --platform linux/amd64 --volume "$archive:/image.tar:ro" \
        "$syft_image" scan docker-archive:/image.tar --output syft-json > "$sbom"
      rm "$archive"
      docker run --rm --platform linux/amd64 --env GRYPE_DB_CACHE_DIR=/grype-db \
        --volume "$RUNNER_TEMP/grype-db:/grype-db" --volume "$sbom:/sbom.json:ro" \
        "$grype_image" sbom:/sbom.json --only-fixed --fail-on high || {
        scan_status=$?
        # Grype uses exit status 2 when findings reach the severity threshold.
        if [[ "$scan_status" != 2 || "${FAIL_ON_IMAGE_VULNERABILITIES:-true}" != false ]]; then
          exit "$scan_status"
        fi
        echo "::warning::Grype found fixable High or Critical vulnerabilities in $image. Continuing under the dependency scan policy."
      }
    done
    ;;
  publish)
    build_dir=${2:?Build directory is required}
    oras=$(mise which oras)
    bundle="$registry_repo-lambda-builds:$tag"
    discovery_tag=$(discovery_tag_for_branch)
    printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin

    existing=$(resolve_existing "$bundle")
    if [[ -n "$existing" ]]; then
      existing_dir=$(mktemp -d "$RUNNER_TEMP/existing-lambda-build.XXXXXX")
      "$oras" pull "$existing" -o "$existing_dir"
      if ! jq -e --arg commit "$commit" '.commit == $commit' "$existing_dir/manifest.json" >/dev/null; then
        echo "Artefact tag $tag already points to a different source commit." >&2
        exit 1
      fi
      echo "Using the existing Lambda bundle at $existing"
      add_discovery_tags "$existing" "$existing_dir/manifest.json"
      exit 0
    fi

    for dockerfile in lambdas/*/Dockerfile; do
      folder=${dockerfile%/Dockerfile}
      name=${folder##*/}
      image="$registry_repo-$name:$tag"

      image_ref=$(resolve_existing "$image")
      if [[ -z "$image_ref" ]]; then
        docker push "$image"
        image_ref=$("$oras" resolve --full-reference "$image")
      else
        config_digest=$("$oras" manifest fetch "$image_ref" | jq -er '.config.digest')
        image_commit=$("$oras" blob fetch --output - "${image_ref%@*}@$config_digest" |
          jq -er '.config.Labels["org.opencontainers.image.revision"]')
        if [[ "$image_commit" != "$commit" ]]; then
          echo "Image tag $image already points to a different source commit." >&2
          exit 1
        fi
      fi

      jq --arg name "$name" --arg image "$image_ref" '.images[$name] = $image' \
        "$build_dir/manifest.json" > "$build_dir/manifest.tmp"
      mv "$build_dir/manifest.tmp" "$build_dir/manifest.json"
    done

    cd "$build_dir"
    zips=(*.zip)
    if (( ${#zips[@]} == 0 )); then
      echo "No Lambda ZIPs found in $build_dir." >&2
      exit 1
    fi
    "$oras" push --artifact-type application/vnd.nhs-notify.lambda-builds.v1 \
      --annotation "org.opencontainers.image.source=$source_url" \
      "$bundle" manifest.json:application/json "${zips[@]}"
    if [[ -n "$discovery_tag" ]]; then
      bundle_ref=$("$oras" resolve --full-reference "$bundle")
      add_discovery_tags "$bundle_ref" manifest.json
    fi
    ;;
  *)
    echo "Usage: $0 build | publish <build-directory>" >&2
    exit 2
    ;;
esac
