#!/bin/bash

set -euo pipefail

mise_version="v2026.11.9"
case "$(uname -m)" in
  x86_64) arch="x64"; sha256="23ba592fcbc61f057e2b82c1eafd085832712ba0c759b714ca16cd06babca378" ;;
  aarch64 | arm64) arch="arm64"; sha256="cf2900bfb4279f8d8f8a19d5c27bf1bde826b3e742182f3f67511c588498c786" ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac
archive="mise-${mise_version}-linux-${arch}.tar.gz"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT
curl -fsSL --proto '=https' --tlsv1.2 --output "${tmp_dir}/${archive}" \
  "https://github.com/jdx/mise/releases/download/${mise_version}/${archive}"
echo "${sha256}  ${tmp_dir}/${archive}" | sha256sum --check --status
mkdir -p "${HOME}/.local/bin"
tar -xzf "${tmp_dir}/${archive}" -C "${tmp_dir}"
install -m 0755 "${tmp_dir}/mise/bin/mise" "${HOME}/.local/bin/mise"
printf 'eval "$%s"\n' '(~/.local/bin/mise activate zsh)' >> "${HOME}/.zshrc"
export PATH="${HOME}/.local/bin:${HOME}/.local/share/mise/shims:${PATH}"
MISE_TRUSTED_CONFIG_PATHS="$(git rev-parse --show-toplevel)"
export MISE_TRUSTED_CONFIG_PATHS

make config

jekyll --version && cd docs && bundle install

echo 'jekyll setup complete'
