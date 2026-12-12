#!/usr/bin/env bash
# Keeps the Menu Assistant's copy of the category catalog identical to the
# canonical src/lib/menuSections.ts used by the Dish Card.
set -euo pipefail
cd "$(dirname "$0")/.."
cp src/lib/menuSections.ts supabase/functions/menu-assistant/menuSections.ts
if ! diff -q src/lib/menuSections.ts supabase/functions/menu-assistant/menuSections.ts >/dev/null; then
  echo "Sync failed: files differ after copy." >&2
  exit 1
fi
echo "menuSections.ts synced to supabase/functions/menu-assistant/"
