# Booth Kiosk and Browser Security

## Recommended booth preparation

1. Create a separate local Windows account used only for voting booths.
2. Run `APPLY_BOOTH_BROWSER_LOCK.bat` as Administrator on each booth computer.
3. Restart Edge or restart the computer.
4. Run `LAUNCH_BOOTH_KIOSK.bat` and paste the exact secure B01/B02/etc URL from Admin -> Booth Operations.
5. Confirm F12 and Ctrl+Shift+I cannot open Developer Tools.
6. Confirm the booth page has no address bar, Back button or browser menus.
7. Confirm Refresh, Back, context menu and common developer shortcuts are also blocked by the voting page.

The launcher uses Microsoft Edge full-screen kiosk mode and keeps a separate browser profile for each booth code.

## Strongest Windows lockdown

For real election computers, configure Windows Assigned Access single-app kiosk mode for the dedicated booth account. This restricts the account to Microsoft Edge in full screen and automatically restarts the kiosk experience if required. Test Assigned Access on the exact Windows edition before election day.

## Multiple booths on one testing computer

Do not use Assigned Access for the multi-booth simulation computer. Use Admin -> Booth Operations -> Open First 8 Booths, or open different booth URLs in separate normal windows. Each tab stores its booth identity separately.

## Remove booth policy after testing

Run `REMOVE_BOOTH_BROWSER_LOCK.bat` as Administrator and restart Edge.

## Limitations

A web page alone cannot block operating-system shortcuts such as Ctrl+Alt+Delete. Physical supervision, a dedicated Windows account, kiosk/Assigned Access configuration, locked network equipment and controlled room access are still required.
