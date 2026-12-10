#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob dotglob
export LC_ALL=C TZ=UTC
unset ZIPOPT

source_dir=${1:?Source repository directory is required}
bundle_dir=${2:?Bundle output directory is required}
commit=$(git -C "$source_dir" rev-parse HEAD)

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
checksums="$scratch/checksums"
touch "$checksums"
mkdir -p "$bundle_dir"

package_lambda() {
  local workspace=$1
  local name=${workspace##*/}
  if [[ ! "$name" =~ ^[a-z0-9]+([-_][a-z0-9]+)*$ ]]; then
    echo "Unsupported Lambda folder name: $name" >&2
    return 1
  fi

  local dist="$workspace/dist"
  local staging="$scratch/payloads/$name"
  local archive="$scratch/$name.zip"
  local build_files="$scratch/build-files"
  local zip_entries="$scratch/zip-entries"
  local file target checksum
  if [[ ! -d "$dist" ]]; then
    echo "$dist contains no build outputs. Run the Lambda build first." >&2
    return 1
  fi

  echo "Packaging $name from $dist"
  mkdir -p "$staging"
  : > "$zip_entries"
  (
    cd "$dist"
    find . \( -type f -o -type l \) -print0 | sort -z > "$build_files"
    while IFS= read -r -d '' file; do
      [[ "$file" != "./$name.zip" && -f "$file" ]] || continue
      target="$staging/${file#./}"
      mkdir -p "${target%/*}"
      cp -pL "$file" "$target"
      # Use regular files with normalized permissions and the earliest ZIP timestamp.
      chmod a=rX,u+w "$target"
      touch -t 198001010000 "$target"
      printf '%s\0' "$file" >> "$zip_entries"
    done < "$build_files"
  )

  (
    cd "$staging"
    if [[ ! -s "$zip_entries" ]]; then
      echo "$dist contains no build outputs. Run the Lambda build first." >&2
      exit 1
    fi
    LC_ALL=C.UTF-8 xargs -0 zip -q -X -D -nw "$archive" < "$zip_entries"
  )

  cp "$archive" "$dist/$name.zip"
  cp "$archive" "$bundle_dir/$name.zip"
  checksum=$(shasum -a 256 < "$archive")
  printf '%s\t%s\n' "$name.zip" "${checksum%% *}" >> "$checksums"
}

for workspace in "$source_dir"/lambdas/*; do
  [[ -f "$workspace/package.json" ]] || continue
  builds_archive=$(jq -r '(.scripts // {}) | has("build:archive")' "$workspace/package.json")
  if [[ "$builds_archive" == true ]]; then
    package_lambda "$workspace"
  fi
done

if [[ ! -s "$checksums" ]]; then
  echo "No Lambda workspaces declare build:archive." >&2
  exit 1
fi

jq -Rn --arg commit "$commit" '
  [inputs | split("\t") | {key: .[0], value: .[1]}]
  | {schemaVersion: 1, commit: $commit, checksums: from_entries, images: {}}
' < "$checksums" > "$bundle_dir/manifest.json"
