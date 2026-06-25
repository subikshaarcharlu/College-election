'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const readline = require('node:readline');

const CONFIG_PATH = path.join(__dirname, 'config.local.json');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise(resolve => rl.question(q, resolve));

function hashSecret(secret) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(secret, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

(async () => {
  console.log('\nSankara Election System — First-time security setup\n');
  const adminUser = (await ask('Admin username [admin]: ')).trim() || 'admin';
  const detectedLan = Object.values(os.networkInterfaces()).flat().find(x=>x && x.family==='IPv4' && !x.internal && !String(x.address).startsWith('169.254.'))?.address || '';
  let lanHost = (await ask(`Server fixed LAN IPv4 address${detectedLan?` [${detectedLan}]`:''}: `)).trim() || detectedLan;
  while (!/^\d{1,3}(\.\d{1,3}){3}$/.test(lanHost)) { console.log('Enter a valid IPv4 address, for example 192.168.50.10.'); lanHost=(await ask('Server fixed LAN IPv4 address: ')).trim(); }
  let adminPassword = '';
  while (adminPassword.length < 10) {
    adminPassword = await ask('Admin password (minimum 10 characters): ');
    if (adminPassword.length < 10) console.log('Password is too short.');
  }
  let officerPin = '';
  while (!/^\d{4,8}$/.test(officerPin)) {
    officerPin = (await ask('Polling officer PIN (4–8 digits): ')).trim();
    if (!/^\d{4,8}$/.test(officerPin)) console.log('Enter 4 to 8 digits.');
  }
  let resetPin = '';
  while (!/^\d{6,10}$/.test(resetPin) || resetPin === officerPin) {
    resetPin = (await ask('Protected reset PIN (6–10 digits, different from officer PIN): ')).trim();
    if (!/^\d{6,10}$/.test(resetPin)) console.log('Enter 6 to 10 digits.');
    else if (resetPin === officerPin) console.log('Reset PIN must be different from the polling officer PIN.');
  }
  const config = {
    port: 3000,
    httpsPort: 3443,
    lanHost,
    forceHttps: false,
    adminUser,
    adminPasswordHash: hashSecret(adminPassword),
    officerUser: 'officer',
    officerPinHash: hashSecret(officerPin),
    resetPinHash: hashSecret(resetPin),
    sessionSecret: crypto.randomBytes(32).toString('hex'),
    createdAt: new Date().toISOString()
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), { mode: 0o600 });
  console.log('\nSetup completed.');
  console.log(`Admin username: ${adminUser}`);
  console.log(`Server LAN address: ${lanHost}`);
  console.log('Officer username: officer');
  console.log('Protected reset PIN is configured securely. Keep it sealed with the election commissioner.');
  console.log('Run START_SERVER.bat to start the system.\n');
  rl.close();
})().catch(error => {
  console.error(error);
  rl.close();
  process.exit(1);
});
