# Windows Installation

## Supported system

- Windows 10 or Windows 11, 64-bit
- Node.js 22 LTS or Node.js 24 LTS
- Microsoft Edge or Google Chrome
- Wired Ethernet recommended; dedicated Wi-Fi can be used as backup

Mac and Linux instructions are intentionally not included in this final release.

## Install Node.js

Install the official Windows x64 LTS installer. Close all Command Prompt windows after installation, open a new Command Prompt and verify:

```bat
node -v
npm -v
```

The Node version must begin with `v22` or `v24`.

## Extract the project

Do not run the application from inside the ZIP preview. Extract everything to a short path such as:

```text
C:\SankaraElection
```

Avoid OneDrive, Google Drive and network-shared folders for the live database.

## First setup

Run:

```text
FIRST_TIME_SETUP.bat
```

Create and securely record:

- Admin username and password
- Polling Officer username `officer` and PIN
- Protected reset PIN
- Fixed server LAN IPv4 address

The passwords and PINs are stored only as salted hashes. They cannot be displayed later.

## Start the system

For initial local testing:

```text
START_SERVER.bat
```

Then open:

```text
http://localhost:3000/admin.html
```

For final election use, configure the trusted LAN certificate and run:

```text
START_SECURE_SERVER.bat
```

## Booth kiosk lockdown

Follow `KIOSK_SECURITY.md`. Apply the Edge policy lock on booth computers and use the kiosk launcher or Windows Assigned Access after a full rehearsal.

## Windows settings for election day

On the server and all booth computers:

- Pause Windows Update for the election period
- Set Sleep and Hibernate to Never while plugged in
- Set display timeout to Never
- Keep chargers connected
- Disable automatic Wi-Fi switching when Ethernet is being used
- Set browser zoom to 100 percent
- Disable unnecessary startup applications
- Do not run cloud backup or large downloads
- Keep Windows Firewall enabled and permit only the election ports on the Private network

## Port already in use

If the server reports `EADDRINUSE` on port 3000, first open `http://localhost:3000/api/public/health`.

- If `appVersion` is `1.13.0`, the current server is already running.
- Otherwise, close the old server window or identify it with:

```bat
netstat -ano | findstr :3000
taskkill /PID <PID> /F
```
