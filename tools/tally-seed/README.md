# tally-seed

Generate large, diverse TallyPrime company data via **Import XML**, then record **Export** fixtures for the NELA connector.

**Does not** belong in the desktop app. Product connector stays Export-only.

## Quick start

```bash
cd tools/tally-seed
python3 -m tally_seed generate --scenario msme-trading-gst --scale large --out ./out
python3 -m tally_seed verify --dir ./out
# Live TallyPrime (HTTP on :9000), company must be allowlisted:
python3 -m tally_seed push --host 127.0.0.1 --port 9000 --company "NELA Seed Co" --dir ./out
python3 -m tally_seed record-exports --host 127.0.0.1 --port 9000 --company "NELA Seed Co" \
  --out ../../genhat-desktop/src-tauri/src/connectors/tally/fixtures/export
# Without Tally (synthetic Export fixtures for CI):
python3 -m tally_seed generate-fixtures --scenario msme-trading-gst --scale medium \
  --out ../../genhat-desktop/src-tauri/src/connectors/tally/fixtures/export
```

Allowlisted companies: `NELA Seed Co`, `NELA Seed GST`, `NELA Seed Test`.

See `.cursor/skills/tally-xml-api/SKILL.md` for the full XML map.
