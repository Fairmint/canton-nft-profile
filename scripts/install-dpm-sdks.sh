#!/usr/bin/env bash
# Install the Daml Package Manager (dpm) and every Daml SDK version named in the packages' daml.yaml files.
#
# Each SDK release tarball is downloaded directly and its SHA-256 is checked against dpm-sdks.sha256 before it is
# extracted or run. Nothing is piped into a shell. A version or platform with no pinned checksum fails the install.
# To pin a new SDK version, add one line per platform to dpm-sdks.sha256 (sha256sum format).
set -euo pipefail

cd "$(dirname "$0")/.."
checksums="$PWD/dpm-sdks.sha256"
download_base="https://artifactregistry.googleapis.com/download/v1/projects/da-images/locations/europe/repositories/public-generic/files"

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *)
    echo "Unsupported operating system: $(uname -s)" >&2
    exit 1
    ;;
esac
case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *)
    echo "Unsupported architecture: $(uname -m)" >&2
    exit 1
    ;;
esac

sha256_of() {
  if command -v sha256sum > /dev/null; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

package_dirs=$(awk '/^packages:/ { p = 1; next } p && /^[[:space:]]*-/ { sub(/^[[:space:]]*-[[:space:]]*/, ""); print; next } p && /^[^[:space:]#]/ { p = 0 }' multi-package.yaml)
sdk_versions=$(for dir in $package_dirs; do awk '/^sdk-version:/ { print $2 }' "$dir/daml.yaml"; done | sort -u)
if [ -z "$sdk_versions" ]; then
  echo "No sdk-version found in the daml.yaml files of multi-package.yaml" >&2
  exit 1
fi

export PATH="$HOME/.dpm/bin:$PATH"
marker_dir="$HOME/.dpm/cache/verified-sdk-installs"
work_dir=$(mktemp -d)
trap 'rm -rf "$work_dir"' EXIT

for version in $sdk_versions; do
  tarball="dpm-${version}-${os}-${arch}.tar.gz"
  expected=$(awk -v file="$tarball" '$2 == file { print $1 }' "$checksums")
  if ! [[ "$expected" =~ ^[0-9a-f]{64}$ ]]; then
    echo "dpm-sdks.sha256 pins no checksum for $tarball" >&2
    exit 1
  fi

  marker="$marker_dir/$tarball"
  if [ -x "$HOME/.dpm/bin/dpm" ] && [ -f "$marker" ] && [ "$(cat "$marker")" = "$expected" ]; then
    echo "Daml SDK $version is already installed and verified; skipping"
    continue
  fi

  echo "Downloading Daml SDK $version ($tarball)..."
  curl -sSLf --retry 3 --retry-delay 5 --output "$work_dir/$tarball" \
    "${download_base}/dpm-sdk:${version}:${tarball}:download?alt=media"
  actual=$(sha256_of "$work_dir/$tarball")
  if [ "$actual" != "$expected" ]; then
    echo "Checksum mismatch for $tarball: expected $expected, got $actual" >&2
    exit 1
  fi

  extracted="$work_dir/extracted-$version"
  mkdir -p "$extracted"
  tar xzf "$work_dir/$tarball" -C "$extracted" --strip-components 1
  "$extracted/bin/dpm" bootstrap "$extracted"
  rm -rf "$extracted" "${work_dir:?}/$tarball"

  mkdir -p "$marker_dir"
  echo "$expected" > "$marker"
  echo "Daml SDK $version installed and verified"
done

if [ -n "${GITHUB_PATH:-}" ]; then
  echo "$HOME/.dpm/bin" >> "$GITHUB_PATH"
fi
