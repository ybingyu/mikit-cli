'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { publishAssets, preparePublish } = require('../lib/asset-publisher');
const { createPublishArchive } = require('../lib/publish-archive');
const { DEFAULT_PUBLISH_API, resolvePublishCdn } = require('../lib/publish-cdn');

const hash = content => crypto.createHash('sha256').update(content).digest('hex');
const cli = path.resolve(__dirname, '../bin/mikit.js');
const activeRoots = new Set();
const fixtures = [];
const requests = [];
let scenario;
let upload;
let refreshed;
const defaultProfiles = {
  schemaVersion: 1,
  profiles: [
    { projectId: 'my', name: '魔域', ftpBasePrefixes: ['my'], resourceHosts: ['my.99.com'], cdnBaseUrl: 'https://myvideo.99.com/games/' },
    { projectId: 'cos', name: '英魂之刃', ftpBasePrefixes: ['cos', 'moba'], resourceHosts: ['cos.99.com'], cdnBaseUrl: 'https://mobavideo.99.com/games/' }
  ]
};
let profileData = structuredClone(defaultProfiles);

function publishRecordPath(root) {
  return path.join(root, 'config', 'mikit-publish.record.json');
}

function write(root, name, content) {
  const filename = path.join(root, name);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, content);
}

function fixture(apiUrl) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mikit-publish-test-'));
  activeRoots.add(root);
  fixtures.push(root);
  const config = {
    apiUrl, remoteDir: '/my/2026/11/novice', cdnRoot: 'https://wjdown.99.com/games/my/2026/11/novice/',
    targets: {
      font: [{ source: 'dist/font', dest: 'font' }],
      images: [{ source: 'dist/img', dest: 'img' }, { source: 'dist/pic', dest: 'pic' }],
      media: [{ source: 'dist/media', dest: 'media' }]
    }
  };
  write(root, 'dist/font/demo.woff2', 'font');
  write(root, 'dist/font/txt/demo.txt', '字');
  write(root, 'dist/img/a.png', 'image');
  write(root, 'dist/pic/中文.css', '.example{}');
  write(root, 'dist/media/a.mp4', 'media');
  write(root, 'dist/unselected.js', 'do not upload');
  configure(root, config);
  return { root, config };
}

function configure(root, config) {
  write(root, 'package.json', JSON.stringify({ mikit: { publish: config } }));
}

// Inspect both ZIP records and decompress independently of the archive writer.
function unzip(buffer) {
  const end = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(end), 0x06054b50);
  let offset = buffer.readUInt32LE(end + 16);
  const count = buffer.readUInt16LE(end + 10);
  const files = [];
  for (let index = 0; index < count; index++) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    const local = buffer.readUInt32LE(offset + 42);
    assert.equal(buffer.readUInt32LE(local), 0x04034b50);
    assert.equal(buffer.readUInt16LE(local + 6), 0x800);
    assert.equal(buffer.readUInt16LE(local + 8), 8);
    assert.equal(buffer.readUInt16LE(local + 26), nameLength);
    assert.equal(buffer.subarray(local + 30, local + 30 + nameLength).toString('utf8'), name);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const dataOffset = local + 30 + nameLength + buffer.readUInt16LE(local + 28);
    const data = zlib.inflateRawSync(buffer.subarray(dataOffset, dataOffset + compressedSize));
    assert.equal(data.length, buffer.readUInt32LE(offset + 24));
    assert.equal(buffer.readUInt32LE(local + 14), buffer.readUInt32LE(offset + 16));
    files.push({ path: name, size: data.length, sha256: hash(data), status: 'uploaded' });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  assert.equal(offset, end);
  return files;
}

function runCli(root, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: root, env: { ...process.env, CI: 'true' } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
}

function assertSummary(summary, files) {
  assert.equal(Object.hasOwn(summary, 'files'), false, 'records must not persist per-file lists');
  assert.equal(summary.fileCount, files.length);
  assert.equal(summary.totalBytes, files.reduce((total, file) => total + file.size, 0));
}

async function main() {
  const server = http.createServer(async (request, response) => {
    try {
      requests.push({ method: request.method, url: request.url });
      assert.equal(request.headers.authorization, undefined);
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      let data;
      if (request.method === 'POST' && request.url.endsWith('/upload-jobs')) {
        if (scenario === 'drop-upload') { request.socket.destroy(); return; }
        if (scenario === 'redirect') { response.writeHead(302, { Location: '/unexpected' }); response.end(); return; }
        if (scenario === 'business-error') { response.end(JSON.stringify({ code: 1001, message: 'failed' })); return; }
        const boundary = request.headers['content-type'].split('boundary=')[1];
        assert.match(body.toString('utf8'), /name="overwrite"\r\n\r\ntrue/);
        const remoteDir = /name="remoteDir"\r\n\r\n([^\r]+)/.exec(body.toString('utf8'))[1];
        const archiveStart = body.indexOf(Buffer.from('Content-Type: application/zip\r\n\r\n')) + 33;
        const archiveEnd = body.lastIndexOf(Buffer.from('\r\n--' + boundary + '--\r\n'));
        const archive = body.subarray(archiveStart, archiveEnd);
        upload = { uploadJobId: 'upload-id', status: 'completed', remoteDir, overwrite: true,
          archiveSha256: hash(archive), files: unzip(archive) };
        upload.fileCount = upload.uploadedCount = upload.files.length;
        data = { uploadJobId: 'upload-id' };
        if (scenario === 'missing-upload-id') data = {};
      } else if (request.method === 'GET' && request.url === '/app/v1/cdn/project-profiles') {
        if (scenario === 'profiles-denied') { response.writeHead(403); response.end('{}'); return; }
        if (scenario === 'profiles-dropped') { request.socket.destroy(); return; }
        data = profileData;
      } else if (request.method === 'GET') {
        data = structuredClone(upload);
        if (scenario === 'bad-digest') data.files[0].sha256 = 'wrong';
        if (scenario === 'bad-size') data.files[0].size++;
        if (scenario === 'bad-count') data.uploadedCount--;
        if (scenario === 'wrong-remote') data.remoteDir = 'wrong';
        if (scenario === 'duplicate-file') data.files[1] = data.files[0];
        if (scenario === 'ftp-failed') data.status = 'failed';
        if (scenario === 'queued') data.status = 'queued';
        if (scenario === 'wrong-job') data.uploadJobId = 'wrong';
      } else if (request.method === 'POST' && request.url.endsWith('/refresh-jobs')) {
        if (scenario === 'drop-refresh') { request.socket.destroy(); return; }
        refreshed = JSON.parse(body.toString());
        assert.match(request.headers['idempotency-key'], /^[a-f\d-]{36}$/);
        data = { ...refreshed, jobId: 'refresh-id', status: 'submitted' };
        if (scenario === 'bad-refresh') data.urls = ['https://wrong.example/'];
        if (scenario === 'refresh-failed') data.status = 'failed';
        if (scenario === 'refresh-missing-id') delete data.jobId;
      } else throw new Error('Unexpected request: ' + request.url);
      response.writeHead(request.method === 'POST' ? 202 : 200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ code: 1000, data }));
    } catch (error) {
      response.writeHead(500);
      response.end(error.stack);
      console.error(error);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const apiUrl = 'http://127.0.0.1:' + server.address().port;
  try {
    // Record storage must fail locally without following a config or project ancestor link.
    const linkTypes = process.platform === 'win32' ? ['junction', 'dir'] : ['dir'];
    for (const type of linkTypes) {
      for (const existingRecord of [false, true]) {
        const project = fixture(apiUrl);
        if (!existingRecord) {
          project.config.cdnRoot = '';
          configure(project.root, project.config);
        }
        const external = fixture(apiUrl);
        const externalRecord = path.join(external.root, 'mikit-publish.record.json');
        const sentinel = '{"external":"preserve"}\n';
        if (existingRecord) fs.writeFileSync(externalRecord, sentinel);
        const beforeFiles = fs.readdirSync(external.root).sort();
        const link = path.join(project.root, 'config');
        try { fs.symlinkSync(external.root, link, type); } catch (error) {
          if (process.platform !== 'win32' || type !== 'dir' || error.code !== 'EPERM') throw error;
          console.log('SKIP record directory symlink: Windows symlink permission unavailable');
          continue;
        }
        try {
          scenario = 'drop-upload';
          const before = requests.length;
          const matchesLink = error => /符号链接|junction/.test(error.message) && error.message.includes(link);
          await assert.rejects(publishAssets({ projectDir: project.root }), matchesLink);
          const failed = await runCli(project.root, ['publish']);
          assert.equal(failed.status, 1);
          assert.match(failed.stderr, /\[mikit publish\].*(符号链接|junction)/);
          assert.doesNotMatch(failed.stderr, /\n\s+at\s/);
          assert.equal(requests.length, before, 'unsafe record parents must fail before network requests, including failed uploads');
          assert.deepEqual(fs.readdirSync(external.root).sort(), beforeFiles, 'must not create external records or temporary files');
          if (existingRecord) assert.equal(fs.readFileSync(externalRecord, 'utf8'), sentinel);
          else assert.equal(fs.existsSync(externalRecord), false);
        } finally { fs.unlinkSync(link); }
      }
    }
    const ancestorProject = fixture(apiUrl);
    const aliasParent = fixture(apiUrl);
    const projectLink = path.join(aliasParent.root, 'project-link');
    fs.symlinkSync(ancestorProject.root, projectLink, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      const before = requests.length;
      await assert.rejects(publishAssets({ projectDir: projectLink }), error => /符号链接|junction/.test(error.message) && error.message.includes(projectLink));
      assert.equal(requests.length, before, 'a linked project ancestor must fail before network requests');
      assert.equal(fs.existsSync(path.join(ancestorProject.root, 'config')), false);
    } finally { fs.unlinkSync(projectLink); }
    const danglingProject = fixture(apiUrl);
    const danglingExternal = fixture(apiUrl);
    const danglingTarget = path.join(danglingExternal.root, 'missing');
    const danglingLink = path.join(danglingProject.root, 'config');
    fs.symlinkSync(danglingTarget, danglingLink, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      const before = requests.length;
      await assert.rejects(publishAssets({ projectDir: danglingProject.root }), /符号链接|junction/);
      assert.equal(requests.length, before);
      assert.equal(fs.existsSync(danglingTarget), false, 'must not create a dangling link target');
    } finally { fs.unlinkSync(danglingLink); }
    const ordinaryProject = fixture(apiUrl);
    write(ordinaryProject.root, 'config', 'not a directory');
    const beforeOrdinary = requests.length;
    await assert.rejects(publishAssets({ projectDir: ordinaryProject.root }), /普通目录/);
    assert.equal(requests.length, beforeOrdinary);
    assert.equal(fs.readFileSync(path.join(ordinaryProject.root, 'config'), 'utf8'), 'not a directory');

    const changedProject = fixture(apiUrl);
    const changedExternal = fixture(apiUrl);
    const changedDir = path.join(changedProject.root, 'config');
    const savedDir = path.join(changedProject.root, 'saved-config');
    const changedRecord = path.join(changedExternal.root, 'mikit-publish.record.json');
    fs.writeFileSync(changedRecord, '{"external":"unchanged"}');
    const beforeChangedFiles = fs.readdirSync(changedExternal.root).sort();
    const beforeChangedRequests = requests.length;
    try {
      await assert.rejects(publishAssets({
        projectDir: changedProject.root,
        log: () => {
          fs.renameSync(changedDir, savedDir);
          fs.symlinkSync(changedExternal.root, changedDir, process.platform === 'win32' ? 'junction' : 'dir');
        }
      }), /符号链接|junction/);
      assert.equal(requests.length, beforeChangedRequests, 'recheck record parents before saving the upload phase');
      assert.deepEqual(fs.readdirSync(changedExternal.root).sort(), beforeChangedFiles);
      assert.equal(fs.readFileSync(changedRecord, 'utf8'), '{"external":"unchanged"}');
    } finally {
      if (fs.existsSync(savedDir)) {
        fs.unlinkSync(changedDir);
        fs.renameSync(savedDir, changedDir);
      }
    }
    scenario = 'success';
    // Defaults and automatic CDN selection must not change upload/group semantics.
    const automatic = fixture(apiUrl);
    automatic.config.cdnRoot = '';
    for (const value of [undefined, '', '  ']) {
      const candidate = { ...automatic.config, apiUrl: value };
      assert.equal(preparePublish(automatic.root, candidate, ['font']).apiUrl, DEFAULT_PUBLISH_API);
    }
    configure(automatic.root, automatic.config);
    const automaticPackage = fs.readFileSync(path.join(automatic.root, 'package.json'));
    const automaticBefore = requests.length;
    const detected = await publishAssets({ projectDir: automatic.root, groups: ['images', 'media'] });
    assert.equal(detected.cdnRoot, 'https://myvideo.99.com/games/my/2026/11/novice/');
    assert.equal(detected.cdnSource, 'mapping');
    assert.equal(detected.projectId, 'my');
    assert.equal(refreshed.category, 'volcengine');
    assert.deepEqual(refreshed.urls, ['img/', 'pic/', 'media/'].map(dest => detected.cdnRoot + dest));
    assert.equal(requests[automaticBefore].url, '/app/v1/cdn/project-profiles');
    assert.deepEqual(fs.readFileSync(path.join(automatic.root, 'package.json')), automaticPackage, 'publishing does not rewrite consumer configuration');
    const savedSelection = JSON.parse(fs.readFileSync(publishRecordPath(automatic.root))).cdnSelection;
    assert.equal(savedSelection.cdnRoot, detected.cdnRoot);
    const reuseBefore = requests.length;
    scenario = 'profiles-denied';
    await publishAssets({ projectDir: automatic.root, groups: ['font'] });
    assert.equal(requests.slice(reuseBefore).some(item => item.url.endsWith('/project-profiles')), false, 'saved CDN works while the mapping service is unavailable');
    assert.deepEqual(refreshed.urls, [detected.cdnRoot + 'font/']);
    scenario = 'success';
    profileData.profiles[0].cdnBaseUrl = 'https://changed.example.test/games/';
    await publishAssets({ projectDir: automatic.root, groups: ['font'] });
    assert.deepEqual(refreshed.urls, [detected.cdnRoot + 'font/'], 'mapping updates must not silently switch an existing activity');
    automatic.config.cdnRoot = 'https://custom.example.test/activity/';
    configure(automatic.root, automatic.config);
    await publishAssets({ projectDir: automatic.root, groups: ['font'] });
    assert.deepEqual(refreshed.urls, [automatic.config.cdnRoot + 'font/'], 'explicit configuration overrides a saved selection');
    profileData = structuredClone(defaultProfiles);

    // Complete FTP directory changes require a fresh selection; the old root must not leak.
    automatic.config.cdnRoot = '';
    automatic.config.remoteDir = '/cos/2026/12/next';
    configure(automatic.root, automatic.config);
    const changedActivity = await publishAssets({ projectDir: automatic.root, groups: ['font'] });
    assert.equal(changedActivity.cdnRoot, 'https://mobavideo.99.com/games/cos/2026/12/next/');
    let lookedUp = false;
    await resolvePublishCdn({ projectDir: automatic.root, apiUrl: 'http://other.example.test', remoteDir: savedSelection.remoteDir,
      saved: savedSelection, request: async () => { lookedUp = true; return defaultProfiles; } });
    assert.equal(lookedUp, true, 'a different API service must not reuse the old selection');

    for (const markup of [
      '<title>魔域活动</title>',
      '<script src="https://my.99.com/script/public.js"></script>',
      '<!--#include virtual="include/header.shtml" -->'
    ]) {
      const sourced = fixture(apiUrl);
      delete sourced.config.cdnRoot;
      sourced.config.remoteDir = '/department/2026/12/source';
      configure(sourced.root, sourced.config);
      write(sourced.root, 'wwwroot/index.shtml', markup);
      write(sourced.root, 'wwwroot/include/header.shtml', '<h1>魔域</h1>');
      const selection = await publishAssets({ projectDir: sourced.root, groups: ['font'] });
      assert.equal(selection.projectId, 'my');
      assert.equal(selection.cdnRoot, 'https://myvideo.99.com/games/department/2026/12/source/');
    }
    const evidenceProject = fixture(apiUrl);
    write(evidenceProject.root, 'wwwroot/parts/header.shtml', '<!--# include file="heading.shtml" -->');
    write(evidenceProject.root, 'wwwroot/parts/heading.shtml', '<h1><span>魔</span>域</h1>');
    for (const [page, expected] of [
      ['<!--# include virtual="/parts/header.shtml" -->', 'my'],
      ['<title>英魂之刃</title><!-- #include virtual="/parts/header.shtml" -->', 'cos'],
      ['<title>魔域</title><script>const example="<h1>英魂之刃</h1>";</script>', 'my'],
      ['<!-- <title>魔域</title> --><script>const title="<title>英魂之刃</title>";</script>', null],
      ['<div data-example="<h1>英魂之刃</h1>"></div><h1>魔<span>域</span></h1>', 'my']
    ]) {
      write(evidenceProject.root, 'wwwroot/index.shtml', page);
      const result = await resolvePublishCdn({ projectDir: evidenceProject.root, apiUrl,
        remoteDir: 'department/activity', request: async () => defaultProfiles });
      assert.equal(result.projectId, expected, page);
    }
    for (const markup of ['<title>英魂之刃</title>', '<img src="https://cos.99.com/a.png">', '<title>魔域 英魂之刃</title>']) {
      const conflict = fixture(apiUrl);
      conflict.config.cdnRoot = '';
      configure(conflict.root, conflict.config);
      write(conflict.root, 'wwwroot/index.html', markup);
      const before = requests.length;
      await assert.rejects(publishAssets({ projectDir: conflict.root }), /不同项目/);
      assert.deepEqual(requests.slice(before), [{ method: 'GET', url: '/app/v1/cdn/project-profiles' }]);
      assert.equal(fs.existsSync(publishRecordPath(conflict.root)), false);
    }
    const unmatched = fixture(apiUrl);
    unmatched.config.cdnRoot = '';
    unmatched.config.remoteDir = '/unknown/2026/12/活动';
    configure(unmatched.root, unmatched.config);
    write(unmatched.root, 'wwwroot/index.html', '<!-- <title>魔域</title> --><h1>未登记活动</h1>');
    const notices = [];
    const fallback = await publishAssets({ projectDir: unmatched.root, groups: ['font'], log: message => notices.push(message) });
    assert.equal(fallback.projectId, null);
    assert.equal(fallback.cdnSource, 'fallback');
    assert.equal(fallback.cdnRoot, 'https://wjdown.99.com/games/unknown/2026/12/%E6%B4%BB%E5%8A%A8/');
    assert.equal(refreshed.category, 'game');
    assert.ok(notices.some(message => /未匹配.*公共 CDN/.test(message)));
    const fallbackCli = await runCli(unmatched.root, ['publish', 'font']);
    assert.equal(fallbackCli.status, 0, fallbackCli.stderr);
    assert.match(fallbackCli.stdout, /\[mikit publish\].*公共 CDN/);

    const bounded = fixture(apiUrl);
    const foreign = fixture(apiUrl);
    write(foreign.root, 'header.shtml', '<title>英魂之刃</title>');
    write(bounded.root, 'wwwroot/index.shtml', '<!--#include virtual="linked/header.shtml" --><!--#include file="../../' + path.basename(foreign.root) + '/header.shtml" -->');
    const sourceLink = path.join(bounded.root, 'wwwroot', 'linked');
    fs.symlinkSync(foreign.root, sourceLink, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      const resolved = await resolvePublishCdn({ projectDir: bounded.root, apiUrl, remoteDir: 'my/2026/test', request: async () => defaultProfiles });
      assert.equal(resolved.projectId, 'my', 'linked and out-of-root SSI evidence must be ignored');
    } finally { fs.unlinkSync(sourceLink); }
    write(bounded.root, 'wwwroot/index.shtml', '<img src="https://my.99.com/a.png">');
    const unsupported = await resolvePublishCdn({ projectDir: bounded.root, apiUrl, remoteDir: 'my-other/2026/test', request: async () => defaultProfiles });
    assert.equal(unsupported.cdnSource, 'fallback', 'prefixes match whole path segments; an ordinary resource host alone cannot identify a project');

    // The complete mapping is validated, including rows unrelated to the current project.
    for (const modify of [
      data => { data.schemaVersion = 2; },
      data => { data.profiles = []; },
      data => { data.profiles.push(structuredClone(data.profiles[0])); },
      data => { data.profiles[1].ftpBasePrefixes = ['my/sub']; },
      data => { data.profiles[1].resourceHosts = ['my.99.com']; },
      data => { data.profiles[1].cdnBaseUrl = 'http://unsafe.example.test/'; },
      data => { data.profiles[1].cdnBaseUrl = 'https://cdn.example.test/a/../'; },
      data => { data.profiles[1].cdnBaseUrl = 'https://cdn.example.test/%2e/'; },
      data => { delete data.profiles[1].name; }
    ]) {
      profileData = structuredClone(defaultProfiles);
      modify(profileData);
      const invalid = fixture(apiUrl);
      invalid.config.cdnRoot = '';
      configure(invalid.root, invalid.config);
      const before = requests.length;
      await assert.rejects(publishAssets({ projectDir: invalid.root }), /无法读取有效的部门 CDN 映射/);
      assert.deepEqual(requests.slice(before), [{ method: 'GET', url: '/app/v1/cdn/project-profiles' }]);
      assert.equal(fs.existsSync(publishRecordPath(invalid.root)), false);
    }
    profileData = structuredClone(defaultProfiles);
    for (const mode of ['profiles-denied', 'profiles-dropped']) {
      scenario = mode;
      const unavailable = fixture(apiUrl);
      unavailable.config.cdnRoot = '';
      configure(unavailable.root, unavailable.config);
      const previousRecord = mode === 'profiles-dropped' ? JSON.stringify({
        lastSuccess: { releaseId: 'previous-release' }, cdnSelection: { ...savedSelection, remoteDir: 'previous/activity' }
      }) : null;
      if (previousRecord) write(unavailable.root, 'config/mikit-publish.record.json', previousRecord);
      const before = requests.length;
      const failed = await runCli(unavailable.root, ['publish', 'font']);
      assert.equal(failed.status, 1);
      assert.match(failed.stderr, /\[mikit publish\].*无法读取有效的部门 CDN 映射/);
      assert.doesNotMatch(failed.stderr, /\n\s+at\s/);
      assert.deepEqual(requests.slice(before), [{ method: 'GET', url: '/app/v1/cdn/project-profiles' }]);
      if (previousRecord) assert.equal(fs.readFileSync(publishRecordPath(unavailable.root), 'utf8'), previousRecord, 'mapping failure preserves previous activity evidence');
      else assert.equal(fs.existsSync(publishRecordPath(unavailable.root)), false);
    }
    scenario = 'bad-refresh';
    const refreshFailure = fixture(apiUrl);
    refreshFailure.config.cdnRoot = '';
    configure(refreshFailure.root, refreshFailure.config);
    await assert.rejects(publishAssets({ projectDir: refreshFailure.root, groups: ['font'] }), /上传已成功并核对/);
    assert.equal(JSON.parse(fs.readFileSync(publishRecordPath(refreshFailure.root))).cdnSelection.cdnSource, 'mapping');
    scenario = 'profiles-denied';
    await publishAssets({ projectDir: refreshFailure.root, groups: ['images'] });
    assert.ok(refreshed.urls.every(url => url.startsWith('https://myvideo.99.com/games/my/2026/11/novice/')));

    scenario = 'bad-digest';
    const uploadFailure = fixture(apiUrl);
    uploadFailure.config.cdnRoot = '';
    configure(uploadFailure.root, uploadFailure.config);
    await assert.rejects(publishAssets({ projectDir: uploadFailure.root, groups: ['font'] }), /未提交刷新/);
    assert.equal(JSON.parse(fs.readFileSync(publishRecordPath(uploadFailure.root))).cdnSelection, undefined, 'unverified upload cannot pin a CDN selection');
    scenario = 'success';
    const invalidLocal = fixture(apiUrl);
    invalidLocal.config.cdnRoot = '';
    invalidLocal.config.targets.font[0].source = 'missing';
    configure(invalidLocal.root, invalidLocal.config);
    const beforeLocal = requests.length;
    await assert.rejects(publishAssets({ projectDir: invalidLocal.root, groups: ['font'] }), /发布源不存在/);
    assert.equal(requests.length, beforeLocal, 'local preflight still precedes the mapping request');

    const { root, config } = fixture(apiUrl);
    const original = fs.readFileSync(path.join(root, 'dist/pic/中文.css'));
    const result = await publishAssets({ projectDir: root, groups: ['images', 'media', 'images'] });
    assert.deepEqual(result.groups, ['images', 'media']);
    assert.deepEqual(upload.files.map(file => file.path), ['img/a.png', 'pic/中文.css', 'media/a.mp4']);
    assert.equal(upload.remoteDir, 'my/2026/11/novice');
    assert.deepEqual(refreshed.urls, ['img/', 'pic/', 'media/'].map(dest => config.cdnRoot + dest));
    assert.equal(refreshed.category, 'game');
    assert.deepEqual(fs.readFileSync(path.join(root, 'dist/pic/中文.css')), original);
    assert.equal(result.phase, 'refresh_submitted');
    let record = JSON.parse(fs.readFileSync(publishRecordPath(root)));
    assert.equal(record.lastSuccess.cdnJobId, 'refresh-id');
    assert.equal(fs.existsSync(path.join(root, 'mikit-publish.record.json')), false, 'record stays under config');
    assertSummary(record.lastAttempt, result.files);
    assertSummary(record.lastSuccess, result.files);
    assert.deepEqual(result.files, upload.files.map(({ status, ...file }) => file), 'runtime file evidence remains available');

    const active = publishAssets({ projectDir: root });
    await assert.rejects(publishAssets({ projectDir: root }), /已有发布任务/);
    await active;
    const all = await publishAssets({ projectDir: root });
    assert.equal(all.files.length, 5);
    assert.equal(all.files.some(file => file.path === 'unselected.js'), false);


    const cases = [
      cfg => { cfg.targets.media[0].source = 'dist/missing'; },
      cfg => { cfg.targets.media[0].source = '../outside'; },
      cfg => { cfg.targets.media[0].source = '.'; },
      cfg => { cfg.targets.media[0].source = root; },
      cfg => { cfg.targets.media[0].source = 'F:relative'; },
      cfg => { cfg.targets.media[0].dest = '../outside'; },
      cfg => { cfg.targets.media[0].dest = '/absolute'; },
      cfg => { cfg.targets.media[0].dest = 'C:/outside'; },
      cfg => { cfg.targets.media[0].dest = 'one\\two'; },
      cfg => { cfg.targets.media = []; },
      cfg => { cfg.targets.media = {}; },
      cfg => { cfg.targets.media = [{ source: 'dist/img', dest: 'img' }]; },
      cfg => { cfg.targets.media = [{ source: 'dist/img', dest: 'IMG' }]; },
      cfg => { cfg.apiUrl += '/invalid'; },
      cfg => { cfg.apiUrl = [apiUrl]; },
      cfg => { cfg.apiUrl = 'https://user:pass@example.test/'; },
      cfg => { cfg.remoteDir = '/my/../outside'; },
      cfg => { cfg.remoteDir = ''; },
      cfg => { cfg.cdnRoot = 'https://example.test/path'; },
      cfg => { cfg.cdnRoot += '?query=1'; },
      cfg => { cfg.targets = {}; }
    ];
    const recordBeforePreflight = fs.readFileSync(publishRecordPath(root));
    if (process.platform === 'win32') {
      const rootName = path.basename(root);
      const mixedCaseName = rootName.replace(/[a-z]/gi, (letter, index) => index % 2 ? letter.toUpperCase() : letter.toLowerCase());
      for (const name of new Set([rootName.toUpperCase(), mixedCaseName])) {
        const candidate = structuredClone(config);
        candidate.targets.media[0].source = path.join('..', name) + path.sep;
        assert.notEqual(path.resolve(root, candidate.targets.media[0].source), root);
        assert.equal(path.relative(root, path.resolve(root, candidate.targets.media[0].source)), '');
        assert.throws(() => preparePublish(root, candidate, ['media']), /source 必须位于项目内部的资源目录/, 'case variants of the project root must be rejected');
        configure(root, candidate);
        const before = requests.length;
        await assert.rejects(publishAssets({ projectDir: root, groups: ['media'] }), /source 必须位于项目内部的资源目录/);
        assert.equal(requests.length, before, 'case variants of the project root must not send any request');
        assert.deepEqual(fs.readFileSync(publishRecordPath(root)), recordBeforePreflight);
      }
    }
    for (const modify of cases) {
      const candidate = structuredClone(config);
      modify(candidate);
      configure(root, candidate);
      const before = requests.length;
      await assert.rejects(publishAssets({ projectDir: root }));
      assert.equal(requests.length, before, 'invalid config must not send any request');
      assert.deepEqual(fs.readFileSync(publishRecordPath(root)), recordBeforePreflight);
    }
    configure(root, config);
    for (const protectedName of ['.git', '.svn', 'node_modules', '.GiT', '.SvN', 'NoDe_MoDuLeS']) {
      for (const nested of [false, true]) {
        const protectedFixture = fixture(apiUrl);
        const protectedSource = path.join(protectedFixture.root, 'dist/media', nested ? 'nested/deeper' : '', protectedName);
        fs.mkdirSync(protectedSource, { recursive: true });
        if (nested) write(protectedSource, 'config', 'private metadata');
        write(protectedFixture.root, 'config/mikit-publish.record.json', recordBeforePreflight);
        const matchesProtectedPath = error => /受保护/.test(error.message) && error.message.includes(protectedSource);
        assert.throws(() => preparePublish(protectedFixture.root, protectedFixture.config, []), matchesProtectedPath);
        const before = requests.length;
        await assert.rejects(publishAssets({ projectDir: protectedFixture.root }), matchesProtectedPath);
        if (protectedName === '.git' && nested) {
          const failed = await runCli(protectedFixture.root, ['publish']);
          assert.notEqual(failed.status, 0);
          assert.match(failed.stderr, /\[mikit publish\]/);
          assert.ok(failed.stderr.includes(protectedSource));
        }
        assert.equal(requests.length, before, 'nested protected paths must fail before any network request');
        assert.deepEqual(fs.readFileSync(publishRecordPath(protectedFixture.root)), recordBeforePreflight);
        if (nested) assert.equal(fs.readFileSync(path.join(protectedSource, 'config'), 'utf8'), 'private metadata');
      }
    }
    const allowedFixture = fixture(apiUrl);
    for (const name of ['.git-assets', '.svn-assets', 'node_modules-assets']) write(allowedFixture.root, 'dist/media/nested/' + name + '/asset.txt', 'public asset');
    const allowedPlan = preparePublish(allowedFixture.root, allowedFixture.config, ['media']);
    assert.equal(allowedPlan.files.length, 4, 'similarly named ordinary directories remain publishable');
    await assert.rejects(publishAssets({ projectDir: root, groups: ['unknown'] }), /可用分组/);
    assert.throws(() => preparePublish(root, config, ['unknown']), /可用分组/);
    const extra = structuredClone(config);
    extra.targets = Object.fromEntries(Array.from({ length: 21 }, (_, index) => ['item' + index, [{ source: 'dist/img', dest: 'item' + index }]]));
    assert.throws(() => preparePublish(root, extra, []), /20/);

    const merged = structuredClone(config);
    merged.targets = { combined: [{ source: 'dist/img', dest: 'assets' }, { source: 'dist/pic', dest: 'assets' }] };
    const mergedPlan = preparePublish(root, merged, []);
    assert.deepEqual(mergedPlan.urls, [config.cdnRoot + 'assets/']);
    assert.deepEqual(mergedPlan.files.map(file => file.path), ['assets/a.png', 'assets/中文.css']);
    merged.targets.combined[1].dest = 'ASSETS';
    assert.throws(() => preparePublish(root, merged, []), /远端路径冲突/);
    merged.targets.combined[1].dest = 'assets/a.png';
    assert.throws(() => preparePublish(root, merged, []), /远端路径冲突/);

    write(root, 'crc.txt', '123456789');
    const crcFile = { source: path.join(root, 'crc.txt'), path: 'crc.txt', size: 9, sha256: hash(Buffer.from('123456789')) };
    const crcArchive = createPublishArchive([crcFile], hash);
    assert.equal(crcArchive.readUInt32LE(14), 0xcbf43926, 'standard CRC-32 check vector');
    assert.equal(unzip(crcArchive)[0].sha256, crcFile.sha256);
    write(root, 'crc.txt', 'changed');
    assert.throws(() => createPublishArchive([crcFile], hash), /预检后发生变化/);

    const huge = path.join(root, 'dist/media/huge.bin');
    const handle = fs.openSync(huge, 'w');
    fs.ftruncateSync(handle, 100 * 1024 * 1024 + 1);
    fs.closeSync(handle);
    assert.throws(() => preparePublish(root, config, ['media']), /100 MiB/);
    fs.unlinkSync(huge);

    write(root, 'dist/empty/.keep', '');
    fs.unlinkSync(path.join(root, 'dist/empty/.keep'));
    const empty = structuredClone(config);
    empty.targets.media[0].source = 'dist/empty';
    assert.throws(() => preparePublish(root, empty, ['media']), /没有文件/);
    fs.symlinkSync(path.join(root, 'dist/media'), path.join(root, 'linked'), 'junction');
    const linked = structuredClone(config);
    linked.targets.media[0].source = 'linked';
    assert.throws(() => preparePublish(root, linked, ['media']), /符号链接/);

    for (const mode of ['bad-digest', 'bad-size', 'bad-count', 'wrong-remote', 'duplicate-file', 'ftp-failed', 'wrong-job', 'queued', 'drop-upload', 'redirect', 'business-error', 'missing-upload-id']) {
      scenario = mode;
      const before = requests.length;
      await assert.rejects(publishAssets({ projectDir: root, uploadWait: 40, pollInterval: 5 }), /未提交刷新/);
      assert.equal(requests.slice(before).some(request => request.url.endsWith('/refresh-jobs')), false);
      assert.equal(requests.slice(before).filter(request => request.method === 'POST').length, 1, 'must not retry POST');
      record = JSON.parse(fs.readFileSync(publishRecordPath(root)));
      assertSummary(record.lastAttempt, all.files);
      assert.equal(record.lastAttempt.uploadVerified, false);
      assert.equal(typeof record.lastAttempt.error, 'string');
      assertSummary(record.lastSuccess, all.files);
      assert.equal(record.lastSuccess.releaseId, all.releaseId);
    }
    for (const mode of ['bad-refresh', 'refresh-failed', 'refresh-missing-id', 'drop-refresh']) {
      scenario = mode;
      const before = requests.length;
      await assert.rejects(publishAssets({ projectDir: root }), /上传已成功并核对，刷新未确认成功/);
      assert.equal(requests.slice(before).filter(request => request.url.endsWith('/refresh-jobs')).length, 1);
      record = JSON.parse(fs.readFileSync(publishRecordPath(root)));
      assert.equal(record.lastAttempt.uploadVerified, true);
      assertSummary(record.lastAttempt, all.files);
      assert.equal(typeof record.lastAttempt.error, 'string');
      assertSummary(record.lastSuccess, all.files);
      assert.equal(record.lastSuccess.releaseId, all.releaseId, 'failed refresh preserves previous successful release');
    }
    scenario = 'success';
    config.cdnRoot = 'https://cdn.example.test/活动/';
    config.targets = { styles: [{ source: 'dist/pic', dest: '样式' }] };
    configure(root, config);
    const success = await runCli(root, ['publish', 'styles']);
    assert.equal(success.status, 0, success.stderr);
    assert.match(success.stdout, /\[mikit publish\].*CDN 刷新已提交/);
    assert.match(success.stdout, /实际生效待验证/);
    assert.equal(refreshed.category, 'volcengine');
    assert.match(refreshed.urls[0], /%E6%A0%B7%E5%BC%8F\/$/);
    const failed = await runCli(root, ['publish', 'missing']);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /\[mikit publish\].*可用分组/);
    assert.doesNotMatch(failed.stderr, /\n\s+at\s/);
    scenario = 'refresh-failed';
    const failedRefresh = await runCli(root, ['publish']);
    assert.equal(failedRefresh.status, 1);
    assert.match(failedRefresh.stderr, /\[mikit publish\].*上传已成功并核对/);
    assert.doesNotMatch(failedRefresh.stderr, /\n\s+at\s/);
    const help = await runCli(root, ['publish', '--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /publish \[.*groups/);
    console.log('asset-publisher tests passed');
  } finally {
    await new Promise(resolve => server.close(resolve));
    for (const root of fixtures) {
      const absolute = path.resolve(root);
      assert(activeRoots.has(absolute) && path.dirname(absolute) === fs.realpathSync(os.tmpdir()));
      fs.rmSync(absolute, { recursive: true, force: true });
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
