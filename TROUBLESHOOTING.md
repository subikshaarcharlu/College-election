# Troubleshooting

## Node is not recognized

Install Node.js 22 LTS or 24 LTS x64. Reopen Command Prompt and verify `node -v`.

## Port 3000 is already in use

The server may already be running. Open:

```text
http://localhost:3000/api/public/health
```

If it is not v13, close the old server or use `netstat -ano | findstr :3000` and stop the correct PID.

## Booth opens but remains locked

- Confirm the election is LIVE
- Confirm the booth Audio Check passed
- Confirm the booth is enabled
- In manual-cycle mode, Polling Officer must select Open for Voter
- In automatic-cycle mode, confirm the setting is enabled under Admin -> Settings

## Booth does not load on another computer

- Confirm both computers are on the same LAN/Wi-Fi
- Ping the fixed server IP
- Verify Windows Firewall Private-network rule
- Use the LAN URL, not `localhost`
- Confirm port 3000 or 3443 is listening

## HTTPS shows Not secure

Follow `HTTPS_SETUP.md`. Install the Root CA, restart the browser and open the exact IP included in the certificate.

## Candidate photograph does not display

- Re-upload the photograph in Candidate Management
- Use JPG, PNG or WebP under 8 MB
- Confirm the photo preview works before saving
- Run the pre-election check

## Audio is unclear or missing

- Run the booth Audio Check
- Confirm Windows is not muted
- Remove headphones
- Set a consistent volume on all booths
- Run `PREPARE_LOCAL_VOICE.bat` on the server if an English (India) Windows voice is installed
- Refresh the booth after regenerating audio

## Refresh or cable disconnection during a ballot

The server stores each confirmed selection transactionally. Reopen/reconnect the same booth URL. The current session resumes at the next unrecorded posting. Do not create a new booth identity for that active voter.

## Wrong candidate clicked

Voting is intentionally one-click and final. No Back/Edit path exists. Clear warnings and large cards are used to reduce accidental selection. Election staff should explain this before the student presses Start Voting.

## Reports do not generate

Reports are intended after election closure/verification. Confirm the database is reconciled and that sufficient disk space is available.
