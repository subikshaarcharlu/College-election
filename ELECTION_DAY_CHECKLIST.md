# Election Day Checklist

## Before students arrive

- Server, router and switch are on UPS power
- Server fixed IP is unchanged
- HTTPS opens without certificate warning on every booth
- Admin, Polling Officer and B01-B08 are connected
- `RUN_PRE_ELECTION_CHECK.bat` passes
- Candidate names, postings, numbers and photographs are verified
- Exactly one protected NOTA option is visible in every posting
- Candidate configuration is frozen
- Election result totals are hidden while voting is open
- Start and completion audio is tested on every booth
- Windows volume is clear but not excessive
- Browser is full-screen/kiosk and zoom is 100 percent
- Developer Tools policy is applied and F12/Ctrl+Shift+I are blocked
- Manual attendance register, verification staff and physical duplicate-control method are ready
- An empty-state backup is created

## For each voter

1. Staff verifies the physical college ID.
2. Staff records attendance manually.
3. Staff permits the student to enter an available booth.
4. The student reads the Ready to Vote instructions.
5. The student presses the green Start Voting button using click, trackpad tap or Spacebar.
6. The voice says `Voting started`.
7. One posting appears at a time with the posting title centred and prominent.
8. The student selects one candidate or NOTA for every posting.
9. Each selection is final and moves forward only after server confirmation.
10. After the eighth choice the voice says `Voting completed`.
11. The ballot is reconciled and the booth safely prepares for the next supervised voter.

## During voting

- Polling Officers watch booth state and connection health
- Pause or Resume an individual booth when required
- Cancel and Lock only an unfinished invalid/abandoned session and record the reason
- Do not generate large reports while the election is active
- Do not expose candidate totals
- Check automatic backups and available disk space
- Do not close the server window

## Closing and publication

1. Stop new booth entry.
2. Close the election from Admin.
3. Allow the configured grace period for active voters.
4. Confirm every ballot contains exactly eight choices.
5. Confirm each posting total equals completed ballots.
6. Confirm total choices equal completed ballots multiplied by eight.
7. Run database integrity and audit verification.
8. Generate and inspect the official PDF and Excel workbook.
9. Generate publication sheets and individual winner certificates.
10. Save the Complete Election Package to two separate USB drives.
11. Obtain Returning Officer, Election Commissioner and Principal signatures.
12. Finalize and publish only after committee verification.
