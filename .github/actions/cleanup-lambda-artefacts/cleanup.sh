#!/usr/bin/env bash
set -euo pipefail

oras=${1:?Path to ORAS is required}
retention_days=${RETENTION_DAYS:-30}
dry_run=${DRY_RUN:-true}
if [[ ! "$retention_days" =~ ^[1-9][0-9]{0,3}$ || ! "$dry_run" =~ ^(true|false)$ ]]; then
  echo "RETENTION_DAYS must be a positive integer and DRY_RUN must be true or false." >&2
  exit 1
fi

action_dir=$(dirname "${BASH_SOURCE[0]}")
repo=${GITHUB_REPOSITORY,,}
org=${repo%%/*}
repo_name=${repo#*/}
registry="ghcr.io/$org"
package_api="orgs/$org/packages"
bundle_package="$repo_name-lambda-builds"
source_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY"

echo "Looking up GHCR packages and protected tags for $repo (dry run: $dry_run)." >&2
default_branch=$(gh api "repos/$repo" --jq '.default_branch')
encoded_branch=$(jq -rn --arg ref "$default_branch" '$ref | @uri')
default_commit=$(gh api "repos/$repo/commits/$encoded_branch" --jq '.sha')
if [[ ! "$default_commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Could not resolve the default branch commit for $repo." >&2
  exit 1
fi
release_tags=$(gh api "repos/$repo/releases?per_page=100" --paginate --slurp |
  jq -c '[.[][] | select(.draft == false and .published_at != null) | .tag_name]')
cutoff=$(( $(date -u +%s) - retention_days * 86400 ))
packages=$(gh api "$package_api?package_type=container&per_page=100" --paginate --slurp |
  jq -r --arg repo "$repo" --arg prefix "$repo_name-" '
    .[][]
    | select((.repository.full_name // "" | ascii_downcase) == $repo)
    | .name
    | select(startswith($prefix) and test("^[a-z0-9][a-z0-9_.-]*$"))')
if ! grep -Fxq "$bundle_package" <<< "$packages"; then
  echo "The GHCR bundle package $bundle_package is not linked to $repo or is inaccessible." >&2
  exit 1
fi

printf '%s' "$GH_TOKEN" | "$oras" login ghcr.io -u "$GITHUB_ACTOR" --password-stdin

classify_versions() {
  local package=$1
  echo "Checking versions of $package." >&2
  gh api "$package_api/container/$package/versions?per_page=100" --paginate --slurp |
    jq -ce --arg default_tag "sha-$default_commit" --argjson cutoff "$cutoff" \
      --argjson release_tags "$release_tags" -f "$action_dir/classify-versions.jq"
}

bundle_images() {
  local reference="$registry/$bundle_package@$1"
  local manifest_layer manifest
  manifest_layer=$("$oras" manifest fetch "$reference" | jq -ser '
    select(length == 1) | first
    | select(.artifactType == "application/vnd.nhs-notify.lambda-builds.v1")
    | [.layers[] | select(.annotations["org.opencontainers.image.title"] == "manifest.json")]
    | select(length == 1) | .[0].digest | select(test("^sha256:[0-9a-f]{64}$"))') || return 1
  manifest=$("$oras" blob fetch --output - "$registry/$bundle_package@$manifest_layer") || return 1
  jq -sce --arg prefix "$registry/$repo_name" '
    def valid_image:
      (.key | test("^[a-z0-9]+([-_][a-z0-9]+)*$"))
      and ((.value | split("@")) as [$repository, $digest, $extra]
        | $repository == ($prefix + "-" + .key)
          and $extra == null
          and ($digest | type == "string" and test("^sha256:[0-9a-f]{64}$")));
    select(length == 1) | first | select(.schemaVersion == 1)
    | .images | objects | select(all(to_entries[]; valid_image))' <<< "$manifest"
}

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
plan="$scratch/candidates.tsv"
protected_images="$scratch/protected-images"
: > "$protected_images"

bundle_versions=$(classify_versions "$bundle_package")
jq -r --arg package "$bundle_package" '
  .[] | select(.expire) | [$package, .id, .digest] | @tsv' <<< "$bundle_versions" > "$plan"

retained_bundles=$(jq -r '.[] | select(.expire | not) | .digest' <<< "$bundle_versions")
echo "Reading image references from retained bundles." >&2
while IFS= read -r digest; do
  [[ -n "$digest" ]] || continue
  if ! images=$(bundle_images "$digest"); then
    echo "Could not read the image references for retained bundle $bundle_package@$digest." >&2
    exit 1
  fi
  jq -r '.[]' <<< "$images" >> "$protected_images"
done <<< "$retained_bundles"

while IFS= read -r package; do
  [[ "$package" == "$bundle_package" ]] && continue
  versions=$(classify_versions "$package")
  candidates=$(jq -r '.[] | select(.expire) | [.id, .digest, .commit_tag] | @tsv' <<< "$versions")
  while IFS=$'\t' read -r id digest tag; do
    [[ -n "$id" ]] || continue
    reference="$registry/$package@$digest"
    if grep -Fxq "$reference" "$protected_images"; then
      continue
    fi

    # Repository ownership also covers other packages. Check the labels set by
    # the Lambda publisher before treating a version as one of our images.
    config_digest=$("$oras" manifest fetch "$reference" | jq -r '
      .config.digest // "" | select(test("^sha256:[0-9a-f]{64}$"))')
    [[ -n "$config_digest" ]] || continue
    metadata=$("$oras" blob fetch --output - "$registry/$package@$config_digest")
    if jq -e --arg source "$source_url" --arg commit "${tag#sha-}" '
      .config.Labels["org.opencontainers.image.source"] == $source
      and .config.Labels["org.opencontainers.image.revision"] == $commit' <<< "$metadata" >/dev/null; then
      printf '%s\t%s\t%s\n' "$package" "$id" "$digest" >> "$plan"
    fi
  done <<< "$candidates"
done <<< "$packages"

report() {
  printf '%s\n' "$1"
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  fi
}

count=$(wc -l < "$plan" | tr -d '[:space:]')
report "GHCR retention for $repo: $count version(s) eligible after $retention_days days."
report ""
while IFS=$'\t' read -r package id digest; do
  if [[ "$dry_run" == true ]]; then
    report "- Would delete $package version $id ($digest)"
  else
    gh api --method DELETE "$package_api/container/$package/versions/$id"
    report "- Deleted $package version $id ($digest)"
  fi
done < "$plan"
