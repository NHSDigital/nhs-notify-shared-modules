#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

zip_directory=${1:?Directory of prebuilt Lambda ZIPs is required}
bundle_dir=${2:?Bundle output directory is required}
commit=$(git rev-parse HEAD)
zips=("$zip_directory"/*.zip)
if (( ${#zips[@]} == 0 )); then
  echo "No Lambda ZIPs found in $zip_directory." >&2
  exit 1
fi

checksums=$(mktemp)
trap 'rm -f -- "$checksums"' EXIT
mkdir -p "$bundle_dir"
for archive in "${zips[@]}"; do
  name=${archive##*/}
  if [[ ! "$name" =~ ^[a-z0-9]+([-_][a-z0-9]+)*[.]zip$ || ! -f "$archive" || ! -s "$archive" ]]; then
    echo "Invalid Lambda ZIP: $archive" >&2
    exit 1
  fi

  cp "$archive" "$bundle_dir/$name"
  checksum=$(shasum -a 256 < "$bundle_dir/$name")
  printf '%s\t%s\n' "$name" "${checksum%% *}" >> "$checksums"
done

jq -Rn --arg commit "$commit" '
  [inputs | split("\t") | {key: .[0], value: .[1]}]
  | {schemaVersion: 1, commit: $commit, checksums: from_entries, images: {}}
' < "$checksums" > "$bundle_dir/manifest.json"
