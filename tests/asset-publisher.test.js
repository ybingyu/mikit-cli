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

const hash = content => crypto.createHash('sha256').update(content).digest('hex');
const cli = path.resolve(__dirname, '../bin/mikit.js');
const activeRoots = new Set();
const fixtures = [];
const requests = [];
let scenario;
let upload;
let refreshed;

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
