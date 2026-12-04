'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function readText(filename) {
  return fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, '').trim();
}

function readJson(filename) {
  return JSON.parse(readText(filename));
}

function parseVersion(value) {
  requireValue(typeof value === 'string' && VERSION_PATTERN.test(value), '版本号必须为 MAJOR.MINOR.PATCH。');
  return value.split('.').map(Number);
}

function compareVersions(left, right) {
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] > right[index] ? 1 : -1;
  }
  return 0;
}

function validateSource(metadata) {
  requireValue(metadata && typeof metadata === 'object' && !Array.isArray(metadata), 'release.json 格式无效。');
  requireValue(metadata.name === 'mikit-workflow', 'release.json 的 name 必须是 mikit-workflow。');
  for (const field of ['repository', 'ref', 'path']) {
    requireValue(typeof metadata[field] === 'string' && metadata[field] && !metadata[field].startsWith('-'), `release.json 的 ${field} 无效。`);
  }
  requireValue(!/[\r\n:]/.test(metadata.ref), 'release.json 的 ref 无效。');
  requireValue(!path.posix.isAbsolute(metadata.path) && metadata.path.split('/').every(part => part && part !== '.' && part !== '..'), 'release.json 的 path 必须是安全的相对路径。');
}

function git(args, cwd, env, deadline) {
  const timeout = deadline - Date.now();
  if (timeout <= 0) {
    const error = new Error('版本检查超时。');
    error.code = 'ETIMEDOUT';
    throw error;
  }
  const result = spawnSync('git', args, {
    cwd,
    env,
    encoding: 'utf8',
    input: '',
    timeout,
    windowsHide: true
  });
  if (result.error) throw result.error;
  requireValue(result.status === 0, '远端版本读取失败，请检查 Git、仓库权限和网络。');
  return String(result.stdout || '').replace(/^\uFEFF/, '').trim();
}

function checkUpdate(options = {}) {
  const skillRoot = path.resolve(options.skillRoot || path.join(__dirname, '..'));
  const timeoutMs = options.timeoutMs || 20000;
  const localVersion = readText(path.join(skillRoot, 'VERSION'));
  const result = { 本地版本: localVersion };
  let temporaryDirectory;

  try {
    const metadata = readJson(options.releaseFile || path.join(skillRoot, 'release.json'));
    validateSource(metadata);
    requireValue(metadata.version === localVersion, 'VERSION 与 release.json 不一致。');
    const local = parseVersion(localVersion);
    const environment = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' };
    if (!environment.GIT_SSH_COMMAND) {
      environment.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=yes';
    }
    const deadline = Date.now() + timeoutMs;
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'mikit-workflow-update-'));
    git(['init', '--quiet'], temporaryDirectory, environment, deadline);
    git(['remote', 'add', 'origin', metadata.repository], temporaryDirectory, environment, deadline);
    git(['fetch', '--quiet', '--depth=1', '--no-tags', '--filter=blob:none', 'origin', metadata.ref], temporaryDirectory, environment, deadline);
    const remoteVersion = git(['show', `FETCH_HEAD:${metadata.path}/VERSION`], temporaryDirectory, environment, deadline);
    const remoteMetadata = JSON.parse(git(['show', `FETCH_HEAD:${metadata.path}/release.json`], temporaryDirectory, environment, deadline));
    requireValue(remoteMetadata && remoteMetadata.name === 'mikit-workflow' && remoteMetadata.version === remoteVersion, '远端版本文件不一致。');
    const comparison = compareVersions(parseVersion(remoteVersion), local);
    result.远端版本 = remoteVersion;
    if (comparison > 0) {
      Object.assign(result, {
        状态: '发现新版本',
        提示: `可更新 mikit-workflow：${localVersion} → ${remoteVersion}。请更新完整 Skill；本次不自动升级。`
      });
    } else if (comparison === 0) {
      Object.assign(result, { 状态: '版本一致', 提示: '未发现更高版本。' });
    } else {
      Object.assign(result, { 状态: '本地版本较新', 提示: '本地版本高于仓库版本，可能尚未推送；不降级。' });
    }
  } catch (error) {
    const timeout = error && error.code === 'ETIMEDOUT';
    Object.assign(result, {
      状态: '检查失败',
      提示: timeout
        ? '版本检查超时，本次继续执行；无法确认是否有新版本。'
        : '无法读取有效的远端版本，请检查 Git、仓库权限、网络及版本配置；本次继续执行，不代表已是最新版本。'
    });
  } finally {
    if (temporaryDirectory) {
      try {
        fs.rmSync(temporaryDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch (_) {
        // A short-lived Git handle on Windows must not turn an advisory check into a workflow failure.
      }
    }
  }

  return result;
}

function main(argv) {
  if (argv.includes('--version')) {
    process.stdout.write(`mikit-workflow ${readText(path.join(__dirname, '..', 'VERSION'))}\n`);
    return;
  }
  const unknown = argv.filter(argument => argument !== '--check-update');
  requireValue(unknown.length === 0, `未知参数：${unknown.join(', ')}`);
  process.stdout.write(JSON.stringify({ Skill版本检查: checkUpdate() }, null, 2) + '\n');
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[mikit-workflow update] ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { checkUpdate, compareVersions, parseVersion };
