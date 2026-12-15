#!/usr/bin/env bash
# Installs the Blender version that the Windows job tests with, and points CatKit at it.
set -euo pipefail

name=blender-4.5.13-linux-x64
sha256=da4e69b06b75b9e642d106496c50e7e240218b411d2f6e18271c1d1d819cef91
archive="${RUNNER_TEMP}/blender.tar.xz"

# What Blender links to and a server lacks.
retry="$(dirname "$0")/retry.sh"
"${retry}" sudo apt-get update -qq
"${retry}" sudo apt-get install -qq --no-install-recommends \
  libgl1 libsm6 libxfixes3 libxi6 libxkbcommon0 libxrender1

# download.blender.org refuses curl from GitHub's machines. These are Blender's mirrors.
for mirror in mirror.clarkson.edu/blender mirrors.ocf.berkeley.edu/blender mirrors.dotsrc.org/blender; do
  if echo "${sha256}  ${archive}" | sha256sum --check --status 2> /dev/null; then break; fi
  curl --fail --silent --show-error --location --retry 3 --max-time 600 --output "${archive}" \
    "https://${mirror}/release/Blender4.5/${name}.tar.xz" || true
done
echo "${sha256}  ${archive}" | sha256sum --check

tar xJf "${archive}" -C "${RUNNER_TEMP}"
blender="${RUNNER_TEMP}/${name}/blender"
"${blender}" --version
echo "CATKIT_BLENDER=${blender}" >> "${GITHUB_ENV}"
