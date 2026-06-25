# Trusted HTTPS Setup

A self-signed server certificate alone commonly shows `Not secure`. This release creates a private local Root Certificate Authority and a server certificate signed by that Root CA.

## Generate on the server

1. Fix the server's LAN IPv4 address first.
2. Install Git for Windows if OpenSSL is not available.
3. Run:

```text
GENERATE_LAN_HTTPS_CERTIFICATE.bat
```

4. Enter the exact fixed server IP, for example `192.168.50.10`.

The generator also updates `config.local.json` to use the same LAN address.

The certificate includes:

- The exact server LAN IP
- 127.0.0.1
- localhost
- sankara-election.local

## Trust on every booth and officer computer

Copy the final project folder or at least these files to each computer:

- `INSTALL_LAN_CERTIFICATE_ON_CLIENT.bat`
- `certs\Sankara-Election-Root-CA.cer`

Run the installer as Administrator. It imports the Root CA into Windows Trusted Root Certification Authorities.

Close every Edge/Chrome window after installation, reopen the browser and use the exact secure URL written in:

```text
certs\SECURE_URL.txt
```

## Start secure server

Run:

```text
START_SECURE_SERVER.bat
```

## Why a warning can still appear

A warning appears when:

- HTTP is used instead of HTTPS
- A different IP address is opened
- The server IP changed after certificate creation
- The Root CA was not installed on that computer
- The browser was not fully restarted
- The computer date/time is incorrect

Run `VERIFY_SECURE_CONNECTION.bat` and confirm the installed Root CA. If the server IP changes, regenerate the certificates and reinstall the new Root CA on all election computers.

## Private key protection

Never copy these files from the server:

- `certs\root-ca-key.pem`
- `certs\server-key.pem`

Only the public Root CA certificate should be distributed to client computers.
