'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { loadProjectConfig } = require('./project-config');
const { isPathWithin, isProtectedPath, resolveRealPath } = require('./path-safety');
const { createPublishArchive } = require('./publish-archive');
const { DEFAULT_PUBLISH_API, isBlank, resolvePublishCdn } = require('./publish-cdn');

const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function relativePath(value, field) {
  requireValue(typeof value === 'string' && value.length > 0 && !/[\\\x00-\x1f\x7f:]/.test(value), field + ' 必须是使用正斜杠的相对路径。');
  requireValue(value.split('/').every(part => part && part !== '.' && part !== '..'), field + ' 包含非法路径片段。');
  return value;
}

function parseBaseUrl(value, field, rootOnly) {
  requireValue(typeof value === 'string' && value.trim(), field + ' 必须是完整 HTTP(S) 地址。');
  let url;
  try { url = new URL(value); } catch (_) { throw new Error(field + ' 必须是完整 HTTP(S) 地址。'); }
  requireValue(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash &&
    (!rootOnly || url.pathname === '/'), field + ' 不允许凭据、查询参数、fragment 或额外 API 路径。');
  return url;
}

function preparePublish(projectDir, config, groups) {
  const api = parseBaseUrl(isBlank(config.apiUrl) ? DEFAULT_PUBLISH_API : config.apiUrl, 'mikit.publish.apiUrl', true);
  requireValue(typeof config.remoteDir === 'string' && config.remoteDir.trim(), '请配置活动的 FTP 上传目录 mikit.publish.remoteDir，例如 /my/2026/11/novice。');
  const remoteDir = relativePath(config.remoteDir.replace(/^\//, '').replace(/\/$/, ''), 'mikit.publish.remoteDir');
  const cdn = isBlank(config.cdnRoot) ? null : parseBaseUrl(config.cdnRoot, 'mikit.publish.cdnRoot', false);
  requireValue(!cdn || cdn.pathname.endsWith('/'), 'mikit.publish.cdnRoot 必须以 / 结尾。');
  requireValue(object(config.targets) && Object.keys(config.targets).length > 0, 'mikit.publish.targets 必须是非空分组对象。');
  const selected = [...new Set(groups.length ? groups : Object.keys(config.targets))];
  const files = [];
  const seen = new Map();
  const urls = new Set();
  const destinations = new Set();
  let bytes = 0;
  let entries = 0;
  function registerTarget(target, directory) {
    const parts = target.split('/');
    for (let count = 1; count <= parts.length; count++) {
      const name = parts.slice(0, count).join('/');
      const kind = count < parts.length || directory ? 'directory' : 'file';
      const key = name.normalize('NFC').toUpperCase().toLowerCase();
      const existing = seen.get(key);
      requireValue(!existing || (existing.path === name && existing.kind === 'directory' && kind === 'directory'), '远端路径冲突：' + name);
      seen.set(key, { path: name, kind });
    }
  }
  function scan(folder, destination) {
    for (const name of fs.readdirSync(folder).sort()) {
      entries++;
      requireValue(entries <= 5000, '发布目录条目超过 5000。');
      const source = path.join(folder, name);
      requireValue(!isProtectedPath(projectDir, source), '发布路径不能包含受保护目录：' + source);
      const stat = fs.lstatSync(source);
      requireValue(!stat.isSymbolicLink(), '发布路径不能是符号链接：' + source);
      const target = relativePath(destination + '/' + name, '发布文件路径');
      registerTarget(target, stat.isDirectory());
      if (stat.isDirectory()) {
        scan(source, target);
      } else {
        requireValue(stat.isFile(), '不支持发布特殊文件：' + source);
        requireValue(stat.size <= 100 * 1024 * 1024, '发布单文件超过 100 MiB：' + source);
        bytes += stat.size;
        requireValue(bytes <= 500 * 1024 * 1024 && files.length < 1000, '发布内容超过 500 MiB 或 1000 文件限制。');
        files.push({ source, path: target, size: stat.size, sha256: digest(fs.readFileSync(source)) });
      }
    }
  }
  for (const group of selected) {
    requireValue(Object.hasOwn(config.targets, group), '发布分组不存在：' + group + '；可用分组：' + Object.keys(config.targets).join(', '));
    const mappings = config.targets[group];
    const field = 'mikit.publish.targets.' + group;
    requireValue(Array.isArray(mappings) && mappings.length > 0, field + ' 必须是非空数组。');
    for (const [index, mapping] of mappings.entries()) {
      requireValue(object(mapping), field + '[' + index + '] 必须是对象。');
      const dest = relativePath(mapping.dest, field + '[' + index + '].dest');
      requireValue(typeof mapping.source === 'string' && mapping.source.trim() && !path.isAbsolute(mapping.source) && !path.win32.parse(mapping.source).root, field + '[' + index + '].source 必须是非空相对路径。');
      const source = path.resolve(projectDir, mapping.source);
      const relativeSource = path.relative(projectDir, source);
      requireValue(isPathWithin(projectDir, source) && relativeSource !== '' && !isProtectedPath(projectDir, source), field + '[' + index + '].source 必须位于项目内部的资源目录。');
      let ancestor = projectDir;
      for (const part of relativeSource.split(path.sep)) {
        ancestor = path.join(ancestor, part);
        requireValue(fs.existsSync(ancestor) && !fs.lstatSync(ancestor).isSymbolicLink(), '发布源不存在或包含符号链接：' + ancestor);
      }
      requireValue(fs.statSync(source).isDirectory(), '发布 source 必须是目录：' + source);
      const before = files.length;
      scan(source, dest);
      requireValue(files.length > before, '发布源目录没有文件：' + source);
      destinations.add(dest);
      if (cdn) urls.add(new URL(dest.split('/').map(encodeURIComponent).join('/') + '/', cdn).href);
    }
  }
  requireValue(destinations.size <= 20, '本次 CDN 刷新目录超过 20 个，请分组发布。');
  return { apiUrl: api.origin, remoteDir, groups: selected, destinations: [...destinations], cdnRoot: cdn ? cdn.href : null,
    urls: [...urls], category: cdn ? (cdn.hostname === 'wjdown.99.com' ? 'game' : 'volcengine') : null, files };
}

function requestApi(base, method, endpoint, body, headers, timeout) {
  return new Promise((resolve, reject) => {
    const url = new URL(endpoint, base);
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request(url, { method, headers: { Accept: 'application/json', ...headers } }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) response.destroy(new Error('接口响应超过 4 MiB。'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        try {
          requireValue([200, 202].includes(response.statusCode), '接口 HTTP ' + response.statusCode + '；请核查服务端任务。');
          const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          requireValue(object(result) && result.code === 1000 && object(result.data), '接口业务失败或响应格式异常；请核查服务端任务。');
          resolve(result.data);
        } catch (error) { reject(error); }
      });
    });
    const timer = setTimeout(() => request.destroy(new Error('接口请求超时，结果可能未知；请核查服务端任务。')), timeout);
    request.on('close', () => clearTimeout(timer));
    request.on('error', reject);
    request.end(body);
  });
}

function verifyUpload(data, state) {
  requireValue(!data.error && data.remoteDir === state.remoteDir && data.overwrite === true && data.archiveSha256 === state.archiveSha256, '上传目标、覆盖策略或 ZIP 摘要不匹配。');
  requireValue(data.fileCount === state.files.length && data.uploadedCount === state.files.length && Array.isArray(data.files) && data.files.length === state.files.length, '上传文件数量不匹配。');
  const expected = new Map(state.files.map(file => [file.path, file]));
  for (const file of data.files) {
    requireValue(object(file), '上传文件回执格式异常。');
    const original = expected.get(file.path);
    requireValue(original && file.status === 'uploaded' && !file.error && file.size === original.size && file.sha256 === original.sha256, '上传文件结果不匹配：' + file.path);
    expected.delete(file.path);
  }
}

function summarizePublish(state) {
  const { files, ...summary } = state;
  if (Array.isArray(files)) {
    summary.fileCount = files.length;
    summary.totalBytes = files.reduce((total, file) => total + file.size, 0);
  }
  return summary;
}

async function publishAssets(options = {}) {
  const { projectDir, config } = loadProjectConfig(options.projectDir, 'publish');
  const plan = preparePublish(projectDir, config, options.groups || []);
  const archive = createPublishArchive(plan.files, digest);
  const boundary = 'mikit' + crypto.randomUUID().replace(/-/g, '');
  const body = Buffer.concat([
    Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="remoteDir"\r\n\r\n' + plan.remoteDir + '\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="assets.zip"\r\nContent-Type: application/zip\r\n\r\n'),
    archive, Buffer.from('\r\n--' + boundary + '--\r\n')
  ]);
  requireValue(body.length < 200000000, '发布 multipart 请求超过 200 MB。');
  const recordDir = path.join(projectDir, 'config');
  const recordPath = path.join(recordDir, 'mikit-publish.record.json');
  const realProjectDir = fs.realpathSync(projectDir);
  const validateRecordPath = () => {
    const ancestors = [];
    for (let current = recordDir; ; current = path.dirname(current)) {
      ancestors.unshift(current);
      if (path.dirname(current) === current) break;
    }
    for (const directory of ancestors) {
      let info;
      try { info = fs.lstatSync(directory); } catch (error) {
        if (error.code === 'ENOENT') break;
        throw error;
      }
      requireValue(info.isDirectory() && !info.isSymbolicLink(), '发布记录目录及祖先必须是普通目录，不能包含符号链接或 junction：' + directory);
    }
    const realRecordDir = resolveRealPath(recordDir);
    requireValue(isPathWithin(realProjectDir, realRecordDir) && path.relative(realProjectDir, realRecordDir) !== '', '发布记录目录必须位于项目内部：' + recordDir);
    try {
      const info = fs.lstatSync(recordPath);
      requireValue(info.isFile() && !info.isSymbolicLink(), '发布记录必须是普通文件：' + recordPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  };
  validateRecordPath();
  const lockPath = path.join(os.tmpdir(), 'mikit-publish-' + digest(Buffer.from(fs.realpathSync(projectDir).toLowerCase())) + '.lock');
  let lock;
  try { lock = fs.openSync(lockPath, 'wx'); } catch (error) {
    if (error.code === 'EEXIST') throw new Error('当前项目已有发布任务或遗留锁文件，请核查：' + lockPath);
    throw error;
  }
  let record;
  const state = {
    releaseId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(), startedAt: new Date().toISOString(), phase: 'prepared',
    remoteDir: plan.remoteDir, groups: plan.groups, category: plan.category, urls: plan.urls,
    archiveSha256: digest(archive), files: plan.files.map(({ source, ...file }) => file), uploadVerified: false
  };
  const save = () => {
    record.lastAttempt = summarizePublish(state);
    validateRecordPath();
    fs.mkdirSync(recordDir, { recursive: true });
    validateRecordPath();
    const temporaryPath = path.join(recordDir, '.mikit-publish-' + state.releaseId + '.tmp');
    let created = false;
    try {
      const handle = fs.openSync(temporaryPath, 'wx');
      created = true;
      try {
        fs.writeFileSync(handle, JSON.stringify(record, null, 2) + '\n');
        fs.fsyncSync(handle);
      } finally { fs.closeSync(handle); }
      validateRecordPath();
      fs.renameSync(temporaryPath, recordPath);
    } finally {
      if (created) {
        validateRecordPath();
        if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      }
    }
  };
  const log = options.log || (() => {});
  const call = (method, endpoint, data, headers = {}) => requestApi(plan.apiUrl, method, endpoint, data, headers, options.requestTimeout || 60000);
  try {
    validateRecordPath();
    record = fs.existsSync(recordPath) ? JSON.parse(fs.readFileSync(recordPath, 'utf8')) : {};
    requireValue(object(record), '发布记录格式错误：' + recordPath);
    const selection = await resolvePublishCdn({
      projectDir, apiUrl: plan.apiUrl, remoteDir: plan.remoteDir, cdnRoot: config.cdnRoot, saved: record.cdnSelection,
      request: call, log
    });
    Object.assign(state, selection, { apiUrl: plan.apiUrl });
    state.urls = plan.destinations.map(dest => new URL(dest.split('/').map(encodeURIComponent).join('/') + '/', selection.cdnRoot).href);
    state.category = new URL(selection.cdnRoot).hostname === 'wjdown.99.com' ? 'game' : 'volcengine';
    if (object(record.lastSuccess)) record.lastSuccess = summarizePublish(record.lastSuccess);
    save();
    log('上传 ' + state.files.length + ' 个文件至 /' + state.remoteDir + '/');
    state.phase = 'upload_sending';
    save();
    const uploaded = await call('POST', '/app/v1/ftp/upload-jobs', body, { 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': body.length });
    requireValue(typeof uploaded.uploadJobId === 'string' && uploaded.uploadJobId, '上传响应缺少任务 ID，结果未知。');
    state.uploadJobId = uploaded.uploadJobId;
    state.phase = 'upload_waiting';
    save();
    const deadline = Date.now() + (options.uploadWait || 300000);
    while (true) {
      requireValue(Date.now() < deadline, '等待上传超时；远端任务可能仍在执行。');
      const data = await requestApi(plan.apiUrl, 'GET', '/app/v1/ftp/upload-jobs/' + encodeURIComponent(state.uploadJobId), undefined, {}, Math.min(options.requestTimeout || 60000, deadline - Date.now()));
      requireValue(data.uploadJobId === state.uploadJobId, '上传任务 ID 不匹配。');
      state.ftpStatus = data.status;
      save();
      if (data.status === 'completed') {
        verifyUpload(data, state);
        break;
      }
      requireValue(['queued', 'validating', 'uploading'].includes(data.status), '上传任务未成功：' + data.status);
      await new Promise(resolve => setTimeout(resolve, Math.min(options.pollInterval || 1000, Math.max(0, deadline - Date.now()))));
    }
    state.uploadVerified = true;
    state.phase = 'refresh_ready';
    record.cdnSelection = { apiUrl: plan.apiUrl, remoteDir: plan.remoteDir, cdnRoot: state.cdnRoot,
      cdnSource: state.cdnSource, projectId: state.projectId };
    save();
    log('上传已核对，提交 ' + state.urls.length + ' 个 CDN 目录刷新。');
    state.phase = 'refresh_sending';
    save();
    const request = { category: state.category, type: 'directory', urls: state.urls };
    const refreshed = await call('POST', '/app/v1/cdn/refresh-jobs', Buffer.from(JSON.stringify(request)), { 'Content-Type': 'application/json', 'Idempotency-Key': state.idempotencyKey });
    if (typeof refreshed.jobId === 'string') state.cdnJobId = refreshed.jobId;
    if (typeof refreshed.status === 'string') state.cdnStatus = refreshed.status;
    save();
    requireValue(state.cdnJobId && ['submitted', 'running', 'completed'].includes(refreshed.status) && !refreshed.error, 'CDN 刷新尚未确认提交。');
    requireValue(refreshed.category === request.category && refreshed.type === request.type && Array.isArray(refreshed.urls) &&
      refreshed.urls.length === request.urls.length && new Set(refreshed.urls).size === request.urls.length &&
      refreshed.urls.every(url => request.urls.includes(url)), 'CDN 刷新回执与本批目录不一致。');
    state.phase = 'refresh_submitted';
    state.finishedAt = new Date().toISOString();
    record.lastSuccess = summarizePublish(state);
    save();
    return state;
  } catch (error) {
    if (!state.cdnRoot) throw error;
    if (record && object(record)) {
      state.error = error.message;
      try { save(); } catch (saveError) { error.message += '；保存记录失败：' + saveError.message; }
    }
    const status = state.phase === 'refresh_submitted' ? '上传已核对、刷新已提交，但发布记录保存失败' :
      (state.uploadVerified ? '上传已成功并核对，刷新未确认成功' : '上传未确认成功，未提交刷新');
    throw new Error(status + '；' + error.message + (state.uploadJobId ? '；上传任务 ' + state.uploadJobId : '') +
      (state.cdnJobId ? '；刷新任务 ' + state.cdnJobId : '') + '；不会自动重试，请核查原任务。记录：' + recordPath);
  } finally {
    fs.closeSync(lock);
    fs.unlinkSync(lockPath);
  }
}

module.exports = { publishAssets, preparePublish };
