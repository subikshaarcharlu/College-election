$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$CertDir = Join-Path $Root 'certs'
New-Item -ItemType Directory -Force -Path $CertDir | Out-Null

$opensslCandidates = @()
try { $opensslCandidates += (Get-Command openssl -ErrorAction Stop).Source } catch {}
$opensslCandidates += @(
  "$env:ProgramFiles\Git\usr\bin\openssl.exe",
  "$env:ProgramFiles\Git\mingw64\bin\openssl.exe",
  "${env:ProgramFiles(x86)}\Git\usr\bin\openssl.exe"
)
$OpenSSL = $opensslCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $OpenSSL) {
  Write-Host "OpenSSL was not found." -ForegroundColor Red
  Write-Host "Install Git for Windows, then run this file again."
  exit 1
}

$addresses = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.AddressState -eq 'Preferred' } |
  Select-Object -ExpandProperty IPAddress -Unique
$detected = $addresses | Select-Object -First 1
$ip = Read-Host $(if ($detected) { "Server fixed LAN IPv4 address [$detected]" } else { "Server fixed LAN IPv4 address" })
if ([string]::IsNullOrWhiteSpace($ip)) { $ip = $detected }
$parsed = $null
if (-not [System.Net.IPAddress]::TryParse($ip,[ref]$parsed) -or $parsed.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
  Write-Host "A valid IPv4 address is required." -ForegroundColor Red
  exit 1
}

Get-ChildItem $CertDir -File -ErrorAction SilentlyContinue | Remove-Item -Force
$rootKey = Join-Path $CertDir 'root-ca-key.pem'
$rootPem = Join-Path $CertDir 'root-ca-cert.pem'
$rootCer = Join-Path $CertDir 'Sankara-Election-Root-CA.cer'
$serverKey = Join-Path $CertDir 'server-key.pem'
$serverCsr = Join-Path $CertDir 'server.csr'
$serverPem = Join-Path $CertDir 'server-cert.pem'
$serverCer = Join-Path $CertDir 'server-cert.cer'
$serial = Join-Path $CertDir 'root-ca-cert.srl'
$rootCfg = Join-Path $CertDir 'root-ca.cnf'
$serverCfg = Join-Path $CertDir 'server-san.cnf'

@"
[req]
distinguished_name = dn
x509_extensions = v3_ca
prompt = no
[dn]
CN = Sankara College Election Local Root CA
O = Sankara College of Science and Commerce
OU = Election Commission
[v3_ca]
basicConstraints = critical, CA:TRUE, pathlen:0
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always,issuer
"@ | Set-Content -Encoding ASCII $rootCfg

@"
[req]
distinguished_name = dn
prompt = no
req_extensions = req_ext
[dn]
CN = $ip
O = Sankara College of Science and Commerce
OU = Election Server
[req_ext]
subjectAltName = @alt_names
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
[server_ext]
basicConstraints = critical, CA:FALSE
subjectAltName = @alt_names
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
[alt_names]
IP.1 = $ip
IP.2 = 127.0.0.1
DNS.1 = localhost
DNS.2 = sankara-election.local
"@ | Set-Content -Encoding ASCII $serverCfg

& $OpenSSL genrsa -out $rootKey 4096
if ($LASTEXITCODE) { throw 'Root key generation failed.' }
& $OpenSSL req -x509 -new -sha256 -days 3650 -key $rootKey -out $rootPem -config $rootCfg
if ($LASTEXITCODE) { throw 'Root certificate generation failed.' }
& $OpenSSL genrsa -out $serverKey 3072
if ($LASTEXITCODE) { throw 'Server key generation failed.' }
& $OpenSSL req -new -sha256 -key $serverKey -out $serverCsr -config $serverCfg
if ($LASTEXITCODE) { throw 'Server request generation failed.' }
& $OpenSSL x509 -req -sha256 -days 825 -in $serverCsr -CA $rootPem -CAkey $rootKey -CAcreateserial -out $serverPem -extfile $serverCfg -extensions server_ext
if ($LASTEXITCODE) { throw 'Server certificate signing failed.' }
& $OpenSSL x509 -in $rootPem -outform DER -out $rootCer
& $OpenSSL x509 -in $serverPem -outform DER -out $serverCer

$configPath = Join-Path $Root 'config.local.json'
if (Test-Path $configPath) {
  try {
    $config = Get-Content -Raw $configPath | ConvertFrom-Json
    $config.lanHost = $ip
    $config | ConvertTo-Json -Depth 10 | Set-Content -Encoding UTF8 $configPath
    Write-Host "Updated config.local.json LAN address to $ip" -ForegroundColor Green
  } catch {
    Write-Host "Certificate created, but config.local.json could not be updated: $($_.Exception.Message)" -ForegroundColor Yellow
  }
}

@"
SANKARA ELECTION SECURE URL
https://$ip`:3443/admin.html

Certificate names include:
- $ip
- 127.0.0.1
- localhost
- sankara-election.local

IMPORTANT: Open the exact URL above on booth computers.
"@ | Set-Content -Encoding UTF8 (Join-Path $CertDir 'SECURE_URL.txt')

Write-Host ""
Write-Host "Trusted private-LAN certificate set created." -ForegroundColor Green
Write-Host "Secure Admin: https://$ip`:3443/admin.html" -ForegroundColor Cyan
Write-Host ""
Write-Host "Next steps:"
Write-Host "1. Keep root-ca-key.pem and server-key.pem ONLY on the server computer."
Write-Host "2. Copy only Sankara-Election-Root-CA.cer to each booth computer."
Write-Host "3. Run INSTALL_LAN_CERTIFICATE_ON_CLIENT.bat as Administrator on every booth."
Write-Host "4. Close all browser windows, reopen Edge/Chrome, and use the exact HTTPS IP above."
