# Sankara Election System v13 - Release Verification

## Architecture

- Base: v10 reliable local SQLite architecture
- Platform: Windows 10/11
- Runtime: Node.js 22 LTS or 24 LTS
- Database: central SQLite WAL database on server SSD
- Network: isolated local LAN; dedicated Wi-Fi supported
- Minimum tested booths: 8

## Full load verification

- Completed ballots: 5,000
- Recorded choices: 40,000
- NOTA choices: 3,080
- Simultaneous booth workers: 8
- Test duration: 171.45 seconds
- Sustained rate: 29.16 ballots/second
- 95th percentile request latency: 51.89 ms
- Incomplete ballots: 0
- Duplicate posting choices: 0
- Duplicate request IDs: 0
- Foreign-key errors: 0
- SQLite integrity: OK
- Full result reconciliation: PASSED

## Recovery verification

- Server interruption during an active ballot: PASSED
- Restored at exact third confirmed selection: PASSED
- Idempotent retry: PASSED
- Final ballot contained exactly eight choices: PASSED
- Backup validation and restore: PASSED

## Report verification

- Consolidated result PDF opened and rendered: PASSED
- Position PDFs opened and rendered: PASSED
- Publication sheets opened and rendered: PASSED
- Winner certificate opened and rendered: PASSED
- No clipped or overlapping content observed in rendered samples
- Excel imported successfully with 8 worksheets
- Candidate Result sheet contains embedded candidate photographs
- XLSX ZIP integrity: PASSED
- Complete package includes checksums and all official export types

## Important physical verification still required

Software tests cannot replace a real-hardware rehearsal. Before the election, test the exact server, router, switch, cables, Wi-Fi fallback, eight booth computers, audio devices, HTTPS Root CA installation, UPS and printer.
