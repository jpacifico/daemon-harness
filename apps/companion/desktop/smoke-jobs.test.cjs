'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {releaseTestJobs} = require('./smoke-jobs.cjs');

// A simulated launchd: labels map to the definition path they were loaded from.
function launchd(jobs, {sticky = new Set()} = {}) {
  const loaded = new Map(Object.entries(jobs)), calls = [];
  const run = async args => {
    calls.push(args.join(' '));
    if (args[0] === 'list') return {code: 0, stdout: 'PID\tStatus\tLabel\n' + [...loaded.keys()].map(l => `-\t0\t${l}`).join('\n') + '\n'};
    const label = args[1].split('/').pop();
    if (args[0] === 'print') return loaded.has(label) ? {code: 0, stdout: `${label} = {\n\tactive count = 0\n\tpath = ${loaded.get(label)}\n\tstdout path = /elsewhere\n}\n`} : {code: 113, stdout: ''};
    if (args[0] === 'bootout') { if (!sticky.has(label)) loaded.delete(label); return {code: 0, stdout: ''}; }
    throw new Error('unexpected ' + args.join(' '));
  };
  return {run, loaded, calls};
}

async function temporary() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'smoke-jobs-test-')));
  return {root, cleanup: () => fs.rm(root, {recursive: true, force: true})};
}

test('releases only the trial jobs loaded from that trial folder', async () => {
  const {root, cleanup} = await temporary();
  try {
    const trial = path.join(root, 'daemons-companion-connected-AbC123/removal-trial');
    const other = path.join(root, 'daemons-companion-connected-XyZ789/removal-trial');
    const ns = 'f'.repeat(32), ns2 = 'e'.repeat(32), personal = '4'.repeat(32);
    const sim = launchd({
      [`com.daemonharness.test.${ns}.dreaming`]: path.join(trial, `owned/home/Library/LaunchAgents/com.daemonharness.test.${ns}.dreaming.plist`),
      [`com.daemonharness.test.${ns}.hermes-gateway`]: path.join(trial, `owned/home/Library/LaunchAgents/com.daemonharness.test.${ns}.hermes-gateway.plist`),
      [`com.daemonharness.test.${ns2}.dreaming`]: path.join(other, 'owned/home/Library/LaunchAgents/x.plist'),
      [`com.daemonharness.test.${personal}.hermes-gateway`]: '/Users/someone/Library/LaunchAgents/personal.plist',
      'com.apple.unrelated': path.join(trial, 'unrelated.plist'),
    });
    const released = await releaseTestJobs({within: trial, run: sim.run, uid: 501, temporary: root, wait: async () => {}});
    assert.deepEqual(released.sort(), [`com.daemonharness.test.${ns}.dreaming`, `com.daemonharness.test.${ns}.hermes-gateway`]);
    assert.ok(sim.loaded.has(`com.daemonharness.test.${ns2}.dreaming`));
    assert.ok(sim.loaded.has(`com.daemonharness.test.${personal}.hermes-gateway`));
    assert.ok(sim.loaded.has('com.apple.unrelated'));
    // The unrelated label is never even inspected.
    assert.ok(!sim.calls.some(call => call.includes('com.apple.unrelated')));
  } finally { await cleanup(); }
});

test('without a trial folder, releases leftovers from any disposable test folder only', async () => {
  const {root, cleanup} = await temporary();
  try {
    const ns = 'a'.repeat(32), personal = '4'.repeat(32);
    const sim = launchd({
      [`com.daemonharness.test.${ns}.after-turn-worker`]: path.join(root, 'daemons-removal-native-Q1w2E3/removal-trial/a.plist'),
      'com.daemonharness.instances-0123.hermes-gateway': path.join(root, 'daemons-instance-control-Zz9/hôme/Library/LaunchAgents/b.plist'),
      [`com.daemonharness.test.${personal}.after-turn-worker`]: '/Users/someone/Library/LaunchAgents/c.plist',
      [`com.daemonharness.test.${personal}.dreaming`]: path.join(root, 'not-a-test-folder/d.plist'),
      [`com.daemonharness.test.${personal}.embeddings`]: root + '-daemons-lookalike/e.plist',
    });
    const released = await releaseTestJobs({run: sim.run, uid: 501, temporary: root, wait: async () => {}});
    assert.deepEqual(released.sort(), ['com.daemonharness.instances-0123.hermes-gateway', `com.daemonharness.test.${ns}.after-turn-worker`]);
    assert.equal(sim.loaded.size, 3);
  } finally { await cleanup(); }
});

test('refuses a scope outside a disposable test folder', async () => {
  const {root, cleanup} = await temporary();
  try {
    const sim = launchd({});
    for (const within of [root, path.join(root, 'not-a-test-folder'), '/Users/someone/Library']) {
      await assert.rejects(releaseTestJobs({within, run: sim.run, uid: 501, temporary: root}), /disposable test folder/);
    }
    assert.equal(sim.calls.length, 0);
  } finally { await cleanup(); }
});

test('fails loudly when a job does not stop', async () => {
  const {root, cleanup} = await temporary();
  try {
    const label = `com.daemonharness.test.${'b'.repeat(32)}.dreaming`;
    const sim = launchd({[label]: path.join(root, 'daemons-discard-native-AAAAAA/x.plist')}, {sticky: new Set([label])});
    await assert.rejects(releaseTestJobs({run: sim.run, uid: 501, temporary: root, wait: async () => {}}), /did not finish stopping/);
  } finally { await cleanup(); }
});
