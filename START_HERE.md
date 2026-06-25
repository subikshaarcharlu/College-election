# Sankara College Election System v13
## Reliable v10 core with final election enhancements

This release keeps the complete, proven v10 operating model. The Admin modules, Polling Officer console, Booth Operations, multi-booth URLs, LAN/Wi-Fi access, analytics, audit, history, results, settings, backup and recovery remain available.

The final enhancements are added on top of that core:

- Mandatory protected NOTA for every enabled posting
- Full-screen Start Voting stage with Spacebar support
- Local offline voice: "Voting started" and "Voting completed"
- Large centred posting title and larger candidate photographs
- One-click final voting with no Back, Edit or Review path
- Pause, Resume, Cancel and Lock controls for Polling Officers
- Protected Remove All Real Candidates action; NOTA remains
- Detailed PDF, Excel, CSV, publication sheets and winner certificates
- Local trusted HTTPS certificate workflow
- Eight-booth 5,000-ballot and recovery tests

## First installation

1. Extract the ZIP completely to a normal folder such as `C:\SankaraElection`.
2. Install Node.js 22 LTS or Node.js 24 LTS x64.
3. Run `FIRST_TIME_SETUP.bat`.
4. Enter the server computer's fixed LAN IPv4 address.
5. Create the Admin password, Polling Officer PIN and protected reset PIN.
6. Run `START_SERVER.bat` for HTTP testing.
7. Open Admin using `OPEN_ADMIN.bat`.
8. For final secure LAN operation, follow `HTTPS_SETUP.md`.
9. For booth lockdown, follow `KIOSK_SECURITY.md`.

## Normal election operation

1. Start the server computer and the dedicated router/switch.
2. Run `START_SECURE_SERVER.bat` after HTTPS setup.
3. Admin opens Candidate Management and replaces demo candidates with real candidates.
4. Keep exactly the required eight postings and confirm NOTA is visible under each posting.
5. Freeze candidates.
6. Open Booth Operations and copy/open B01 to B08.
7. Run the Audio Check on every booth.
8. Polling Officer verifies attendance manually outside the software.
9. Start the election from Election Schedule.
10. Students press Start Voting and vote through all eight postings.
11. Close, verify, finalize and export the result package.

## Important privacy rule

The system does not contain a voter eligibility list and does not store student identity. Physical ID verification and attendance are handled manually by election staff. Anonymous ballots contain only the selected options and booth/session integrity data.

## Booth operating modes

- `Supervised automatic cycle ON`: after a completed vote, the booth returns to the Ready to Vote / Start Voting screen. This preserves the old v10 rapid booth workflow. Manual staff control at the physical entry point remains compulsory.
- `Supervised automatic cycle OFF`: the Polling Officer must authorize the booth before every voter.

The setting is available under Admin -> Settings.
