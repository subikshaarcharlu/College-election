# Network and Wiring Guide

## Recommended topology

- 1 server/Admin computer
- 8 or more voting booth computers
- 1 Polling Officer computer
- 1 dedicated dual-band router/access point
- 1 unmanaged 16-port Gigabit switch
- Cat6 cables for server, booths, officer computer and router-to-switch uplink
- UPS for server, router and switch

The server database stays on the server's internal SSD. Never put the active SQLite database on a shared network drive.

## Recommended addressing

Example private election network:

```text
Router:       192.168.50.1
Server:       192.168.50.10  (fixed)
DHCP range:   192.168.50.100 - 192.168.50.200
Subnet mask:  255.255.255.0
```

Use the actual fixed server address entered during first setup and certificate generation.

## Wired LAN - primary method

1. Connect router LAN port to the Gigabit switch.
2. Connect the server to the switch using Cat6.
3. Connect B01-B08 to the switch using Cat6.
4. Connect the Polling Officer computer to the switch.
5. Label both ends of every cable.
6. Use USB-to-Gigabit-Ethernet adapters for laptops without RJ45.
7. Keep two tested spare Cat6 cables and two spare adapters.

## Dedicated Wi-Fi - backup or controlled primary method

The system can run over a dedicated Wi-Fi LAN because all booth requests go to the local server. Configure:

- Separate election SSID
- WPA2-AES or WPA3
- Strong Wi-Fi password
- WPS disabled
- Guest network disabled
- AP/client isolation disabled
- Remote router administration disabled
- No student or personal phones on the election SSID
- Internet/WAN is not required

Use 5 GHz in one room where signal is strong. Use 2.4 GHz only when coverage is more important than speed. The server should remain wired whenever possible.

## Open booths on network computers

From Admin -> Booth Operations, copy the exact URL for each booth. Example:

```text
https://192.168.50.10:3443/booth.html?booth=B01&key=<unique-key>
```

Each physical booth normally uses one unique URL.

For testing, different booth URLs can be opened in separate windows/tabs on the same computer. Credentials are stored per tab using session storage, so B01, B02 and B03 do not overwrite one another.

## Network tests

Run on every booth:

```bat
ipconfig
ping 192.168.50.10 -n 100
powershell -Command "Test-NetConnection 192.168.50.10 -Port 3443"
```

Expected:

- Same private subnet
- Zero packet loss during the rehearsal
- Port 3443 succeeds for HTTPS
- Health URL opens successfully

```text
https://192.168.50.10:3443/api/public/health
```

## Firewall

Keep Windows Firewall enabled. Allow inbound TCP only for the election application on the Private network:

- TCP 3000 for controlled HTTP testing
- TCP 3443 for final HTTPS use

Restrict the rule to the election subnet where possible.
