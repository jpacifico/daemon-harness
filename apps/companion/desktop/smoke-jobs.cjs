'use strict';
// Test-only. Desktop trials register real per-user launchd jobs from
// disposable folders, and most of those jobs restart on their own. A trial
// that stops halfway, or a test process that is killed, would otherwise leave
// them loaded until someone boots them out. Only jobs whose definition lives in
// a disposable test folder inside the system temporary directory are touched:
// personal services never run from there.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {promisify} = require('node:util');
const {execFile} = require('node:child_process');

const LABEL = /^com\.daemonharness\.[A-Za-z0-9.-]+$/;
const TEST_FOLDER = /^daemons-[A-Za-z0-9-]+$/;

async function launchctl(args) {
  try {
    const {stdout} = await promisify(execFile)('/bin/launchctl', args, {encoding: 'utf8', timeout: 20000, maxBuffer: 4 * 1024 * 1024});
    return {code: 0, stdout};
  } catch (error) {
    if (typeof error.code === 'number') return {code: error.code, stdout: error.stdout || ''};
    throw error;
  }
}

// Disposable test folders are direct children of the temporary directory.
// Returns the path relative to that directory, or null outside a test folder.
function inTestFolder(file, roots) {
  for (const root of roots) {
    const relative = path.relative(root, file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue;
    if (TEST_FOLDER.test(relative.split(path.sep)[0])) return relative;
  }
  return null;
}

// Boot out the companion test jobs loaded from `within` (one trial's folder),
// or from any disposable test folder when `within` is omitted.
async function releaseTestJobs({within, run = launchctl, uid = process.getuid(), temporary, wait = ms => new Promise(r => setTimeout(r, ms))} = {}) {
  if (process.platform !== 'darwin' && run === launchctl) return [];
  // launchd keeps the path it was given, with or without /private on macOS.
  const given = path.resolve(temporary || os.tmpdir());
  const roots = [...new Set([given, await fs.realpath(given)])];
  let scope = null;
  if (within !== undefined) {
    scope = inTestFolder(path.resolve(within), roots);
    if (!scope) throw new Error('Test jobs can only be released from a disposable test folder.');
  }
  const listed = await run(['list']);
  if (listed.code !== 0) throw new Error('launchd job list is unavailable.');
  const labels = listed.stdout.split('\n').map(line => line.split('\t')[2]?.trim()).filter(label => label && LABEL.test(label));
  const released = [];
  for (const label of labels) {
    const target = `gui/${uid}/${label}`;
    const printed = await run(['print', target]);
    if (printed.code !== 0) continue;
    const match = /^\s*path = (.+)$/m.exec(printed.stdout);
    if (!match) continue;
    const file = inTestFolder(path.resolve(match[1].trim()), roots);
    if (!file) continue;
    if (scope && file !== scope && !file.startsWith(scope + path.sep)) continue;
    await run(['bootout', target]);
    let loaded = true;
    for (let i = 0; i < 100 && loaded; i++) {
      loaded = (await run(['print', target])).code === 0;
      if (loaded) await wait(100);
    }
    if (loaded) throw new Error('A test launchd job did not finish stopping.');
    released.push(label);
  }
  return released;
}

module.exports = {releaseTestJobs};
