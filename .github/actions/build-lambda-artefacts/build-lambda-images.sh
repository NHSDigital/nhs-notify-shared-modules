#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

dockerfiles=(lambdas/*/Dockerfile)
if (( ${#dockerfiles[@]} == 0 )); then
  echo "No Lambda Dockerfiles found."
  exit 0
fi

commit=$(git rev-parse HEAD)
tag=${ARTEFACT_TAG:-sha-$commit}
if [[ ! "$tag" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
  echo "Invalid OCI artefact tag: $tag" >&2
  exit 1
fi
registry_repo="ghcr.io/${GITHUB_REPOSITORY,,}"
source_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/docker/docker.lib.sh"
syft_image=$(name=ghcr.io/anchore/syft docker-get-image-version-and-pull)
grype_image=$(name=ghcr.io/anchore/grype docker-get-image-version-and-pull)
mkdir -p "$RUNNER_TEMP/grype-db"

scan_image() {
  local image=$1 name=$2
  local archive="$RUNNER_TEMP/$name-image.tar"
  local sbom="$RUNNER_TEMP/$name-syft.json"
  local scan_status=0

  echo "Generating SBOM for $image"
  docker save "$image" -o "$archive"
  docker run --rm --platform linux/amd64 --volume "$archive:/image.tar:ro" \
    "$syft_image" scan docker-archive:/image.tar --output syft-json > "$sbom"
  rm "$archive"

  echo "Scanning $image with Grype"
  docker run --rm --platform linux/amd64 --env GRYPE_DB_CACHE_DIR=/grype-db \
    --volume "$RUNNER_TEMP/grype-db:/grype-db" --volume "$sbom:/sbom.json:ro" \
    "$grype_image" sbom:/sbom.json --only-fixed --fail-on high || scan_status=$?

  # Grype returns 2 for findings at or above the threshold.
  if [[ "$scan_status" == 2 && "${FAIL_ON_IMAGE_VULNERABILITIES:-true}" == false ]]; then
    echo "::warning::Grype found fixable High or Critical vulnerabilities in $image. Continuing under the dependency scan policy."
    return 0
  fi
  return "$scan_status"
}

for dockerfile in "${dockerfiles[@]}"; do
  folder=${dockerfile%/Dockerfile}
  name=${folder##*/}
  image="$registry_repo-$name:$tag"
  echo "Building $image"
  docker build --platform linux/amd64 --provenance=false --build-arg "BUILD_COMMIT=$commit" \
    --label "org.opencontainers.image.revision=$commit" \
    --label "org.opencontainers.image.source=$source_url" --tag "$image" "$folder"
  scan_image "$image" "$name"
done
