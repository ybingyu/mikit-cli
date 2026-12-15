'use strict';

const { createSSIIncludePattern, resolveSSIIncludePath } = require('./ssi-include');
const { HTMLParser } = require('html-minifier/src/htmlparser');
const fs = require('node:fs');
const path = require('node:path');
const { isPathWithin } = require('./path-safety');

const DEFAULT_PUBLISH_API = 'http://172.24.143.126:8051';
const PUBLIC_CDN_BASE = 'https://wjdown.99.com/games/';
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const isBlank = value => value === undefined || (typeof value === 'string' && !value.trim());

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function validateCdnRoot(value) {
  let url;
  try { url = new URL(value); } catch (_) { throw new Error('CDN 地址必须是完整 HTTP(S) 地址。'); }
  requireValue(typeof value === 'string' && ['http:', 'https:'].includes(url.protocol) &&
    !url.username && !url.password && !url.search && !url.hash && url.pathname.endsWith('/'),
    'CDN 活动地址必须是以 / 结尾的完整 HTTP(S) 地址，不能包含账号、查询参数或 fragment。');
  return url.href;
}

function validateProfiles(data) {
  requireValue(object(data) && data.schemaVersion === 1 && Array.isArray(data.profiles) && data.profiles.length,
    '部门 CDN 项目映射版本无效或映射为空。');
  const ids = new Set();
  const prefixes = new Map();
  const hosts = new Map();
  for (const row of data.profiles) {
    requireValue(object(row) && Object.keys(row).sort().join(',') === 'cdnBaseUrl,ftpBasePrefixes,name,projectId,resourceHosts', '部门 CDN 项目映射字段无效。');
    requireValue(typeof row.projectId === 'string' && /^[a-z][a-z0-9_-]*$/.test(row.projectId) && !ids.has(row.projectId), '部门 CDN 项目 ID 重复或无效。');
    ids.add(row.projectId);
    requireValue(typeof row.name === 'string' && row.name.trim() === row.name && row.name, '部门 CDN 项目名称无效。');
    for (const field of ['ftpBasePrefixes', 'resourceHosts']) {
      const items = row[field];
      requireValue(Array.isArray(items) && items.length && items.every(item => typeof item === 'string' && item && item.trim() === item) && new Set(items).size === items.length,
        '部门 CDN 项目映射 ' + field + ' 无效。');
    }
    for (const prefix of row.ftpBasePrefixes) {
      requireValue(/^[^\\/%?#\s]+(?:\/[^\\/%?#\s]+)*$/.test(prefix) && prefix.split('/').every(part => part !== '.' && part !== '..'), '部门 CDN FTP 目录前缀无效。');
      for (const [existing, owner] of prefixes) {
        requireValue(owner === row.projectId || !(prefix === existing || prefix.startsWith(existing + '/') || existing.startsWith(prefix + '/')), '部门 CDN FTP 目录前缀跨项目冲突。');
      }
      prefixes.set(prefix, row.projectId);
    }
    for (const host of row.resourceHosts) {
      requireValue(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) && (!hosts.has(host) || hosts.get(host) === row.projectId), '部门 CDN 资源域名冲突或无效。');
      hosts.set(host, row.projectId);
    }
    const base = validateCdnRoot(row.cdnBaseUrl);
    const url = new URL(base);
    requireValue(url.protocol === 'https:' && !url.port && /^[a-z0-9.-]+\.[a-z0-9.-]+$/.test(url.hostname) &&
      base === row.cdnBaseUrl && !/[\\\s]|%(?![a-f\d]{2})|%2[ef]|%5c/i.test(row.cdnBaseUrl) && !url.pathname.startsWith('//'), '部门 CDN 基础地址无效或未规范化。');
  }
  return data.profiles;
}

function sourceEvidence(projectDir, profiles) {
  const root = path.join(projectDir, 'wwwroot');
  try {
    const info = fs.lstatSync(root);
    if (!info.isDirectory() || info.isSymbolicLink()) return [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const hosts = new Map(profiles.flatMap(row => row.resourceHosts.map(host => [host, row.projectId])));
  const evidence = [];
  const seen = new Set();
  function visit(filename) {
    if (!isPathWithin(root, filename) || seen.has(filename) || seen.size >= 200) return;
    let current = root;
    for (const part of path.relative(root, filename).split(path.sep)) {
      current = path.join(current, part);
      try { if (fs.lstatSync(current).isSymbolicLink()) return; } catch (error) {
        if (error.code === 'ENOENT') return;
        throw error;
      }
    }
    const info = fs.statSync(filename);
    if (!info.isFile() || info.size > 1024 * 1024) return;
    seen.add(filename);
    const content = fs.readFileSync(filename, 'utf8');
    const file = path.relative(projectDir, filename).split(path.sep).join('/');
    function add(projectId, strength) { evidence.push({ projectId, strength, file }); }
    function matchNames(text, strength) {
      for (const row of profiles) {
        if (text.includes(row.name) && !profiles.some(other => other.name !== row.name && other.name.includes(row.name) && text.includes(other.name))) {
          add(row.projectId, strength);
        }
      }
    }
    let heading = null;
    let ignoredDepth = 0;
    const ignoredTags = new Set(['script', 'style', 'template', 'textarea']);
    HTMLParser(content, {
      html5: true,
      continueOnParseError: true,
      start(tag, attrs, unary) {
        tag = tag.toLowerCase();
        if (ignoredDepth) {
          if (!unary && ignoredTags.has(tag)) ignoredDepth++;
          return;
        }
        const attributes = Object.fromEntries(attrs.map(attr => [attr.name.toLowerCase(), attr.value || '']));
        for (const value of Object.values(attributes)) {
          for (const match of value.matchAll(/(?:https?:)?\/\/([^/\s"'<>:]+)/gi)) {
            const host = match[1].toLowerCase();
            if (hosts.has(host)) add(hosts.get(host), 'support');
          }
        }
        if (tag === 'script' && /^(?:https?:)?\/\//i.test(attributes.src || '')) {
          let url;
          try { url = new URL(attributes.src, 'https://source.invalid/'); } catch (_) { /* Unusable script URL. */ }
          if (url && hosts.has(url.hostname) && url.pathname.toLowerCase().startsWith('/script/public.js')) add(hosts.get(url.hostname), 'strong');
        }
        if (tag === 'meta' && [attributes.name, attributes.property].some(name => /^(keywords|description|og:title)$/i.test(name))) {
          matchNames(attributes.content || '', 'support');
        }
        if (!unary && ignoredTags.has(tag)) ignoredDepth++;
        if (!unary && (tag === 'title' || tag === 'h1')) heading = { tag, text: '' };
      },
      chars(text) {
        if (heading && !ignoredDepth) heading.text += text;
      },
      end(tag) {
        tag = tag.toLowerCase();
        if (ignoredDepth) {
          if (ignoredTags.has(tag)) ignoredDepth--;
        } else if (heading && heading.tag === tag) {
          matchNames(heading.text, 'strong');
          heading = null;
        }
      },
      comment(body) {
        if (ignoredDepth) return;
        const directive = '<!--' + body + '-->';
        const match = createSSIIncludePattern().exec(directive);
        if (match && match[0] === directive) visit(resolveSSIIncludePath(match[1], match[2], path.dirname(filename), root));
      }
    });
  }
  for (const name of fs.readdirSync(root).sort()) {
    if (/\.(?:s?html?|htm)$/i.test(name)) visit(path.join(root, name));
  }
  return evidence;
}

async function resolvePublishCdn({ projectDir, apiUrl, remoteDir, cdnRoot, saved, request, log = () => {} }) {
  const warnFallback = () => log('未匹配到项目映射，使用 wjdown 公共 CDN；请核对该活动是否适用公共域名。');
  if (!isBlank(cdnRoot)) return { cdnRoot: validateCdnRoot(cdnRoot), cdnSource: 'config', projectId: null };
  if (object(saved) && saved.apiUrl === apiUrl && saved.remoteDir === remoteDir) {
    requireValue(['mapping', 'fallback', 'config'].includes(saved.cdnSource) &&
      (saved.cdnSource !== 'mapping' || (typeof saved.projectId === 'string' && saved.projectId)), '已保存的 CDN 选择无效，请核对发布记录或明确配置访问地址。');
    const root = validateCdnRoot(saved.cdnRoot);
    if (saved.cdnSource === 'fallback') {
      requireValue(root === new URL(remoteDir.split('/').map(encodeURIComponent).join('/') + '/', PUBLIC_CDN_BASE).href, '已保存的公共 CDN 地址不匹配，请核对发布记录。');
      warnFallback();
    }
    return { cdnRoot: root, cdnSource: saved.cdnSource, projectId: saved.projectId || null };
  }
  let profiles;
  try { profiles = validateProfiles(await request('GET', '/app/v1/cdn/project-profiles')); } catch (error) {
    throw new Error('无法读取有效的部门 CDN 映射，尚未上传。请核对发布服务和来源 IP 白名单，或提供活动 CDN 访问地址；' + error.message);
  }
  const prefixIds = new Set(profiles.filter(row => row.ftpBasePrefixes.some(prefix => remoteDir === prefix || remoteDir.startsWith(prefix + '/'))).map(row => row.projectId));
  const evidence = sourceEvidence(projectDir, profiles);
  const strongIds = new Set(evidence.filter(item => item.strength === 'strong').map(item => item.projectId));
  const supportIds = new Set(evidence.filter(item => item.strength === 'support').map(item => item.projectId));
  const projectId = [...prefixIds][0] || [...strongIds][0] || null;
  requireValue(prefixIds.size <= 1 && strongIds.size <= 1 &&
    (!projectId || ((!strongIds.size || strongIds.has(projectId)) && (!supportIds.size || strongIds.size || supportIds.has(projectId)))),
    'FTP 目录与项目源码指向不同项目，尚未上传。请确认活动所属项目，或明确提供活动 CDN 访问地址。');
  const profile = profiles.find(row => row.projectId === projectId);
  if (!profile) warnFallback();
  const root = new URL(remoteDir.split('/').map(encodeURIComponent).join('/') + '/', profile ? profile.cdnBaseUrl : PUBLIC_CDN_BASE).href;
  log('CDN 活动地址：' + root + (profile ? '（' + profile.name + '）' : ''));
  return { cdnRoot: root, cdnSource: profile ? 'mapping' : 'fallback', projectId };
}

module.exports = { DEFAULT_PUBLISH_API, isBlank, resolvePublishCdn };
