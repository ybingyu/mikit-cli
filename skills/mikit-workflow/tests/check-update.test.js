'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkUpdate, compareVersions, parseVersion } = require('../scripts/check-update');

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

function writeRelease(folder, version, repository) {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'VERSION'), version + '\n');
  fs.writeFileSync(path.join(folder, 'release.json'), JSON.stringify({
    name: 'mikit-workflow',
    version,
    repository,
    ref: 'master',
    path: 'skills/mikit-workflow'
  }, null, 2) + '\n');
}

assert.deepEqual(parseVersion('1.2.3'), [1, 2, 3]);
assert.equal(compareVersions([1, 2, 0], [1, 1, 9]), 1);
assert.equal(compareVersions([1, 0, 0], [1, 0, 0]), 0);
assert.equal(compareVersions([0, 9, 9], [1, 0, 0]), -1);

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mikit-workflow-update-test-'));
try {
  const remote = path.join(temporaryRoot, 'remote');
  const remoteSkill = path.join(remote, 'skills', 'mikit-workflow');
  fs.mkdirSync(remote, { recursive: true });
  git(remote, 'init', '--initial-branch=master', '--quiet');
  git(remote, 'config', 'user.email', 'mikit-workflow@example.invalid');
  git(remote, 'config', 'user.name', 'Mikit Workflow Test');
  writeRelease(remoteSkill, '1.1.0', remote);
  git(remote, 'add', '.');
  git(remote, 'commit', '--quiet', '-m', 'release 1.1.0');

  const localSkill = path.join(temporaryRoot, 'local');
  writeRelease(localSkill, '1.0.0', remote);
  let result = checkUpdate({ skillRoot: localSkill, timeoutMs: 10000 });
  assert.equal(result.状态, '发现新版本');
  assert.equal(result.远端版本, '1.1.0');

  writeRelease(localSkill, '1.1.0', remote);
  result = checkUpdate({ skillRoot: localSkill, timeoutMs: 10000 });
  assert.equal(result.状态, '版本一致');

  writeRelease(localSkill, '1.2.0', remote);
  result = checkUpdate({ skillRoot: localSkill, timeoutMs: 10000 });
  assert.equal(result.状态, '本地版本较新');

  fs.writeFileSync(path.join(localSkill, 'VERSION'), 'invalid\n');
  result = checkUpdate({ skillRoot: localSkill, timeoutMs: 10000 });
  assert.equal(result.状态, '检查失败');
} finally {
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}

console.log('mikit-workflow update check tests passed');
