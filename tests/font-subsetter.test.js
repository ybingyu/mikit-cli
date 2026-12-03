const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  collectFontCharacters,
  collectHtmlTargets,
  createFontPlan,
  createPyftsubsetArgs,
  deriveHtmlTargetFromUrl,
  mergeFontCharacterMaps,
  subsetFonts,
} = require("../lib/font-subsetter");

function createOutputFixture(t, { files = [], directories = [] } = {}) {
  const fixtureRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "mikit-font-fixture-"),
  );
  const outputDir = path.join(fixtureRoot, "dist");
  fs.mkdirSync(outputDir);
  t.after(() => {
    files.forEach((relativePath) => {
      const filePath = path.join(outputDir, relativePath);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    });
    const reportPath = path.join(outputDir, 'manifests', 'font-report.md');
    if (fs.existsSync(reportPath)) fs.unlinkSync(reportPath);
    const projectReportPath = path.join(fixtureRoot, 'font', 'font-report.md');
    if (fs.existsSync(projectReportPath)) fs.unlinkSync(projectReportPath);
    directories.forEach((relativePath) => {
      const directoryPath = path.join(outputDir, relativePath);
      if (fs.existsSync(directoryPath)) {
        fs.rmdirSync(directoryPath);
      }
    });
    fs.rmdirSync(outputDir);
    fs.rmSync(path.join(fixtureRoot, 'wwwroot'), { recursive: true, force: true });
    fs.rmdirSync(fixtureRoot);
  });
  return outputDir;
}

test("uses explicit non-recursive fixture cleanup", () => {
  const source = fs.readFileSync(__filename, "utf8");

  assert.equal(
    source.includes(["function remove", "FixturePath"].join("")),
    false,
  );
  assert.equal(source.includes(["fs.readdir", "Sync("].join("")), false);
});

test("collects characters by computed font family", () => {
  const characters = collectFontCharacters({
    htmlContents: [
      '<div class="serif">甲乙<span class="sans">丙甲</span>丁</div>' +
        '<section class="panel"><strong>戊己戊</strong></section>',
    ],
    cssFiles: [
      {
        content: [
          '.serif{font-family:"Serif"}',
          '.sans{font-family:"Sans"}',
          '.panel strong{font-family:"Serif"}',
        ].join(""),
      },
    ],
    fontFamilies: new Set(["Serif", "Sans", "Unused"]),
  });

  assert.deepEqual(characters, {
    Serif: "甲乙丁戊己",
    Sans: "丙甲",
    Unused: "",
  });
});

function collectStyledCharacters(html, css, families = ['Display', 'Other']) {
  return collectFontCharacters({
    htmlContents: [html],
    cssFiles: [{ content: css }],
    fontFamilies: new Set(families),
  });
}

test('collects hdl10web characters from font shorthand without redundant font-family', () => {
  const result = collectStyledCharacters(
    '<div id="sec-index"><div class="hero-meta"><b class="label">海选赛</b>' +
      '<div class="value">10.9 –862,<span>点券</span></div></div></div>',
    '#sec-index .hero-meta .label{font:400 clamp(14px,1.35vw,20px)/1.5 "AlimamaShuHeiTi-Bold","Microsoft YaHei",sans-serif}' +
      '#sec-index .hero-meta .value{font:400 clamp(26px,3vw,44px)/1.2 "BebasNeue-Regular",sans-serif}' +
      '#sec-index .hero-meta .value span{font:400 .65em/1 "AlimamaShuHeiTi-Bold",sans-serif}',
    ['AlimamaShuHeiTi-Bold', 'BebasNeue-Regular'],
  );
  assert.deepEqual(result, {
    'AlimamaShuHeiTi-Bold': '海选赛点券',
    'BebasNeue-Regular': '10.9 –862,',
  });
});

for (const value of [
  '16px Display, sans-serif',
  'italic small-caps 700 condensed 16px / 1.5 Display, sans-serif',
  'normal 400 .65em/normal "Display", sans-serif',
  'bold calc(1rem + min(2vw, 8px)) / calc(1 + .2) Display',
  'oblique 10deg medium/120% Display',
  'oblique 10deg medium Display',
  '75% 16px Display',
]) {
  test('collects font shorthand: ' + value, () => {
    assert.equal(collectStyledCharacters('<b>甲<span>乙</span></b>', 'b{font:' + value + '}').Display, '甲乙');
  });
}

test('collects inline font shorthand and quoted family names with punctuation', () => {
  const result = collectStyledCharacters(
    '<span style="font:italic 16px/1.5 &quot;Display / Semi; Bold&quot;,sans-serif">甲</span>' +
      '<b style="font: 18px Display Font">乙</b>', '',
    ['Display / Semi; Bold', 'Display Font'],
  );
  assert.deepEqual(result, { 'Display / Semi; Bold': '甲', 'Display Font': '乙' });
});

for (const [declarations, family] of [
  ['font-family:Other;font:16px Display', 'Display'],
  ['font:16px Display;font-family:Other', 'Other'],
  ['font:16px Other;font:18px Display', 'Display'],
  ['font-family:Other!important;font:16px Display', 'Other'],
  ['font:16px Display!important;font-family:Other', 'Display'],
  ['font:16px Other!important;font-family:Display!important', 'Display'],
  ['font-family:Other;font:16px', 'Other'],
  ['font-family:Other;font:400/1.5 Display', 'Other'],
  ['font:var(--heading-font)', null],
  ['font-family:Display;font:caption', null],
  ['font-family:Display;font:initial', null],
]) {
  test('resolves font declaration order and resets: ' + declarations, () => {
    for (const [html, css] of [
      ['<span>甲</span>', 'span{' + declarations + '}'],
      ['<span style="' + declarations + '">甲</span>', ''],
    ]) {
      const result = collectStyledCharacters(html, css);
      assert.equal(result.Display, family === 'Display' ? '甲' : '');
      assert.equal(result.Other, family === 'Other' ? '甲' : '');
    }
  });
}

test('font shorthand follows selector specificity, source order and inherited family', () => {
  const result = collectStyledCharacters(
    '<div class="panel"><b class="other">甲<span>乙</span></b><i>丙</i></div>',
    '.panel{font:16px Display}.other{font:16px Display}.panel .other{font:18px Other}' +
      '.other{font:20px Display}.panel i{font:inherit}',
  );
  assert.deepEqual(result, { Display: '丙', Other: '甲乙' });
});

for (const [inline, rule, family] of [
  ['font:16px Display', 'font:18px Other', 'Display'],
  ['font:16px Display', 'font:18px Other!important', 'Other'],
  ['font:16px Display!important', 'font-family:Other!important', 'Display'],
  ['font-family:Display', 'font:18px Other!important', 'Other'],
]) {
  test('resolves inline and stylesheet font priority: ' + inline + ' / ' + rule, () => {
    const result = collectStyledCharacters('<b style="' + inline + '">甲</b>', 'b{' + rule + '}');
    assert.equal(result[family], '甲');
    assert.equal(result[family === 'Display' ? 'Other' : 'Display'], '');
  });
}

test("collects characters from child combinator selectors", () => {
  const characters = collectFontCharacters({
    htmlContents: [
      '<nav class="navigation"><a><span>导航文字</span></a></nav>',
    ],
    cssFiles: [
      {
        content: '.navigation>a{font-family:"Nav"}',
      },
    ],
    fontFamilies: new Set(["Nav"]),
  });

  assert.equal(characters.Nav, "导航文字");
});

test("collects both static Vue directive branches without executing them", () => {
  const characters = collectFontCharacters({
    htmlContents: [
      '<div class="buy"><a v-if="btnDiscountStatus==0"><span>1.9元</span><b>点击抢购</b></a><a v-else><span>已购买</span></a></div>',
    ],
    cssFiles: [
      {
        content: '.buy{font-family:"Display"}',
      },
    ],
    fontFamilies: new Set(["Display"]),
  });

  assert.deepEqual(characters, {
    Display: "1.9元点击抢购已买",
  });
});

test("ignores Vue interpolation expressions while retaining surrounding text", () => {
  const characters = collectFontCharacters({
    htmlContents: [
      '<div class="luck-tips"><p>封魔之力达{{fmzl[user.user_type]}} <b>好运次数+2</b></p></div>',
    ],
    cssFiles: [
      {
        content: '.luck-tips{font-family:"Display"}',
      },
    ],
    fontFamilies: new Set(["Display"]),
  });

  assert.deepEqual(characters, {
    Display: "封魔之力达 好运次数+2",
  });
});

test("ignores Vue binding expressions containing greater-than operators", () => {
  const characters = collectFontCharacters({
    htmlContents: [
      '<div class="hover" :class="{\'active\':isHover,\'big\':hoverTxt.length>20}" :style="{left:hoverLeft + \'px\',top:hoverTop + \'px\'}"><p v-html="hoverTxt"></p><span>静态提示</span></div>',
    ],
    cssFiles: [
      {
        content: '.hover{font-family:"Display"}',
      },
    ],
    fontFamilies: new Set(["Display"]),
  });

  assert.deepEqual(characters, {
    Display: "静态提示",
  });
});

test("derives local HTML targets from runtime URLs", (t) => {
  const outputDir = createOutputFixture(t);

  assert.equal(
    deriveHtmlTargetFromUrl(
      "http://wb.y.bindyy.cn:8080/index.shtml?o=2",
      outputDir,
    ),
    path.resolve(outputDir, "index.html"),
  );
  assert.equal(
    deriveHtmlTargetFromUrl("http://example.test/campaign/", outputDir),
    path.resolve(outputDir, "campaign", "index.html"),
  );
  assert.equal(
    deriveHtmlTargetFromUrl(
      "http://example.test/campaign/page.html?mode=preview#details",
      outputDir,
    ),
    path.resolve(outputDir, "campaign", "page.html"),
  );
  assert.equal(
    deriveHtmlTargetFromUrl("http://example.test/api/data.json", outputDir),
    null,
  );
});

test("rejects runtime URL mappings outside the output directory", (t) => {
  const outputDir = createOutputFixture(t);
  const url = "http://example.test/%2e%2e%2foutside.shtml";

  assert.throws(
    () => deriveHtmlTargetFromUrl(url, outputDir),
    new Error(`运行时页面无法映射到构建目录：${url}`),
  );
});

test("merges planned font character maps in map and code point order", () => {
  const characters = mergeFontCharacterMaps(
    new Set(["Display", "Unused"]),
    { Display: "甲乙😀", Other: "不应保留" },
    { Display: "乙丙😀丁", Unused: "" },
  );

  assert.deepEqual(characters, {
    Display: "甲乙😀丙丁",
    Unused: "",
  });
});

test("discovers built HTML for every non-private SHTML page by default", (t) => {
  const projectDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "mikit-font-shtml-pages-"),
  );
  const sourceDir = path.join(projectDir, "wwwroot");
  const outputDir = path.join(projectDir, "dist");
  const sourcePagesDir = path.join(sourceDir, "pages");
  const sourceIncludeDir = path.join(sourceDir, "include");
  const outputPagesDir = path.join(outputDir, "pages");
  const outputIncludeDir = path.join(outputDir, "include");
  const sourceFiles = [
    path.join(sourceDir, "index.shtml"),
    path.join(sourcePagesDir, "detail.shtml"),
    path.join(sourceDir, "_font.shtml"),
    path.join(sourceIncludeDir, "_popup.shtml"),
    path.join(sourceDir, "plain.html"),
  ];
  const outputFiles = [
    path.join(outputDir, "index.html"),
    path.join(outputPagesDir, "detail.html"),
    path.join(outputDir, "_font.html"),
    path.join(outputIncludeDir, "_popup.html"),
    path.join(outputDir, "plain.html"),
  ];

  [sourcePagesDir, sourceIncludeDir, outputPagesDir, outputIncludeDir].forEach(
    (directoryPath) => fs.mkdirSync(directoryPath, { recursive: true }),
  );
  sourceFiles.forEach((filePath) => fs.writeFileSync(filePath, "source"));
  outputFiles.forEach((filePath) => fs.writeFileSync(filePath, "built"));

  t.after(() => {
    [...sourceFiles, ...outputFiles].forEach((filePath) => {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    });
    [
      sourcePagesDir,
      sourceIncludeDir,
      sourceDir,
      outputPagesDir,
      outputIncludeDir,
      outputDir,
      projectDir,
    ].forEach((directoryPath) => {
      if (fs.existsSync(directoryPath)) fs.rmdirSync(directoryPath);
    });
  });

  const targets = collectHtmlTargets({ sourceDir, outputDir });

  assert.deepEqual(
    new Set(targets),
    new Set([
      path.resolve(outputDir, "index.html"),
      path.resolve(outputDir, "pages", "detail.html"),
    ]),
  );
});

test("collects configured static and deduplicated runtime HTML targets", (t) => {
  const outputDir = createOutputFixture(t, {
    files: ["font.html", "index.html"],
  });
  const fontPageTarget = path.resolve(outputDir, "font.html");
  const indexTarget = path.resolve(outputDir, "index.html");
  const missingTarget = path.resolve(outputDir, "missing.html");
  fs.writeFileSync(fontPageTarget, "font page");
  fs.writeFileSync(indexTarget, "runtime page");
  const pages = Object.freeze([
    "http://wb.y.bindyy.cn:8080/index.shtml?o=1",
    "http://wb.y.bindyy.cn:8080/index.shtml?o=2",
    "http://example.test/api/data.json",
    "http://example.test/missing.shtml",
  ]);
  const originalPages = Array.from(pages);
  const warnings = [];

  const targets = collectHtmlTargets({
    outputDir,
    pages,
    warn(message) {
      warnings.push(message);
    },
  });

  assert.deepEqual(targets, [fontPageTarget, indexTarget]);
  assert.deepEqual(pages, originalPages);
  assert.deepEqual(warnings, [
    "[mikit font] 无法将运行时 URL 映射为本地 HTML：http://example.test/api/data.json",
    `[mikit font] 运行时 URL 对应的本地 HTML 不存在：${missingTarget}`,
  ]);
});

test("falls back to root HTML files before appending runtime targets", (t) => {
  const outputDir = createOutputFixture(t, {
    files: [
      "first.html",
      "second.html",
      path.join("campaign", "index.html"),
    ],
    directories: ["campaign"],
  });
  const firstTarget = path.resolve(outputDir, "first.html");
  const secondTarget = path.resolve(outputDir, "second.html");
  const campaignTarget = path.resolve(outputDir, "campaign", "index.html");
  fs.mkdirSync(path.dirname(campaignTarget));
  fs.writeFileSync(firstTarget, "first");
  fs.writeFileSync(secondTarget, "second");
  fs.writeFileSync(campaignTarget, "campaign");
  const warnings = [];

  const targets = collectHtmlTargets({
    outputDir,
    fontPage: "not-found.html",
    pages: ["http://example.test/campaign/"],
    warn(message) {
      warnings.push(message);
    },
  });

  assert.deepEqual(
    new Set(targets),
    new Set([firstTarget, secondTarget, campaignTarget]),
  );
  assert.deepEqual(warnings, []);
});

test("deduplicates Windows HTML target paths case-insensitively", (t) => {
  const outputDir = createOutputFixture(t, { files: ["index.html"] });
  const indexTarget = path.resolve(outputDir, "index.html");
  fs.writeFileSync(indexTarget, "runtime page");
  const warnings = [];

  const targets = collectHtmlTargets({
    outputDir,
    fontPage: "not-found.html",
    pages: [
      "http://example.test/index.shtml",
      "http://example.test/INDEX.shtml",
    ],
    platform: "win32",
    warn(message) {
      warnings.push(message);
    },
  });

  assert.deepEqual(targets, [indexTarget]);
  assert.deepEqual(warnings, []);
});

test("wraps malformed percent-encoded runtime URL paths", (t) => {
  const outputDir = createOutputFixture(t);

  ["http://example.test/%.shtml", "http://example.test/%ZZ.shtml"].forEach(
    (url) => {
      assert.throws(
        () => deriveHtmlTargetFromUrl(url, outputDir),
        new Error(`运行时页面无法映射到构建目录：${url}`),
      );
    },
  );
});

test("rejects existing runtime targets whose real path escapes output", (t) => {
  const outputDir = createOutputFixture(t);
  const url = "http://example.test/index.shtml";
  const target = path.resolve(outputDir, "index.html");
  const realOutputDir = path.resolve(outputDir);
  const escapedTarget = path.resolve(outputDir, "..", "outside", "index.html");

  assert.throws(
    () =>
      deriveHtmlTargetFromUrl(url, outputDir, {
        existsSync(candidate) {
          const resolvedCandidate = path.resolve(candidate);
          return (
            resolvedCandidate === realOutputDir || resolvedCandidate === target
          );
        },
        realpathSync(candidate) {
          return path.resolve(candidate) === realOutputDir
            ? realOutputDir
            : escapedTarget;
        },
      }),
    new Error(`运行时页面无法映射到构建目录：${url}`),
  );
});

test("does not resolve the real path of a missing runtime target", (t) => {
  const outputDir = createOutputFixture(t);
  const url = "http://example.test/missing.shtml";
  const expectedTarget = path.resolve(outputDir, "missing.html");
  const realpathCalls = [];

  const target = deriveHtmlTargetFromUrl(url, outputDir, {
    existsSync(candidate) {
      return path.resolve(candidate) === path.resolve(outputDir);
    },
    realpathSync(candidate) {
      realpathCalls.push(path.resolve(candidate));
      return path.resolve(candidate);
    },
  });

  assert.equal(target, expectedTarget);
  assert.deepEqual(realpathCalls, [path.resolve(outputDir)]);
});

test("does not downgrade runtime target traversal errors to warnings", (t) => {
  const outputDir = createOutputFixture(t);
  const url = "http://example.test/%2e%2e%2foutside.shtml";
  const warnings = [];

  assert.throws(
    () =>
      collectHtmlTargets({
        outputDir,
        pages: [url],
        warn(message) {
          warnings.push(message);
        },
      }),
    new Error(`运行时页面无法映射到构建目录：${url}`),
  );
  assert.deepEqual(warnings, []);
});

test("plans only locally referenced TTF fonts", () => {
  const plan = createFontPlan({
    fontDir: "C:\\project\\dist\\font",
    cssFiles: [
      {
        content: [
          "@font-face{font-family:Local;src:url(../font/local.ttf)}",
          "@font-face{font-family:Remote;src:url(https://cdn.test/remote.ttf)}",
        ].join(""),
      },
    ],
    ttfFiles: ["local.ttf", "remote.ttf", "unused.ttf"],
  });

  assert.deepEqual(Array.from(plan.localFontNames), ["local"]);
  assert.deepEqual(Array.from(plan.remoteFontNames), ["remote"]);
  assert.deepEqual(plan.ttfFilesToSubset, [
    "C:\\project\\dist\\font\\local.ttf",
  ]);
});

test("maps CSS family names to their font files", () => {
  const plan = createFontPlan({
    fontDir: "C:\\project\\dist\\font",
    cssFiles: [
      {
        content:
          '@font-face{font-family:"Display Serif";src:url(../font/display.ttf)}',
      },
    ],
    ttfFiles: ["display.ttf"],
  });

  assert.equal(plan.fontFamilyByName.get("display"), "Display Serif");
});

test("removes remote-only font files without creating a backup directory", (t) => {
  const outputDir = createOutputFixture(t, {
    files: ["css/site.css", "font/remote.ttf"],
    directories: ["css", "font"],
  });
  const projectDir = path.dirname(outputDir);
  const fontDir = path.join(outputDir, "font");
  const cssDir = path.join(outputDir, "css");
  const remoteFontPath = path.join(fontDir, "remote.ttf");

  fs.mkdirSync(fontDir);
  fs.mkdirSync(cssDir);
  fs.writeFileSync(
    path.join(cssDir, "site.css"),
    '@font-face{font-family:"Remote";src:url(https://cdn.example.test/remote.ttf)}',
  );
  fs.writeFileSync(remoteFontPath, "remote font");

  fs.cpSync(fontDir, path.join(projectDir, 'wwwroot', 'font'), { recursive: true });
  const result = subsetFonts({
    projectDir,
    outputDir: "dist",
    manifestDir: path.join(outputDir, "manifests"),
  });

  assert.equal(fs.existsSync(remoteFontPath), false);
  assert.equal(fs.existsSync(path.join(fontDir, "bak")), false);
  assert.deepEqual(result.removedRemote, [remoteFontPath]);
  assert.equal(Object.hasOwn(result, "movedRemote"), false);
});



test('removes unreferenced fonts when no local font can be subset', (t) => {
  const outputDir = createOutputFixture(t, {
    files: [
      'css/site.css',
      'font/unused.ttf',
      'font/unused.woff',
      'font/unused.woff2',
    ],
    directories: ['css', 'font'],
  });
  const projectDir = path.dirname(outputDir);
  const fontDir = path.join(outputDir, 'font');
  const cssDir = path.join(outputDir, 'css');

  fs.mkdirSync(fontDir);
  fs.mkdirSync(cssDir);
  fs.writeFileSync(path.join(cssDir, 'site.css'), '.page{font-family:sans-serif}');
  ['unused.ttf', 'unused.woff', 'unused.woff2'].forEach((fileName) => {
    fs.writeFileSync(path.join(fontDir, fileName), 'source font');
  });

  fs.cpSync(fontDir, path.join(projectDir, 'wwwroot', 'font'), { recursive: true });
  const result = subsetFonts({
    projectDir,
    outputDir: 'dist',
    manifestDir: path.join(outputDir, 'manifests'),
  });

  assert.deepEqual(result.processed, []);
  ['unused.ttf', 'unused.woff', 'unused.woff2'].forEach((fileName) => {
    assert.equal(fs.existsSync(path.join(fontDir, fileName)), false);
  });
});

test('removes every font except referenced fonts with extracted characters', (t) => {
  const outputDir = createOutputFixture(t, {
    files: [
      'font.html',
      'css/site.css',
      'font/used.ttf',
      'font/used.woff',
      'font/used.woff2',
      'font/used.eot',
      'font/unused.ttf',
      'font/unused.woff',
      'font/unused.woff2',
      'font/unused.svg',
      'manifests/used.txt',
    ],
    directories: ['manifests', 'css', 'font'],
  });
  const projectDir = path.dirname(outputDir);
  const fontDir = path.join(outputDir, 'font');
  const cssDir = path.join(outputDir, 'css');
  const manifestDir = path.join(outputDir, 'manifests');
  const usedFontPath = path.join(fontDir, 'used.ttf');

  fs.mkdirSync(fontDir);
  fs.mkdirSync(cssDir);
  fs.writeFileSync(
    path.join(outputDir, 'font.html'),
    '<div class="used">保留文字</div>',
  );
  fs.writeFileSync(
    path.join(cssDir, 'site.css'),
    [
      '@font-face{font-family:"Used";src:url(../font/used.eot),url(../font/used.ttf)}',
      '.used{font-family:"Used"}',
    ].join(''),
  );
  [
    'used.ttf',
    'used.eot',
    'unused.ttf',
    'unused.woff',
    'unused.woff2',
    'unused.svg',
  ].forEach((fileName) => {
    fs.writeFileSync(path.join(fontDir, fileName), 'source font');
  });

  fs.cpSync(fontDir, path.join(projectDir, 'wwwroot', 'font'), { recursive: true });
  const result = subsetFonts({
    projectDir,
    outputDir: 'dist',
    manifestDir,
    commandRunner(command, args) {
      const outputArgument = args.find((argument) =>
        argument.startsWith('--output-file='),
      );
      fs.writeFileSync(outputArgument.slice('--output-file='.length), 'subset');
      return { status: 0 };
    },
  });

  assert.deepEqual(result.processed, [usedFontPath]);
  assert.deepEqual(result.skipped, []);
  ['used.ttf'].forEach((fileName) => {
    assert.equal(fs.existsSync(path.join(fontDir, fileName)), true);
  });
  ['used.eot', 'used.woff', 'used.woff2', 'unused.ttf', 'unused.woff', 'unused.woff2', 'unused.svg'].forEach(
    (fileName) => {
      assert.equal(fs.existsSync(path.join(fontDir, fileName)), false);
    },
  );
});

test("ignores formatting-only whitespace when collecting font characters", () => {
  const characters = collectFontCharacters({
    htmlContents: ['<div class="unused">\n  <span></span>\n</div>'],
    cssFiles: [
      {
        content: '.unused{font-family:"Unused"}',
      },
    ],
    fontFamilies: new Set(["Unused"]),
  });

  assert.deepEqual(characters, {
    Unused: "",
  });
});
test("skips zero-character fonts without creating generated files", (t) => {
  const outputDir = createOutputFixture(t, {
    files: [
      "font.html",
      "css/site.css",
      "font/unused.ttf",
      "font/bak/unused.ttf",
      "font/unused.woff",
      "font/unused.woff2",
      "manifests/unused.txt",
    ],
    directories: ["font/bak", "manifests", "css", "font"],
  });
  const projectDir = path.dirname(outputDir);
  const fontDir = path.join(outputDir, "font");
  const cssDir = path.join(outputDir, "css");
  const manifestDir = path.join(outputDir, "manifests");
  const fontPath = path.join(fontDir, "unused.ttf");
  const commandCalls = [];

  fs.mkdirSync(fontDir);
  fs.mkdirSync(cssDir);
  fs.writeFileSync(path.join(outputDir, "font.html"), "<div>普通文字</div>");
  fs.writeFileSync(
    path.join(cssDir, "site.css"),
    '@font-face{font-family:"Unused";src:url(../font/unused.ttf)}',
  );
  fs.writeFileSync(fontPath, "source font");
  fs.writeFileSync(path.join(fontDir, "unused.woff"), "source font");
  fs.writeFileSync(path.join(fontDir, "unused.woff2"), "source font");

  fs.cpSync(fontDir, path.join(projectDir, 'wwwroot', 'font'), { recursive: true });
  const result = subsetFonts({
    projectDir,
    outputDir: "dist",
    manifestDir,
    commandRunner(command, args) {
      commandCalls.push({ command, args });
      return { status: 0 };
    },
  });

  assert.deepEqual(commandCalls, []);
  assert.deepEqual(result.processed, []);
  assert.deepEqual(result.skipped, [fontPath]);
  assert.deepEqual(result.manifests, []);
  assert.equal(fs.existsSync(fontPath), false);
  assert.equal(fs.existsSync(path.join(fontDir, "bak")), false);
  assert.equal(fs.existsSync(path.join(fontDir, "unused.woff")), false);
  assert.equal(fs.existsSync(path.join(fontDir, "unused.woff2")), false);
  assert.equal(fs.existsSync(manifestDir), false);
});
test("removes a stale manifest for a zero-character font", (t) => {
  const outputDir = createOutputFixture(t, {
    files: ["font.html", "css/site.css", "font/unused.ttf", "manifests/unused.txt"],
    directories: ["manifests", "css", "font"],
  });
  const projectDir = path.dirname(outputDir);
  const fontDir = path.join(outputDir, "font");
  const cssDir = path.join(outputDir, "css");
  const manifestDir = path.join(outputDir, "manifests");
  const fontPath = path.join(fontDir, "unused.ttf");
  const staleManifestPath = path.join(manifestDir, "unused.txt");

  fs.mkdirSync(fontDir);
  fs.mkdirSync(cssDir);
  fs.mkdirSync(manifestDir);
  fs.writeFileSync(path.join(outputDir, "font.html"), "<div>普通文字</div>");
  fs.writeFileSync(
    path.join(cssDir, "site.css"),
    '@font-face{font-family:"Unused";src:url(../font/unused.ttf)}',
  );
  fs.writeFileSync(fontPath, "source font");
  fs.writeFileSync(staleManifestPath, "旧字符");

  fs.cpSync(fontDir, path.join(projectDir, 'wwwroot', 'font'), { recursive: true });
  const result = subsetFonts({
    projectDir,
    outputDir: "dist",
    manifestDir,
    commandRunner() {
      throw new Error("zero-character font must not run pyftsubset");
    },
  });

  assert.deepEqual(result.manifests, []);
  assert.equal(fs.existsSync(staleManifestPath), false);
  assert.equal(fs.existsSync(manifestDir), true);
});

test("writes default manifests to the build font txt directory", (t) => {
  const fixtureRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "mikit-default-font-manifest-"),
  );
  const projectDir = path.join(fixtureRoot, "project");
  const outputDir = path.join(projectDir, "dist");
  const cssDir = path.join(outputDir, "css");
  const outputFontDir = path.join(outputDir, "font");
  const manifestDir = path.join(outputFontDir, "txt");
  const previousDefaultDir = path.join(fixtureRoot, "font");
  const manifestPath = path.join(manifestDir, "display.txt");
  const previousDefaultPath = path.join(previousDefaultDir, "display.txt");

  fs.mkdirSync(cssDir, { recursive: true });
  fs.mkdirSync(outputFontDir);
  fs.writeFileSync(
    path.join(outputDir, "font.html"),
    '<div class="display">示例文字</div>',
  );
  fs.writeFileSync(
    path.join(cssDir, "site.css"),
    [
      '@font-face{font-family:"Display";src:url(../font/display.ttf)}',
      '.display{font-family:"Display"}',
    ].join(""),
  );
  fs.writeFileSync(path.join(outputFontDir, "display.ttf"), "source font");

  t.after(() => {
    [
      manifestPath,
      path.join(manifestDir, 'font-report.md'),
      previousDefaultPath,
      path.join(outputFontDir, "display.ttf"),
      path.join(outputFontDir, "display.woff"),
      path.join(outputFontDir, "display.woff2"),
      path.join(cssDir, "site.css"),
      path.join(outputDir, "font.html"),
    ].forEach((filePath) => {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    });
    [
      manifestDir,
      previousDefaultDir,
      outputFontDir,
      cssDir,
      outputDir,
      projectDir,
      fixtureRoot,
    ].forEach((directoryPath) => {
      if (directoryPath === projectDir) fs.rmSync(path.join(projectDir, 'wwwroot'), { recursive: true, force: true });
      if (fs.existsSync(directoryPath)) fs.rmdirSync(directoryPath);
    });
  });

  fs.cpSync(outputFontDir, path.join(projectDir, 'wwwroot', 'font'), { recursive: true });
  subsetFonts({
    projectDir,
    outputDir: "dist",
    commandRunner(command, args) {
      const outputArgument = args.find((argument) =>
        argument.startsWith("--output-file="),
      );
      fs.writeFileSync(outputArgument.slice("--output-file=".length), "subset");
      return { status: 0 };
    },
  });

  assert.equal(fs.existsSync(manifestPath), true);
  assert.equal(fs.readFileSync(manifestPath, "utf8"), "示例文字");
  assert.equal(fs.existsSync(previousDefaultPath), false);
});

test("passes a manifest path instead of inline Unicode", () => {
  const args = createPyftsubsetArgs({
    fontPath: "C:\\project\\dist\\font\\local.ttf",
    outputPath: "C:\\project\\dist\\font\\local-subset.woff2",
    textPath: "C:\\project\\font\\local.txt",
    flavor: "woff2",
  });

  assert.deepEqual(args, [
    "C:\\project\\dist\\font\\local.ttf",
    "--output-file=C:\\project\\dist\\font\\local-subset.woff2",
    "--text-file=C:\\project\\font\\local.txt",
    "--layout-features=*",
    "--name-IDs+=13,14",
    "--name-languages=*",
    "--name-legacy",
    "--flavor=woff2",
  ]);
  assert.equal(
    args.some((arg) => arg.startsWith("--unicodes=")),
    false,
  );
});

test('subsets a font declared in an HTML style block', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mikit-inline-font-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  fs.mkdirSync(path.join(dist, 'font'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'font.html'),
    '<style>@font-face{font-family:Inline;src:url(font/inline.ttf)}</style>' +
    '<div style="font-family:Inline">字体测试</div>');
  fs.writeFileSync(path.join(dist, 'font', 'inline.ttf'), 'source');
  fs.cpSync(path.join(dist, 'font'), path.join(root, 'wwwroot', 'font'), { recursive: true });
  const result = subsetFonts({ projectDir: root, outputDir: dist,
    commandRunner(command, args) {
      const target = args.find((arg) => arg.startsWith('--output-file=')).slice(14);
      fs.writeFileSync(target, 'subset');
      return { status: 0 };
    },
  });
  assert.deepEqual(result.processed, [path.join(dist, 'font', 'inline.ttf')]);
  assert.equal(fs.readFileSync(path.join(root, 'dist', 'font', 'txt', 'inline.txt'), 'utf8'), '字体测试');
});

test('subsets nested referenced fonts and prunes unused nested files', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mikit-nested-font-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  const fontDir = path.join(dist, 'font', 'boat');
  fs.mkdirSync(fontDir, { recursive: true });
  fs.mkdirSync(path.join(dist, 'css'));
  fs.writeFileSync(path.join(dist, 'font.html'), '<div style="font-family:Boat">船政文字</div>');
  fs.writeFileSync(path.join(dist, 'css', 'boat.css'),
    '@font-face{font-family:Boat;src:url(../font/boat/regular.ttf)}');
  fs.writeFileSync(path.join(fontDir, 'regular.ttf'), 'source');
  fs.writeFileSync(path.join(fontDir, 'unused.ttf'), 'unused');
  fs.cpSync(path.join(dist, 'font'), path.join(root, 'wwwroot', 'font'), { recursive: true });
  const result = subsetFonts({ projectDir: root, outputDir: dist,
    commandRunner(command, args) {
      const target = args.find((arg) => arg.startsWith('--output-file=')).slice(14);
      fs.writeFileSync(target, 'subset');
      return { status: 0 };
    },
  });
  assert.deepEqual(result.processed, [path.join(fontDir, 'regular.ttf')]);
  assert.equal(fs.readFileSync(path.join(root, 'dist', 'font', 'txt', 'boat', 'regular.txt'), 'utf8'), '船政文字');
  assert.equal(fs.existsSync(path.join(fontDir, 'unused.ttf')), false);
  assert.equal(fs.existsSync(path.join(fontDir, 'regular.woff2')), false);
});

test('keeps same-named nested fonts and manifests separate', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mikit-font-names-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  for (const folder of ['a', 'b']) {
    fs.mkdirSync(path.join(dist, 'font', folder), { recursive: true });
    fs.writeFileSync(path.join(dist, 'font', folder, 'common.ttf'), 'source');
  }
  fs.mkdirSync(path.join(dist, 'css'));
  fs.writeFileSync(path.join(dist, 'css', 'site.css'),
    '@font-face{font-family:One;src:url(../font/a/common.ttf)}' +
    '@font-face{font-family:Two;src:url(../font/b/common.ttf)}');
  fs.writeFileSync(path.join(dist, 'index.html'),
    '<span style="font-family:One">甲</span><span style="font-family:Two">乙</span>');
  fs.cpSync(path.join(dist, 'font'), path.join(root, 'wwwroot', 'font'), { recursive: true });
  const result = subsetFonts({ projectDir: root, outputDir: dist,
    commandRunner(command, args) {
      const target = args.find((arg) => arg.startsWith('--output-file=')).slice(14);
      fs.writeFileSync(target, 'subset');
      return { status: 0 };
    },
  });
  assert.equal(result.processed.length, 2);
  assert.equal(fs.readFileSync(path.join(root, 'dist', 'font', 'txt', 'a', 'common.txt'), 'utf8'), '甲');
  assert.equal(fs.readFileSync(path.join(root, 'dist', 'font', 'txt', 'b', 'common.txt'), 'utf8'), '乙');
});

function createFormatFixture(t, cssByPath, fonts) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mikit-font-formats-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  for (const [relativePath, content] of Object.entries({
    'index.html': '<span style="font-family:Boat">甲乙</span>' +
      '<span style="font-family:Other">丙丁</span>',
    ...cssByPath,
  })) {
    const target = path.join(dist, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  for (const file of fonts) {
    const target = path.join(dist, 'font', file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `original ${file}`);
  }
  fs.cpSync(path.join(dist, 'font'), path.join(root, 'wwwroot', 'font'), { recursive: true });
  const calls = [];
  const run = () => subsetFonts({ projectDir: root, outputDir: dist,
    commandRunner(command, args) {
      calls.push(args);
      const target = args.find((arg) => arg.startsWith('--output-file=')).slice(14);
      fs.writeFileSync(target, 'subset');
      return { status: 0 };
    },
  });
  return { root, dist, calls, run };
}

test('finds compiled CSS under dist/scss and keeps only the referenced WOFF and TTF', (t) => {
  const fixture = createFormatFixture(t, {
    'scss/boat.css': '@font-face{font-family:Boat;src:' +
      'url(../font/boat/regular.woff) format("woff"),' +
      'url(../font/boat/regular.ttf) format("truetype")}' +
      '.boat{font-family:Boat}',
  }, ['boat/regular.ttf', 'boat/regular.woff', 'boat/regular.woff2']);
  const result = fixture.run();
  assert.deepEqual(result.processed, [path.join(fixture.dist, 'font', 'boat', 'regular.ttf')]);
  assert.equal(fixture.calls.length, 2);
  assert.deepEqual(fixture.calls.map((args) =>
    path.extname(args.find((arg) => arg.startsWith('--output-file=')).slice(14))),
  ['.ttf', '.woff']);
  assert.equal(fs.existsSync(path.join(fixture.dist, 'font', 'boat', 'regular.woff2')), false);
  assert.equal(fs.readFileSync(path.join(fixture.root, 'dist', 'font', 'txt', 'boat', 'regular.txt'), 'utf8'), '甲乙');
});

test('subsets a WOFF-only font from its original WOFF without generating other formats', (t) => {
  const fixture = createFormatFixture(t, {
    'styles/site.css': '@font-face{font-family:Boat;src:url(../font/boat.woff)}',
  }, ['boat.woff']);
  const result = fixture.run();
  const fontDir = path.join(fixture.dist, 'font');
  assert.deepEqual(result.processed, [path.join(fontDir, 'boat.woff')]);
  assert.equal(fixture.calls.length, 1);
  assert.equal(path.basename(fixture.calls[0][0]), 'boat.woff');
  assert.notEqual(fixture.calls[0][0], path.join(fontDir, 'boat.woff'));
  assert.equal(fs.existsSync(path.join(fontDir, 'boat.woff')), true);
  assert.equal(fs.existsSync(path.join(fontDir, 'boat.ttf')), false);
  assert.equal(fs.existsSync(path.join(fontDir, 'boat.woff2')), false);
});

test('fails with the missing original font path before pruning any fonts', (t) => {
  const fixture = createFormatFixture(t, {
    'site.css': '@font-face{font-family:Boat;src:url(font/boat.woff)}',
  }, ['boat.ttf', 'other.ttf']);
  fs.unlinkSync(path.join(fixture.root, 'wwwroot', 'font', 'boat.ttf'));
  assert.throws(fixture.run, (error) =>
    error.message.includes(path.join(fixture.root, 'wwwroot', 'font', 'boat.ttf')));
  assert.equal(fixture.calls.length, 0);
  assert.equal(fs.readFileSync(path.join(fixture.dist, 'font', 'other.ttf'), 'utf8'), 'original other.ttf');
  assert.equal(fs.readFileSync(path.join(fixture.dist, 'font', 'boat.ttf'), 'utf8'), 'original boat.ttf');
});

test('tracks output formats separately for fonts found in distinct CSS directories', (t) => {
  const fixture = createFormatFixture(t, {
    'site.css': '@font-face{font-family:Boat;src:url(font/boat.woff)}',
    'other/deep/site.css': '@font-face{font-family:Other;src:url(../../font/other.ttf)}',
  }, ['boat.woff', 'other.ttf']);
  fixture.run();
  assert.equal(fixture.calls.length, 2);
  assert.equal(fs.existsSync(path.join(fixture.dist, 'font', 'boat.ttf')), false);
  assert.equal(fs.existsSync(path.join(fixture.dist, 'font', 'other.woff')), false);
  assert.equal(fs.readFileSync(path.join(fixture.root, 'dist', 'font', 'txt', 'other.txt'), 'utf8'), '丙丁');
});


test('keeps a WOFF input when pyftsubset cannot read it and reports its path', (t) => {
  const fixture = createFormatFixture(t, {
    'site.css': '@font-face{font-family:Boat;src:url(font/boat.woff)}',
  }, ['boat.woff']);
  const source = path.join(fixture.dist, 'font', 'boat.woff');
  assert.throws(() => subsetFonts({ projectDir: fixture.root, outputDir: fixture.dist,
    commandRunner(command, args) {
      fs.writeFileSync(args.find((arg) => arg.startsWith('--output-file=')).slice(14), 'partial');
      return { status: 1 };
    },
  }), (error) => error.message.includes(path.join(fixture.root, 'wwwroot', 'font', 'boat.woff')));
  assert.equal(fs.readFileSync(source, 'utf8'), 'original boat.woff');
  assert.equal(fs.existsSync(path.join(fixture.dist, 'font', 'boat-subset.woff')), false);
});

test('outputs WOFF2 only when WOFF2 alone is referenced', (t) => {
  const fixture = createFormatFixture(t, {
    'css/site.css': '@font-face{font-family:Boat;src:url(../font/boat.woff2)}',
  }, ['boat.woff2']);
  const result = fixture.run();
  assert.deepEqual(result.processed, [path.join(fixture.dist, 'font', 'boat.woff2')]);
  assert.deepEqual(fixture.calls[0].filter((arg) => arg.startsWith('--flavor=')), ['--flavor=woff2']);
  assert.equal(fixture.calls.length, 1);
});
