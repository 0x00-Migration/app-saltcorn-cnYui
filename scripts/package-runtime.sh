#!/usr/bin/env bash
# Build the offline Linux payload from upstream release artifacts.
set -euo pipefail
cd "$(dirname "$0")/.."
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
saltcorn=saltcorn/saltcorn@sha256:e045f66a121400edf10d6e17ffb36ce1a2c4782c33b42fc39e15ca7801a0248a
postgres=pgvector/pgvector@sha256:018b4a92e634c3a5715f613dd43497e3d8028ae051be7ba6fd127bcffb0e7957
for service in postgres saltcorn; do
  mkdir -p "$stage/$service"
  docker run --rm -i --platform linux/amd64 --network none --entrypoint bash "${!service}" -s -- "$service" <scripts/export-service.sh | tar -xf - -C "$stage/$service"
done
cp scripts/upstream-listen.cjs "$stage/saltcorn/"
cp third-party/PGVECTOR-LICENSE "$stage/postgres/licenses/"
mkdir -p runtime
archive="$stage/runtime.tar.gz"
tar -C "$stage" --sort=name --mtime=@0 --owner=0 --group=0 -cf - postgres saltcorn | gzip -1n > "$archive"
mv "$archive" runtime/runtime.tar.gz
sha256sum runtime/runtime.tar.gz | cut -d ' ' -f1 > runtime/runtime.sha256
