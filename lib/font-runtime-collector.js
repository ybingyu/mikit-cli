'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseGeneratedContent } = require('./font-generated-content');
const { faceCharacterKey, addFaceCharacters } = require('./font-face-matcher');

function normalizeRuntimeFontFamily(value) {
  return value
    .split(',')[0]
    .trim()
    .replace(/^['"]|['"]$/g, '');
}

function extractTextRecords() {
  const records = [];
  const availableFaces = document.fonts ? Array.from(document.fonts, (face) => ({
    family: face.family.replace(/^['"]|['"]$/g, ''), weight: face.weight, style: face.style,
  })) : undefined;
  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
  );
  let node = walker.nextNode();

  while (node) {
    const parent = node.parentElement;
    if (parent && !parent.closest('script,style,noscript')) {
      const text = node.nodeValue.replace(/\s+/g, ' ').trim();
      if (text) {
        const style = getComputedStyle(parent);
        records.push({
          text,
          fontFamily: style.fontFamily,
          fontWeight: style.fontWeight,
          fontStyle: style.fontStyle,
          ...(availableFaces ? { availableFaces } : {}),
        });
      }
    }
    node = walker.nextNode();
  }

  for (const element of [document.body, ...document.querySelectorAll('body *')]) {
    if (!element || element.closest('script,style,noscript')) continue;
    for (const pseudo of ['::before', '::after']) {
      const style = getComputedStyle(element, pseudo);
      if (!style.content || /^(?:none|normal)$/i.test(style.content)) continue;
      records.push({
        text: style.content, generatedContent: true,
        attributes: Object.fromEntries(Array.from(element.attributes, (attribute) => [attribute.name, attribute.value])),
        fontFamily: style.fontFamily, fontWeight: style.fontWeight, fontStyle: style.fontStyle,
        ...(availableFaces ? { availableFaces } : {}),
      });
    }
  }
  return records;
}

function addRecords(
  records,
  canonicalFamilies,
  charactersByFamily,
  pageUrl,
  outputByFamily,
) {
  if (!Array.isArray(records)) {
    throw new Error(`运行时字体页面数据必须是数组（${pageUrl}）`);
  }

  records.forEach((record, index) => {
    if (
      !record ||
      typeof record !== 'object' ||
      typeof record.text !== 'string' ||
      typeof record.fontFamily !== 'string'
    ) {
      throw new Error(
        `运行时字体页面数据无效（${pageUrl}，第 ${index + 1} 项）：` +
          'text 和 fontFamily 必须是字符串',
      );
    }

    const normalizedFamily = normalizeRuntimeFontFamily(record.fontFamily);
    const canonicalFamily = canonicalFamilies.get(
      normalizedFamily.toLowerCase(),
    );
    if (!canonicalFamily) {
      return;
    }

    const characters = charactersByFamily.get(canonicalFamily);
    const charactersSeenBeforeRecord = new Set(characters);
    for (const character of Array.from(record.text)) {
      if (
        outputByFamily &&
        !charactersSeenBeforeRecord.has(character)
      ) {
        outputByFamily.get(canonicalFamily).push(character);
      }
      characters.add(character);
    }
  });
}

function getBrowserExecutableCandidates(
  platform = process.platform,
  env = process.env,
) {
  if (platform === 'win32') {
    const chromeSegments = ['Google', 'Chrome', 'Application', 'chrome.exe'];
    const edgeSegments = ['Microsoft', 'Edge', 'Application', 'msedge.exe'];
    const localAppData = env.LOCALAPPDATA;
    const programFiles = env.PROGRAMFILES;
    const programFilesX86 = env['PROGRAMFILES(X86)'];

    return [
      localAppData && path.win32.join(localAppData, ...chromeSegments),
      programFiles && path.win32.join(programFiles, ...chromeSegments),
      programFilesX86 && path.win32.join(programFilesX86, ...chromeSegments),
      localAppData && path.win32.join(localAppData, ...edgeSegments),
      programFiles && path.win32.join(programFiles, ...edgeSegments),
      programFilesX86 && path.win32.join(programFilesX86, ...edgeSegments),
    ].filter(Boolean);
  }

  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ];
  }

  if (platform === 'linux') {
    return [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
    ];
  }

  return [];
}

function resolveBrowserExecutable(config = {}, dependencies = {}) {
  const env = dependencies.env || process.env;
  const existsSync = dependencies.existsSync || fs.existsSync;
  const platform = dependencies.platform || process.platform;

  if (config.browserExecutable) {
    return config.browserExecutable;
  }

  if (env.MIKIT_BROWSER_EXECUTABLE) {
    const environmentPath = path.resolve(env.MIKIT_BROWSER_EXECUTABLE);
    if (!existsSync(environmentPath)) {
      throw new Error(
        `MIKIT_BROWSER_EXECUTABLE 浏览器文件不存在: ${environmentPath}`,
      );
    }
    return environmentPath;
  }

  const candidates = dependencies.candidates ||
    getBrowserExecutableCandidates(platform, env);
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error('未找到可用的 Chrome 或 Edge 浏览器');
}

async function launchInstalledBrowser(chromium, executablePath) {
  return chromium.launch({
    headless: true,
    executablePath,
  });
}

async function collectRuntimeFontCharacters(config, dependencies = {}) {
  const canonicalFamilies = new Map();
  const charactersByFamily = new Map();
  const outputByFamily = new Map();
  const fontFaces = config.fontFaces || [];
  const charactersByFace = Object.fromEntries(fontFaces.filter((face) => face.key !== null)
    .map((face) => [faceCharacterKey(face.key), new Set()]));
  const onWarning = dependencies.onWarning || console.warn;
  const warnedFontResponses = new Set();

  for (const family of config.fontFamilies) {
    canonicalFamilies.set(family.toLowerCase(), family);
    charactersByFamily.set(family, new Set());
    outputByFamily.set(family, []);
  }

  const chromium = dependencies.chromium || require('playwright-core').chromium;
  const executablePath = resolveBrowserExecutable(config, dependencies);
  let browser;
  let operationError;

  try {
    browser = await launchInstalledBrowser(chromium, executablePath);
    const page = await browser.newPage();

    page.on('console', (message) => {
      if (message.type() !== 'error') {
        return;
      }

      const messageText = message.text();
      if (/^Failed to load resource:/i.test(messageText)) {
        return;
      }

      onWarning(`[mikit font] 页面控制台错误：${messageText}`);
    });

    page.on('response', (response) => {
      const status = response.status();
      if (status < 400 || response.request().resourceType() !== 'font') {
        return;
      }

      const responseUrl = response.url();
      const warningKey = `${status} ${responseUrl}`;
      if (warnedFontResponses.has(warningKey)) {
        return;
      }

      warnedFontResponses.add(warningKey);
      onWarning(
        `[mikit font] 字体资源加载失败：HTTP ${status} ${responseUrl}`,
      );
    });

    for (const pageUrl of config.pages) {
      try {
        const response = await page.goto(pageUrl, {
          waitUntil: 'domcontentloaded',
          timeout: config.timeout,
        });
        if (response && !response.ok()) {
          throw new Error(`HTTP ${response.status()}`);
        }

        if (config.waitFor) {
          await page.waitForSelector(config.waitFor, {
            state: 'attached',
            timeout: config.timeout,
          });
        }
        if (config.wait > 0) {
          await page.waitForTimeout(config.wait);
        }

        const extracted = await page.evaluate(extractTextRecords);
        const records = Array.isArray(extracted) ? extracted.flatMap((record) => {
          if (!record?.generatedContent || typeof record.text !== 'string') return [record];
          const parsed = parseGeneratedContent(record.text, (name) =>
            Object.prototype.hasOwnProperty.call(record.attributes || {}, name) ? [record.attributes[name]] : undefined);
          return parsed.texts.filter(Boolean).map((text) => ({ ...record, text }));
        }) : extracted;
        addRecords(
          records,
          canonicalFamilies,
          charactersByFamily,
          pageUrl,
          outputByFamily,
        );
        for (const record of records) {
          const family = canonicalFamilies.get(normalizeRuntimeFontFamily(record.fontFamily).toLowerCase());
          if (family) addFaceCharacters(charactersByFace, fontFaces, { ...record, family });
        }
      } catch (error) {
        throw new Error(
          `运行时字体页面提取失败（${pageUrl}）：${error.message}`,
        );
      }
    }

    const result = {};
    for (const [family, outputCharacters] of outputByFamily) {
      result[family] = outputCharacters.join('');
    }
    for (const [key, characters] of Object.entries(charactersByFace)) result[key] = [...characters].join('');
    return result;
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch (closeError) {
        if (operationError) {
          operationError.message +=
            `；关闭浏览器失败：${closeError.message}`;
          operationError.closeError = closeError;
        } else {
          throw new Error(
            `关闭运行时字体浏览器失败：${closeError.message}`,
            { cause: closeError },
          );
        }
      }
    }
  }
}

module.exports = {
  normalizeRuntimeFontFamily,
  extractTextRecords,
  addRecords,
  getBrowserExecutableCandidates,
  resolveBrowserExecutable,
  launchInstalledBrowser,
  collectRuntimeFontCharacters,
};
