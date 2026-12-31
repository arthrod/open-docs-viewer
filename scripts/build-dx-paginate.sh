#!/bin/sh
# Rebuilds client/dx-paginate.js: Docxodus's read-only paginator for the browser.
# The page loads it from this site (client/dx-boot.js).
set -eu
cd "$(dirname "$0")/.."
deno bundle --platform browser --minify -o client/dx-paginate.js scripts/dx-paginate.entry.ts
