#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob
source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/artefacts/lambda-bundle.sh"

image_list=${1:?Image inventory path is required}
: > "$image_list"

dockerfiles=(lambdas/*/docker/Dockerfile)
if (( ${#dockerfiles[@]} == 0 )); then
  echo "No Lambda Dockerfiles found."
  exit 0
fi

commit=$(git rev-parse HEAD)
tag=$(lambda_artefact_tag "$commit")
registry_repo="ghcr.io/${GITHUB_REPOSITORY,,}"
source_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY"

for dockerfile in "${dockerfiles[@]}"; do
  folder=${dockerfile%/docker/Dockerfile}
  name=${folder##*/}
  image="$registry_repo-$name:$tag"
  echo "Building $image"
  docker build --platform linux/amd64 --provenance=false --build-arg "BUILD_COMMIT=$commit" \
    --label "org.opencontainers.image.revision=$commit" \
    --label "org.opencontainers.image.source=$source_url" --tag "$image" \
    --file "$dockerfile" "$folder"
  printf '%s\t%s\n' "$name" "$image" >> "$image_list"
done
