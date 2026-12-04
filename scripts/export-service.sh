#!/usr/bin/env bash
set -euo pipefail
cd /
out=$(mktemp -d)
mkdir -p "$out"/{lib,bin,licenses}
case "$1" in
  postgres)
    mkdir -p "$out/usr/lib/postgresql/16" "$out/usr/share/postgresql"
    cp -a /usr/lib/postgresql/16/{bin,lib} "$out/usr/lib/postgresql/16/"
    rm -rf "$out/usr/lib/postgresql/16/lib/bitcode"
    cp -a /usr/share/postgresql/16 "$out/usr/share/postgresql/"
    cp -L /usr/share/postgresql/16/postgresql.conf.sample "$out/usr/share/postgresql/postgresql.conf.sample"
    cp -a /usr/share/postgresql-common "$out/usr/share/" || true
    ;;
  saltcorn)
    cp -a /usr/local/lib/node_modules/@saltcorn/cli "$out/app"
    # The plugin installer resolves its owning CLI by package name.
    ln -s ../.. "$out/app/node_modules/@saltcorn/cli"
    cp /usr/local/bin/node "$out/bin/"
    cp /usr/local/LICENSE "$out/licenses/node" 2>/dev/null || true
    ;;
esac
# Collect the shared libraries for the shipped programs and native extensions.
# The host supplies glibc and its loader as a matched pair.
find "$out" -type f \( -name '*.so' -o -name '*.node' -o -perm /111 \) -print0 |
  xargs -0 -r -n 64 ldd 2>/dev/null | awk '/=> \/.* \(/ {print $3}' | sort -u > /tmp/libs || true
while IFS= read -r lib; do
  case "${lib##*/}" in libc.so.*|libpthread.so.*|libdl.so.*|libm.so.*|librt.so.*|libresolv.so.*|libutil.so.*|libreadline.so.*|libtinfo.so.*|ld-linux*) continue ;; esac
  cp -L "$lib" "$out/lib/"
done </tmp/libs
find /usr/share/doc -name copyright -type f | while read -r license; do
  cp "$license" "$out/licenses/$(basename "$(dirname "$license")").copyright"
done
tar -C "$out" -cf - .
