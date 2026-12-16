#!/usr/bin/env bash

lambda_artefact_tag() {
  local tag=${ARTEFACT_TAG:-sha-$1}
  if [[ ! "$tag" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
    echo "Invalid OCI artefact tag: $tag" >&2
    return 1
  fi
  printf '%s\n' "$tag"
}

lambda_branch_prefix() {
  local prefix
  prefix=$(printf '%s' "$1" | LC_ALL=C tr '[:upper:]' '[:lower:]' |
    LC_ALL=C sed -E 's/[^a-z0-9]+/-/g; s/^-//; s/-$//') || return
  printf '%s\n' "${prefix:-branch}"
}

# Read the JSON layer directly. Publishing retries and cleanup only need metadata.
read_lambda_bundle_manifest() {
  local oras=$1 bundle=$2 source_repo=$3
  local layer
  layer=$("$oras" manifest fetch "$bundle" | jq -ser '
    select(length == 1) | first
    | select(.artifactType == "application/vnd.nhs-notify.lambda-builds.v1")
    | [.layers[] | select(.annotations["org.opencontainers.image.title"] == "manifest.json")]
    | select(length == 1) | first | .digest | select(test("^sha256:[0-9a-f]{64}$"))') || return

  "$oras" blob fetch --output - "${bundle%@*}@$layer" | jq -sce --arg source_repo "$source_repo" '
    def valid_image:
      (.key | test("^[a-z0-9]+([-_][a-z0-9]+)*$"))
      and ((.value | split("@")) as [$repository, $digest, $extra]
        | $repository == ($source_repo + "-" + .key)
          and $extra == null
          and ($digest | type == "string" and test("^sha256:[0-9a-f]{64}$")));
    select(length == 1) | first | select(.schemaVersion == 1)
    | select(.images | type == "object" and all(to_entries[]; valid_image))'
}
