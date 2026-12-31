#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob
source "$(dirname "${BASH_SOURCE[0]}")/../lib/lambda-bundle.sh"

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
  LAMBDA_IMAGE_URI="$image" LAMBDA_IMAGE_REVISION="$commit" LAMBDA_IMAGE_SOURCE="$source_url" \
    pnpm --dir "$folder" run build:container
  revision=$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image")
  image_source=$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.source" }}' "$image")
  platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")
  if [[ "$revision" != "$commit" || "$image_source" != "$source_url" || "$platform" != linux/amd64 ]]; then
    echo "Image $image must have revision $commit, source $source_url and platform linux/amd64." >&2
    exit 1
  fi
  printf '%s\t%s\n' "$name" "$image" >> "$image_list"
done
