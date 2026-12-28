import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const codePath = path.resolve(process.cwd(), 'backend/Code.gs');
const src = fs.readFileSync(codePath, 'utf8');

// 1. Syntax check via vm.Script (flat GAS artifact, no ESM/CommonJS)
new vm.Script(src, { filename: 'Code.gs' });

// 2. Forbid Node-only APIs and CalendarApp
const forbidden = [
  { re: /\brequire\s*\(/, label: 'require()' },
  { re: /\bmodule\.exports\b/, label: 'module.exports' },
  { re: /\bprocess\.env\b/, label: 'process.env' },
  { re: /\bCalendarApp\b/, label: 'CalendarApp' },
];
for (const f of forbidden) {
  if (f.re.test(src)) {
    throw new Error(`Forbidden token in Code.gs: ${f.label}`);
  }
}

// 3. Required GAS entrypoints & triggers
const requiredFns = [
  'doGet',
  'doPost',
  'morningCloudTriageTrigger',
  'eveningCloudWrapTrigger',
  'checkUpcomingSlotsTrigger',
  'eveningHabitsReminderTrigger',
  'flushIcloudPendingStandalone',
  'setupTelegramAndTriggers',
];
for (const fn of requiredFns) {
  if (!new RegExp(`function\\s+${fn}\\s*\\(`).test(src)) {
    throw new Error(`Missing required GAS function: ${fn}`);
  }
}

// 4. Verify placeholders remain intact (no personal IDs committed)
if (!src.includes("const STATE_FILE_ID = 'PASTE_YOUR_STATE_FILE_ID_HERE'")) {
  throw new Error('STATE_FILE_ID placeholder was overwritten!');
}
if (!src.includes("const CONFIG_FILE_ID = 'PASTE_YOUR_SERVER_CONFIG_FILE_ID_HERE'")) {
  throw new Error('CONFIG_FILE_ID placeholder was overwritten!');
}

console.log('GAS artifact verification PASSED (' + src.length + ' bytes, ' + requiredFns.length + ' entrypoints)');
