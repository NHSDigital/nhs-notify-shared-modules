#!/usr/bin/env bash
set -euo pipefail

image_list=${1:?Image inventory path is required}
if [[ ! -f "$image_list" ]]; then
  echo "Lambda image inventory is missing at $image_list. Run the build phase first." >&2
  exit 1
fi
if [[ ! -s "$image_list" ]]; then
  echo "No Lambda container images to scan."
  exit 0
fi

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/docker/docker.lib.sh"
syft_image=$(name=ghcr.io/anchore/syft docker-get-image-version-and-pull)
grype_image=$(name=ghcr.io/anchore/grype docker-get-image-version-and-pull)
mkdir -p "$RUNNER_TEMP/grype-db"

scan_image() {
  local name=$1 image=$2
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

while IFS=$'\t' read -r name image; do
  scan_image "$name" "$image"
done < "$image_list"
