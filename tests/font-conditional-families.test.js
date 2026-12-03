'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { collectFontCharacters, subsetFonts } = require('../lib/font-subsetter');

function collect(css, html = '<div class="text">甲<span>乙</span></div>') {
  return collectFontCharacters({ htmlContents: [html], cssFiles: [{ content: css }],
    fontFamilies: new Set(['Desktop', 'Mobile', 'Special']) });
}

test('media queries keep base and conditional families, including inherited text', () => {
  const result = collect('.text{font-family:Desktop}@media(max-width:600px){.text{font-family:Mobile}}');
  assert.equal(result.Desktop, '甲乙');
  assert.equal(result.Mobile, '甲乙');
});

test('nested conditional rules and pseudo states retain all possible families', () => {
  const result = collect('.text{font-family:Desktop}@supports(display:grid){@media(max-width:600px){.text{font:16px Mobile}}}.text:hover{font-family:Special}');
  for (const family of ['Desktop', 'Mobile', 'Special']) assert.equal(result[family], '甲乙');
});

test('unconditional priority and inline declarations still override unreachable conditional rules', () => {
  const css = '.text{font-family:Desktop!important}@media(max-width:600px){.text{font-family:Mobile}}';
  assert.equal(collect(css).Mobile, '');
  const result = collect('.text{font-family:Desktop}@media(max-width:600px){.text{font-family:Mobile}}', '<div class="text" style="font-family:Special">甲</div>');
  assert.equal(result.Special, '甲');
  assert.equal(result.Desktop, '');
  assert.equal(result.Mobile, '');
});

test('child overrides do not leak into inherited conditional branches', () => {
  const result = collect('.text{font-family:Desktop}@media print{.text{font-family:Mobile}}span{font-family:Special}');
  assert.equal(result.Desktop, '甲');
  assert.equal(result.Mobile, '甲');
  assert.equal(result.Special, '乙');
});

test('font output retains fonts used by different display conditions', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mikit-font-conditional-'));
  t.after(() => {
    assert.equal(path.dirname(root), os.tmpdir());
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const dir of ['wwwroot/font', 'dist/font']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  let faces = '';
  for (const family of ['Desktop', 'Mobile']) {
    fs.writeFileSync(path.join(root, 'wwwroot/font', family + '.ttf'), 'original');
    fs.writeFileSync(path.join(root, 'dist/font', family + '.ttf'), 'old');
    faces += '@font-face{font-family:' + family + ';src:url(font/' + family + '.ttf)}';
  }
  fs.writeFileSync(path.join(root, 'dist/index.html'), '<div class="text">甲乙</div>');
  fs.writeFileSync(path.join(root, 'dist/style.css'), faces + '.text{font-family:Desktop}@media(max-width:600px){.text{font-family:Mobile}}');
  for (let run = 0; run < 2; run += 1) {
    const result = subsetFonts({ projectDir: root, commandRunner(_command, args) {
      fs.writeFileSync(args.find(arg => arg.startsWith('--output-file=')).slice(14), 'subset');
      return { status: 0 };
    } });
    assert.equal(result.processed.length, 2);
    for (const family of ['Desktop', 'Mobile']) {
      assert.equal(fs.readFileSync(path.join(root, 'dist', 'font', 'txt', family + '.txt'), 'utf8'), '甲乙');
      assert.equal(fs.existsSync(path.join(root, 'dist/font', family + '.ttf')), true);
      assert.equal(fs.readFileSync(path.join(root, 'wwwroot/font', family + '.ttf'), 'utf8'), 'original');
    }
  }
});

test('root font variables resolve family lists and inherit into children', () => {
  const result = collect(':root{--heading:"Desktop",sans-serif;--number:Mobile}.text{font-family:var(--heading)}.number{font-family:var(--number)}',
    '<html><body><div class="text">甲<span>乙</span></div><div class="number">123</div></body></html>');
  assert.equal(result.Desktop, '甲乙');
  assert.equal(result.Mobile, '123');
});

test('font variables respect element scopes, inheritance, inline priority and fallbacks', () => {
  const css = ':root{--face:Desktop}.text{font-family:var(--face)}.local{--face:Mobile}.local{--face:Special!important}.fallback{font-family:var(--missing,var(--also-missing,Mobile))}';
  const result = collect(css, '<html><body><div class="text">甲<span class="local" style="--face:Mobile">乙</span><span style="--face:Mobile">丙</span></div><div class="fallback">丁</div></body></html>');
  assert.equal(result.Desktop, '甲乙丙'); // A child inherits the computed family, not its parent variable reference.
  assert.equal(result.Mobile, '丁');
  assert.equal(result.Special, '');
  const scoped = collect(css, '<html><body><div class="text local" style="--face:Mobile">乙</div><div class="text" style="--face:Mobile">丙</div></body></html>');
  assert.equal(scoped.Special, '乙');
  assert.equal(scoped.Mobile, '丙');
  assert.equal(scoped.Desktop, '');
});

test('font variables resolve aliases at the defining element and do not leak across pages', () => {
  const css = ':root{--base:Desktop;--face:var(--base)}.text{font-family:var(--face)}.local{--base:Mobile}';
  assert.equal(collect(css, '<html><body><div class="text local">甲</div></body></html>').Desktop, '甲');
  assert.equal(collect('.text{font-family:var(--face,Special)}').Special, '甲乙');
});

test('conditional variable definitions preserve base and alternate font families', () => {
  const result = collect(':root{--face:Desktop}@media print{:root{--face:Mobile}}.text{font-family:var(--face)}', '<html><body><div class="text">甲乙</div></body></html>');
  assert.equal(result.Desktop, '甲乙');
  assert.equal(result.Mobile, '甲乙');
});

test('cyclic font variables use fallbacks and quoted var text stays a literal', () => {
  const result = collect(':root{--one:var(--two);--two:var(--one)}.text{font-family:var(--one,Special)}', '<html><body><div class="text">甲<span>乙</span></div></body></html>');
  assert.equal(result.Special, '甲乙');
  assert.equal(collect('.text{font-family:"var(--missing)",Desktop}').Desktop, '');
});

test('variable based families produce font files and manifests instead of pruning used fonts', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mikit-font-variables-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['wwwroot/font', 'dist/font']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  let css = '';
  for (const family of ['Desktop', 'Mobile']) {
    fs.writeFileSync(path.join(root, 'wwwroot/font', family + '.ttf'), 'original');
    fs.writeFileSync(path.join(root, 'dist/font', family + '.ttf'), 'old');
    css += '@font-face{font-family:' + family + ';src:url(font/' + family + '.ttf),url(font/' + family + '.woff),url(font/' + family + '.woff2)}';
  }
  css += ':root{--heading:Desktop;--number:Mobile}.text{font-family:var(--heading)}.number{font-family:var(--number)}';
  fs.writeFileSync(path.join(root, 'dist/style.css'), css);
  fs.writeFileSync(path.join(root, 'dist/index.html'), '<html><head><link rel="stylesheet" href="style.css"></head><body><div class="text">甲乙</div><div class="number">123</div></body></html>');
  const result = subsetFonts({ projectDir: root, commandRunner(_command, args) {
    assert.equal(fs.readFileSync(args[0], 'utf8'), 'original');
    fs.writeFileSync(args.find(arg => arg.startsWith('--output-file=')).slice(14), 'subset');
    return { status: 0 };
  } });
  assert.equal(result.processed.length, 2);
  assert.equal(fs.readFileSync(path.join(root, 'dist/font/txt/Desktop.txt'), 'utf8'), '甲乙');
  assert.equal(fs.readFileSync(path.join(root, 'dist/font/txt/Mobile.txt'), 'utf8'), '123');
  for (const family of ['Desktop', 'Mobile']) {
    for (const extension of ['ttf', 'woff', 'woff2']) {
      assert.equal(fs.readFileSync(path.join(root, 'dist/font', family + '.' + extension), 'utf8'), 'subset');
    }
  }
});

test('cycles remain invalid even when a variable inside the cycle has a fallback', () => {
  const result = collect(':root{--one:var(--two,Desktop);--two:var(--one)}.text{font-family:var(--one,Special)}', '<html><body><div class="text">甲</div></body></html>');
  assert.equal(result.Special, '甲');
  assert.equal(result.Desktop, '');
});

test('a conditional variable cycle does not remove the valid base family', () => {
  const result = collect(':root{--face:Desktop}@media print{:root{--face:var(--face)}}.text{font-family:var(--face,Special)}', '<html><body><div class="text">甲</div></body></html>');
  assert.equal(result.Desktop, '甲');
  assert.equal(result.Special, '甲');
});


test('pseudo font families do not leak into the host, descendants or other pseudo elements', () => {
  const result = collect('.text{font-family:Desktop}.text::before{content:"前";font-family:Special}.text:after{content:"后"}',
    '<div class="text">甲<span>乙</span></div><div class="other">丙</div>');
  assert.equal(result.Desktop, '后甲乙');
  assert.equal(result.Special, '前');
  assert.equal(result.Mobile, '');
});

test('generated content resolves variables, attributes, cascades and possible state branches', () => {
  const result = collect('.text{font-family:Desktop;--label:"常"}.text::before{content:"旧"}' +
    '.text::before{content:var(--label) attr(data-label) "\\b7 " / "替代文本"}' +
    '.text:hover::after{content:"悬浮"}.text::after{content:none}' +
    '@media print{.text::after{content:"打印"}}.other::before{content:"无关"}',
    '<div class="text" data-label="新&amp;"></div>');
  assert.deepEqual(new Set(result.Desktop), new Set('常新&·悬浮打印'));
});

test('pseudo attr values resolve Vue data and unknown generated text reports its element', () => {
  const risks = new Set();
  const result = collectFontCharacters({
    htmlContents: ['<div class="text" :data-label="label"></div><script>const label="动态";</script>'],
    cssFiles: [{ content: '.text{font-family:Special}.text::before{content:attr(data-label)}.text::after{content:"前缀" counter(item)}' }],
    fontFamilies: new Set(['Special']), risks,
  });
  assert.deepEqual(new Set(result.Special), new Set('动态前缀'));
  assert.ok([...risks].some((risk) => risk.includes('::after') && risk.includes('counter(item)')));
});


test('content string decoding preserves glyphs without collecting CSS syntax or accessibility labels', () => {
  const { parseGeneratedContent } = require('../lib/font-generated-content');
  for (const [content, text] of [
    ['"\\b7 " "\\01f600"', '·😀'],
    ['"a\\"b" "c\\\\d"', 'a"bc\\d'],
    ['"a\\\nb"', 'ab'],
    ['"\\0 \\d800 \\110000"', '���'],
    ['"前" attr(missing, "") "后"', '前后'],
    ['attr(missing, "默认")', '默认'],
    ['url("icon.png") "可见" / "替代"', '可见'],
    ['"/*文字*/" /* 注释 */ "尾"', '/*文字*/尾'],
    ['""', ''], ['none', ''], ['normal', ''],
  ]) {
    const result = parseGeneratedContent(content);
    assert.equal(result.texts.join(''), text, content);
    assert.equal(result.unresolved, false, content);
  }
  for (const content of ['counter(item)', 'var(--missing)', 'open-quote', '"未闭合', 'attr(count type(<number>))']) {
    assert.equal(parseGeneratedContent(content).unresolved, true, content);
  }
});

test('pseudo declarations use their own variables and do not inherit inline styles as declarations', () => {
  const result = collect('.text{--label:"宿主"}.text::before{content:var(--label);--label:"前";font-family:Special}' +
    '.text::after{content:var(--label)}.text::marker{font-family:Mobile}',
    '<div class="text" style="font-family:Desktop;--label:\'内联\'">正文</div>');
  assert.equal(result.Special, '前');
  assert.equal(result.Desktop, '内联正文');
  assert.equal(result.Mobile, '');
});


test('standalone pseudo selectors after descendant or child combinators target descendants only', () => {
  const result = collect('.text{font-family:Desktop}.text ::before{content:attr(data-label);font-family:Special}' +
    '.text > ::after{content:attr(data-label);font-family:Mobile}',
    '<div class="text" data-label="甲">甲<span data-label="乙">乙<i data-label="丙">丙</i></span></div>');
  assert.equal(result.Desktop, '甲乙丙');
  assert.equal(result.Special, '乙丙');
  assert.equal(result.Mobile, '乙');
});


test('inherited content variables evaluate attr on their defining element', () => {
  const result = collect('.parent{--label:attr(data-label);--alias:var(--label)}' +
    '.text{font-family:Special}.text::before{content:var(--alias)}' +
    '.text::after{content:attr(data-label)}',
    '<div class="parent" data-label="父"><span class="text" data-label="子"></span></div>');
  assert.equal(result.Special, '父子');
  const missing = collect('.parent{--label:attr(data-label)}.text::before{content:var(--label);font-family:Special}',
    '<div class="parent"><span class="text" data-label="子"></span></div>');
  assert.equal(missing.Special, '');
});

test('HTML content attr names are case insensitive in direct and inherited values', () => {
  const risks = new Set();
  const result = collectFontCharacters({
    htmlContents: ['<div data-label="父" style="--label:attr(DATA-LABEL)">' +
      '<span class="text" DATA-LABEL="子"></span></div>'],
    cssFiles: [{ content: '.text::before{content:attr(DATA-LABEL);font-family:Special}' +
      '.text::after{content:var(--label);font-family:Special}' }],
    fontFamilies: new Set(['Special']), risks,
  });
  assert.equal(result.Special, '子父');
  assert.equal(risks.size, 0);
});

test('query-driven pseudo attributes link their bindings to the local pseudo font', () => {
  const { analyzePageStateParameters } = require('../lib/font-state-parameters');
  const bindings = [];
  const scripts = ['const params=new URLSearchParams(location.search);' +
    'const label=params.get("booked")==="1" ? "已预约" : "立即预约";'];
  collectFontCharacters({
    htmlContents: ['<span class="text" :data-label="label"></span>'], scriptContents: scripts,
    cssFiles: [{ content: '.text{font-family:Arial}.text::before{content:attr(data-label);font-family:Special}' }],
    fontFamilies: new Set(['Special']), onStateBinding: binding => bindings.push(binding),
  });
  const [record] = analyzePageStateParameters({ scripts: scripts.map(content => ({ content })), bindings, page: 'index.html', localFamilies: ['Special'] });
  assert.equal(record.impact, 'local');
  assert.ok(record.locations.some(location => location.element.endsWith('::before') &&
    location.expression === 'label' && location.families.includes('Special')));
});

test('inherited dynamic attr dependencies retain their owner and pseudo font', () => {
  const bindings = [];
  const result = collectFontCharacters({
    htmlContents: ['<div class="parent" :data-label="label"><span class="text" data-label="错"></span></div>'],
    scriptContents: ['const label="父";'],
    cssFiles: [{ content: '.parent{font-family:Arial;--label:attr(data-label);--alias:var(--label)}' +
      '.text::before{content:var(--alias);font-family:Special}' }],
    fontFamilies: new Set(['Special']), onStateBinding: binding => bindings.push(binding),
  });
  assert.equal(result.Special, '父');
  assert.ok(bindings.some(binding => binding.element.endsWith('::before') &&
    binding.expression === 'label' && binding.families.includes('Special')));
});


test('inherited attr variables preserve declaration scope through aliases and overrides', () => {
  const result = collect('.parent{--label:attr(data-label);--alias:var(--label)}' +
    '.text{--label:attr(data-label)}.text::before{content:var(--alias);font-family:Special}' +
    '.text::after{content:var(--label);font-family:Mobile}',
    '<div class="parent" data-label="父"><span class="text" data-label="子"></span></div>');
  assert.equal(result.Special, '父');
  assert.equal(result.Mobile, '子');
});

test('custom property attr values preserve literal CSS-looking text and missing fallbacks', () => {
  const result = collect('.parent{--label:attr(data-label);--missing:attr(missing,var(--fallback));--fallback:"默认"}' +
    '.text::before{content:var(--label);font-family:Special}' +
    '.text::after{content:var(--missing);font-family:Mobile}',
    '<div class="parent" data-label="attr(other) &quot;引号&quot; &#10;尾"><span class="text" other="错"></span></div>');
  assert.deepEqual(new Set(result.Special), new Set('attr(other) "引号" \n尾'));
  assert.equal(result.Mobile, '默认');
});

test('explicit inheritance keeps dynamic attr dependencies but unrelated variables do not leak', () => {
  for (const keyword of ['inherit', 'unset']) {
    const bindings = [];
    const result = collectFontCharacters({
      htmlContents: ['<div class="parent" :data-label="label" :data-other="other"><span class="text"></span></div>'],
      scriptContents: ['const label="父"; const other="无关";'],
      cssFiles: [{ content: '.parent{font-family:Arial;--label:attr(data-label);--other:attr(data-other)}' +
        '.text{--label:' + keyword + '}.text::before{content:var(--label);font-family:Special}' }],
      fontFamilies: new Set(['Special']), onStateBinding: binding => bindings.push(binding),
    });
    assert.equal(result.Special, '父');
    assert.ok(bindings.some(binding => binding.element.endsWith('::before') && binding.expression === 'label'));
    assert.ok(!bindings.some(binding => binding.element.endsWith('::before') && binding.expression === 'other'));
  }
});


test('unresolved inherited attr emits a pseudo risk and keeps its state dependency', () => {
  const risks = new Set();
  const bindings = [];
  const result = collectFontCharacters({
    htmlContents: ['<div class="parent" :data-label="remoteText"><span class="text" data-label="错"></span></div>'],
    cssFiles: [{ content: '.parent{font-family:Arial;--label:attr(data-label)}' +
      '.text::before{content:"前缀" var(--label);font-family:Special}' }],
    fontFamilies: new Set(['Special']), risks, onStateBinding: binding => bindings.push(binding),
  });
  assert.equal(result.Special, '前缀');
  assert.ok([...risks].some(risk => risk.includes('::before') && risk.includes('Special')));
  assert.ok(bindings.some(binding => binding.element.endsWith('::before') &&
    binding.expression === 'remoteText' && binding.families.includes('Special')));
});


for (const [expression, expected] of [
  ['null', '默认'], ['undefined', '默认'], ['false', '默认'],
  ["''", ''], ['0', '0'], ['true', 'true'], ["'false'", 'false'],
  ["unknownFlag ? '标题' : null", '标题默认'],
  ["unknownFlag ? '标题' : undefined", '标题默认'],
  ["unknownFlag ? '' : false", '默认'],
]) {
  test('pseudo attr preserves removed and empty attribute branches: ' + expression, () => {
    const result = collectFontCharacters({
      htmlContents: ['<span class="text" data-label="旧值" :data-label="' + expression + '"></span>'],
      cssFiles: [{ content: '.text::before{font-family:Special;content:attr(data-label, "默认")}' }],
      fontFamilies: new Set(['Special']),
    });
    assert.deepEqual(new Set(result.Special), new Set(expected));
  });
}

test('inherited attr fallback keeps mixed removal branches at the declaring element', () => {
  const result = collectFontCharacters({
    htmlContents: ['<div class="parent" :data-label="unknownFlag ? null : \'父\'"><span class="text" data-label="错"></span></div>'],
    cssFiles: [{ content: '.parent{--label:attr(data-label, "默认");--alias:var(--label)}' +
      '.text::before{font-family:Special;content:"前" var(--alias) "后"}' }],
    fontFamilies: new Set(['Special']),
  });
  assert.deepEqual(new Set(result.Special), new Set('前父默认后'));
});

for (const directive of ['v-show', 'v-if', 'v-else-if', ':class', 'v-bind:style']) {
  for (const ancestor of [false, true]) {
    test('pseudo font receives display binding ' + directive + (ancestor ? ' from ancestor' : ' from host'), () => {
      const { analyzePageStateParameters } = require('../lib/font-state-parameters');
      const bindings = [];
      const scripts = ['const params=new URLSearchParams(location.search);' +
        'const shown=params.get("booked")==="1"; const other=params.get("unused");'];
      const expression = directive.includes('class') ? "shown ? 'visible' : 'hidden'" :
        directive.includes('style') ? "{display:shown ? 'block' : 'none'}" : 'shown';
      const attribute = directive + '="' + expression + '" :data-other="other"';
      collectFontCharacters({
        htmlContents: [ancestor ? '<div ' + attribute + '><span class="text"></span></div>' : '<span class="text" ' + attribute + '></span>'],
        scriptContents: scripts,
        cssFiles: [{ content: 'div,.text{font-family:Arial}' +
          '.text::before,.text::after{content:"预约";font-family:Special}' }],
        fontFamilies: new Set(['Special']), onStateBinding: binding => bindings.push(binding),
      });
      const records = analyzePageStateParameters({ scripts: scripts.map(content => ({ content })), bindings,
        page: 'index.html', localFamilies: ['Special'] });
      const record = records.find(item => item.name === 'booked');
      assert.equal(record.impact, 'local');
      for (const pseudo of ['::before', '::after']) {
        assert.ok(record.locations.some(location => location.element.endsWith(pseudo) &&
          location.expression === expression && location.families.includes('Special')));
      }
      assert.ok(!bindings.some(binding => binding.element.includes('::') && binding.expression === 'other'));
    });
  }
}


for (const name of ['contenteditable', 'draggable', 'spellcheck']) {
  test('enumerated attr false values remain present instead of using the fallback: ' + name, () => {
    const result = collectFontCharacters({
      htmlContents: ['<span class="text" :' + name + '="unknownFlag ? null : false"></span>'],
      cssFiles: [{ content: '.text::before{font-family:Special;content:attr(' + name + ', "默认")}' }],
      fontFamilies: new Set(['Special']),
    });
    assert.deepEqual(new Set(result.Special), new Set('false'));
  });
}
