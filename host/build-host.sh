#!/bin/sh
# Generate host/host.jsx = (jam libs, BOM-stripped) + textshaper.jsxinc.
# CEP ScriptPath tidak reliable dgn #include → kita konkatenasi jadi satu file.
# Jalankan ulang tiap kali textshaper.jsxinc diubah:  sh host/build-host.sh
cd "$(dirname "$0")" || exit 1
OUT=host.jsx
FILES="jam/jamActions-min.jsxinc jam/jamEngine-min.jsxinc jam/jamHelpers-min.jsxinc jam/jamJSON-min.jsxinc jam/jamText-min.jsxinc jam/jamStyles-min.jsxinc jam/jamUtils-min.jsxinc textshaper.jsxinc"

printf '// GENERATED FILE — jangan edit langsung.\n' > "$OUT"
printf '// Sumber: textshaper.jsxinc + jam/*-min.jsxinc. Regen: sh host/build-host.sh\n' >> "$OUT"
for f in $FILES; do
  printf '\n/* ===== %s ===== */\n' "$f" >> "$OUT"
  perl -0777 -pe 's/^\xEF\xBB\xBF//' "$f" >> "$OUT"
  printf '\n' >> "$OUT"
done
echo "host.jsx generated ($(wc -c < "$OUT") bytes)"
