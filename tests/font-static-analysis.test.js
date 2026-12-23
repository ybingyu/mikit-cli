'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { collectFontCharacters, subsetFonts } = require('../lib/font-subsetter');
const { validateFontRuntimeConfig } = require('../lib/font-runtime-config');

function scan(body, script = '', options = {}) {
  const risks = new Set();
  const result = collectFontCharacters({
    htmlContents: ['<main class="a">' + body + '</main>'],
    htmlPaths: ['sample.html'],
    cssFiles: [{ content: '.a{font-family:A}.b{font-family:B}' }],
    fontFamilies: new Set(['A', 'B']), scriptContents: [script], risks, ...options,
  });
  return { ...result, risks: [...risks] };
}
function chars(actual, expected) { assert.deepEqual(new Set(actual), new Set(expected)); }

for (const [name, body, script, expected] of [
  ['nested loops', '<div v-for="group in groups"><span v-for="item in group.items">{{item}}</span></div>', 'const groups=[{items:["充值","积分"]},{items:["奖励"]}];', '充值积分奖励'],
  ['loop shadowing', '<div v-for="item in groups"><b v-for="item in item.items">{{item}}</b><i>{{item.name}}</i></div>', 'const groups=[{name:"外层",items:["内层"]}];', '外层内层'],
  ['array and object lookup', '{{items[0].name}}{{dict["label"].name}}', 'const items=[{name:"首项"},{name:"不要"}];const dict={label:{name:"字典"}};', '首项字典'],
  ['known computed key', '{{dict[key]}}', 'const key="first";const dict={first:"正确",second:"不要"};', '正确'],
  ['array loop index', '<b v-for="(item,index) in items">{{index}}-{{item}}</b>', 'const items=["甲","乙"];', '01-甲乙'],
  ['object loop aliases', '<b v-for="(value,key,index) in items">{{key}}{{value}}{{index}}</b>', 'const items={甲:"一",乙:"二"};', '甲一0乙二1'],
  ['numeric loop', '<b v-for="n in 3">{{n}}</b>', '', '123'],
  ['full bindings', '<b v-bind:title="title" v-bind:aria-label="label"/>', 'const title="充值";const label="导航";', '充值导航'],
  ['numeric addition and multiplication', '{{count + 2}}/{{count * 2}}', 'const count=3;', '5/6'],
  ['unary and optional access', '{{-count}}/{{user?.name}}', 'const count=3;const user={name:"用户"};', '-3/用户'],
  ['null optional access', '{{user?.name}}', 'const user=null;', ''],
  ['simple function', '{{label("充值")}}', 'function label(value){const prefix="立即";return prefix+value;}', '立即充值'],
  ['arrow function', '{{label("充值")}}', 'const label=value=>"立即"+value;', '立即充值'],
  ['function local scope', '{{label()}}{{text}}', 'const text="外部";function label(){const text="内部";return text;}', '内部外部'],
  ['computed and methods', '{{label}}{{format("礼")}}', 'new Vue({data:{name:"充值"},computed:{label(){return this.name+"积分";}},methods:{format(value){return this.name+value;}}});', '充值积分礼'],
  ['simple function branches', '{{label()}}', 'function label(){if(remoteFlag)return "售罄";return "有货";}', '售罄有货'],
  ['top level assignment', '{{label}}', 'let label="初始";label="更新";', '更新'],
  ['block scoping', '{{label}}', 'const label="外部";{const label="内部";}', '外部'],
  ['snapshot initializer', '{{copy}}{{label}}', 'let label="初始";const copy=label;label="更新";', '初始更新'],
  ['Vue quoted data keys', '{{label}}', 'new Vue({data:{"label":"文案"}});', '文案'],
  ['data factory local variables', '{{label}}', 'new Vue({data(){const label="局部";return {label};}});', '局部'],
]) {
  test('static analysis: ' + name, () => { chars(scan(body, script).A, expected); });
}

test('unknown computed keys expand candidates and report risk', () => {
  const result = scan('{{dict[key]}}', 'const dict={a:"甲",b:"乙"};');
  chars(result.A, '甲乙'); assert.ok(result.risks.length);
});

test('v-html parses child font classes and inline font styles', () => {
  const result = scan('<div v-html="markup"></div>', 'const markup=\'甲<span class="b">乙</span><i style="font-family:B">丙</i>丁\';');
  chars(result.A, '甲丁'); chars(result.B, '乙丙');
});

test('v-html is rendered markup, not a second Vue template', () => {
  const result = scan('<div v-html="markup"></div>', 'const markup="{{secret}}";const secret="不应执行";');
  chars(result.A, '{{secret}}');
});

for (const [label, markup, script] of [
  ['object class', '<b :class="{b:active}">文字</b>', 'const active=true;'],
  ['array class', '<b v-bind:class="[name]">文字</b>', 'const name="b";'],
  ['object style', '<b :style="{fontFamily:family}">文字</b>', 'const family="B";'],
  ['string style', '<b v-bind:style="style">文字</b>', 'const style="font-family:B";'],
]) {
  test('dynamic font: ' + label, () => { const r=scan(markup,script);chars(r.B,'文字');chars(r.A,''); });
}

test('dynamic class branches retain their descendant selector context', () => {
  const r=scan('<section :class="flag ? \'left\' : \'right\'"><b>文字</b></section>', '', {
    cssFiles:[{content:'.left b{font-family:A}.right b{font-family:B}'}],
  });
  chars(r.A,'文字');chars(r.B,'文字');
});

for (const [label, markup, script] of [
  ['Vue filter', '{{label | format}}', 'const label="充值";'],
  ['unknown function', '{{label()}}', ''],
  ['dynamic attribute name', '<b v-bind:[name]="label"></b>', 'const name="title";const label="充值";'],
  ['unknown class', '<b :class="remoteClass">文字</b>', ''],
  ['unknown style', '<b :style="remoteStyle">文字</b>', ''],
  ['async mutation', '{{label}}', 'let label="初始";setTimeout(()=>{label="更新";},0);'],
  ['Vue lifecycle mutation', '{{label}}', 'new Vue({data:{label:"初始"},mounted(){this.label="更新";}});'],
  ['unsupported function effects', '{{label()}}', 'function label(){fetch("/api");return "文字";}'],
]) {
  test('reports contextual risk: ' + label, () => {
    const r=scan(markup,script);
    assert.ok(r.risks.length, label);
    assert.match(r.risks.join('\n'), /sample\.html/);
    assert.match(r.risks.join('\n'), /字体/);
  });
}

test('known empty text is not a risk', () => {
  const r=scan('{{label}}','const label="";'); chars(r.A,'');assert.deepEqual(r.risks,[]);
});

test('candidate truncation is reported', () => {
  const items=Array.from({length:110},(_,n)=>String(n));
  const r=scan('<b v-for="x in items">{{`标签${x}`}}</b>','const items='+JSON.stringify(items)+';');
  assert.ok(r.risks.length); assert.match(r.risks.join(''),/上限|截断/);
});

test('inline script scopes are isolated across pages', () => {
  const r=scan('', '', {htmlContents:[
    '<b class="a">{{label}}</b><script>const label="甲";</script>',
    '<b class="b">{{label}}</b><script>const label="乙";</script>',
  ]});
  chars(r.A,'甲');chars(r.B,'乙');
});

function fixture(t, files) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mikit-static-analysis-'));
  t.after(()=>{
    const resolved=path.resolve(root);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir())+path.sep));
    fs.rmSync(resolved,{recursive:true,force:true});
  });
  const base={
    'dist/font/a.ttf':'source-a','dist/font/b.ttf':'source-b',
    'wwwroot/font/a.ttf':'source-a','wwwroot/font/b.ttf':'source-b',
    'dist/base.css':'@font-face{font-family:A;src:url(font/a.ttf)}@font-face{font-family:B;src:url(font/b.ttf)}.a{font-family:A}.b{font-family:B}',
    ...files,
  };
  for(const [file,content] of Object.entries(base)){
    const target=path.join(root,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,content);
  }
  return root;
}
function subset(root, config) {
  return subsetFonts({projectDir:root,runtimeConfig:validateFontRuntimeConfig(config||{}),commandRunner(_command,args){
    fs.writeFileSync(args.find(a=>a.startsWith('--output-file=')).slice(14),'subset');return {status:0};
  }});
}
function manifest(root,name){return fs.readFileSync(path.join(root,'dist','font','txt',name+'.txt'),'utf8');}

test('Vue navigation keeps names and conditional hints through Object.assign with unknown dates', () => {
  const dynamicBindings = new Set();
  const result = scan('<a v-for="item in navigation" style="font-family:Arial">' +
    '<span class="a">{{item.name}}</span><span class="b" v-if="!item.open">{{item.hint}}</span></a>', `new Vue({
      data: { items: [{ name: '玩法', dateLabel: '3日解锁', at: Date.parse('2026-12-03') },
                      { name: '福利', dateLabel: '4日解锁', at: Date.parse('2026-12-04') }] },
      computed: { navigation() {
        const next = this.items.find(item => this.now < item.at);
        return this.items.map(item => {
          const open = this.now >= item.at;
          return Object.assign({}, item, { open, hint: open ? '' : (item.at === next.at ? item.dateLabel : '敬请期待') });
        });
      } }
    });`, { dynamicBindings });
  chars(result.A, '玩法福利');
  chars(result.B, '34日解锁敬请期待');
  assert.deepEqual(dynamicBindings, new Set(['A', 'B']));
});

test('Object.assign respects source order and unknown overrides without mutating inputs', () => {
  const result = scan('{{merged.name}}{{merged.label}}{{merged.hidden}}<b class="b">{{source.name}}</b>',
    'const source = { name: "原", label: "固定", hidden: "旧" };' +
    'const merged = Object.assign({}, source, { name: "中" }, null, { name: "新", hidden: remote });');
  chars(result.A, '新固定');
  chars(result.B, '原');
  assert.match(result.risks.join('\n'), /hidden/);
});

test('Object.assign does not treat a shadowed global or a mutable target as a fresh object', () => {
  const shadowed = scan('{{Object.assign({}, {name:"错"}).name}}', 'const Object={assign(){return {name:"对"};}};');
  chars(shadowed.A, '对');
  const mutable = scan('{{Object.assign(target, {name:"错"}).name}}', 'const target={};');
  chars(mutable.A, '');
  assert.ok(mutable.risks.length);
  const unsafe = scan('{{Object.assign({}, source).name}}', 'const source={__proto__:{name:"错"}};');
  chars(unsafe.A, '');
  assert.match(unsafe.risks.join('\n'), /Object\.assign/);
});

test('an unresolved v-for reports descendant fonts without rendering a fake row', () => {
  const dynamicBindings = new Set();
  const result = scan('<nav style="font-family:Arial"><a v-for="item in remoteItems">' +
    '<span class="a">固定{{item.name}}</span><i v-text="item.hint"></i></a></nav>',
    'const item={name:"外层"};', { dynamicBindings, cssFiles: [{ content: '.a{font-family:A}nav a i{font-family:B}' }] });
  chars(result.A, '');
  chars(result.B, '');
  assert.deepEqual(dynamicBindings, new Set(['A', 'B']));
  assert.match(result.risks.join('\n'), /span\.a .*remoteItems .*字体 A/);
  assert.match(result.risks.join('\n'), /a > i .*remoteItems .*字体 B/);
});

test('a loop with lifecycle data warns about local pseudo text without collecting it', () => {
  const result = scan('<nav style="font-family:Arial" v-for="item in items"><i></i></nav>',
    'new Vue({data:{items:[]},mounted(){this.items=remote;}});',
    { cssFiles: [{ content: 'nav i::before{font-family:B;content:"标题"}' }] });
  chars(result.B, '');
  assert.match(result.risks.join('\n'), /i::before .*item in items .*字体 B/);
});

test('known empty v-for does not report descendant risks', () => {
  const result = scan('<nav v-for="item in []"><span class="b">{{item.name}}</span></nav>');
  chars(result.B, '');
  assert.deepEqual(result.risks, []);
});

test('an unresolved loop under a system font survives report filtering when all fonts are skipped', t => {
  const root = fixture(t, {
    'dist/index.html': '<link rel="stylesheet" href="base.css"><nav style="font-family:Arial" v-for="item in remoteItems"><b class="b">{{item.name}}</b></nav>',
  });
  const result = subset(root);
  assert.equal(result.processed.length, 0);
  assert.ok(result.report);
  const report = fs.readFileSync(result.report, 'utf8');
  assert.match(report, /index\.html.*b\.b.*\| B \|.*remoteItems/);
  assert.doesNotMatch(report, /Arial/);
});

test('isolates linked scripts and CSS for each page', t=>{
  const root=fixture(t,{
    'dist/one.html':'<link rel="stylesheet" href="one.css"><b class="text">{{label}}</b><script src="one.js"></script>',
    'dist/two.html':'<link rel="stylesheet" href="two.css"><b class="text">{{label}}</b><script src="two.js"></script>',
    'dist/one.css':'@import "base.css";.text{font-family:A}',
    'dist/two.css':'@import "base.css";.text{font-family:B}',
    'dist/one.js':'const label="甲";','dist/two.js':'const label="乙";',
  });
  subset(root);chars(manifest(root,'a'),'甲');chars(manifest(root,'b'),'乙');
});

for(const kind of ['esm','cjs']){
  test('resolves local '+kind+' modules without executing them',t=>{
    const root=fixture(t,{
      'dist/index.html':'<link rel="stylesheet" href="base.css"><b class="a">{{label}}</b><script '+(kind==='esm'?'type="module" ':'')+'src="main.js"></script>',
      'dist/main.js':kind==='esm'?'import {label} from "./labels.js";':'const {label}=require("./labels.js");',
      'dist/labels.js':kind==='esm'?'export const label="模块文案";':'module.exports={label:"模块文案"};',
    });
    const result=subset(root);chars(manifest(root,'a'),'模块文案');assert.deepEqual(result.risks,[]);
  });
}

test('module internals cannot overwrite page globals',t=>{
  const root=fixture(t,{
    'dist/index.html':'<b class="a">{{label}}{{other}}</b><script src="main.js"></script>',
    'dist/main.js':'const label="页面";const {other}=require("./labels.js");',
    'dist/labels.js':'const label="隐藏";module.exports={other:"导出"};',
  });
  subset(root);chars(manifest(root,'a'),'页面导出');
});

for(const [label,script,extra] of [
  ['missing','import {label} from "./missing.js";',{}],
  ['outside','import {label} from "../outside.js";',{'outside.js':'export const label="越界";'}],
  ['cycle','import {label} from "./cycle.js";',{'dist/cycle.js':'export {label} from "./main.js";'}],
  ['bare package','import {label} from "some-package";',{}],
]){
  test('strict mode prevents publication on '+label+' module risk',t=>{
    const root=fixture(t,{'dist/index.html':'<b class="a">{{label}}</b><script src="main.js"></script>', 'dist/main.js':script,...extra});
    assert.throws(()=>subset(root,{dynamicTextPolicy:'error'}),/动态展示文字/);
    assert.equal(fs.readFileSync(path.join(root,'dist/font/a.ttf'),'utf8'),'source-a');
    assert.equal(fs.existsSync(path.join(root,'font')),false);
  });
}

for (const [name, body, script, expected] of [
  ['optional chain continuation', '{{user?.profile.name ?? "访客"}}', 'const user=null;', '访客'],
  ['known missing optional field', '{{user?.name ?? "访客"}}', 'const user={};', '访客'],
  ['function block scope', '{{label()}}', 'function label(){const value="外";if(true){const value="内";}return value;}', '外'],
  ['unknown sibling in data factory', '{{label}}', 'new Vue({data(){return {label:"已知",other:remoteValue};}});', '已知'],
  ['basic pure string operations', '{{format(label)}}', 'const label=" a ";function format(value){return value.trim().toUpperCase()+String(2+3);}', 'A5'],
  ['bounded array mapping', '{{items.map(item=>item.name).join("、")}}', 'const items=[{name:"甲"},{name:"乙"}];', '甲、乙'],
  ['synchronous block assignment', '{{label}}', 'let label="旧";{label="新";}', '新'],
]) {
  test('additional static analysis: ' + name, () => { chars(scan(body, script).A, expected); });
}

for (const [name, script] of [
  ['callback array mutation', 'const items=["旧"];setTimeout(()=>items.push("新"),0);const label=items[0];'],
  ['called function mutation', 'let label="旧";function update(){label="新";}update();'],
  ['recursive function', 'function label(){return label();}'],
]) {
  test('additional uncertainty: ' + name, () => {
    const r=scan(name==='recursive function'?'{{label()}}':'{{label}}',script);
    assert.ok(r.risks.length,name);
  });
}

test('style arrays respect the last property assignment', () => {
  const r=scan('<b :style="[{fontFamily:\'A\'},{fontFamily:\'B\'}]">文字</b>');
  chars(r.B,'文字');chars(r.A,'');
});

test('v-text displays literal markup and replaces original children', () => {
  const r=scan('<b v-text="markup">不要</b>','const markup="<i>&amp;</i>";');
  chars(r.A,'<i>&amp;</i>');
});

test('literal require cycles report a dependency risk without executing modules',t=>{
  const root=fixture(t,{
    'dist/index.html':'<b class="a">{{label}}</b><script src="main.js"></script>',
    'dist/main.js':'const {label}=require("./a.js");',
    'dist/a.js':'const {label}=require("./b.js");module.exports={label};',
    'dist/b.js':'const {label}=require("./a.js");module.exports={label};',
  });
  assert.throws(()=>subset(root,{dynamicTextPolicy:'error'}),/动态展示文字/);
  assert.equal(fs.readFileSync(path.join(root,'dist/font/a.ttf'),'utf8'),'source-a');
});

test('local module analysis never executes effects',t=>{
  const marker=path.join(os.tmpdir(),'mikit-must-not-execute-'+Date.now());
  const root=fixture(t,{
    'dist/index.html':'<b class="a">{{label}}</b><script src="main.js"></script>',
    'dist/main.js':'const {label}=require("./labels.js");',
    'dist/labels.js':'require("node:fs").writeFileSync('+JSON.stringify(marker)+',"unsafe");module.exports={label:"安全"};',
  });
  subset(root);assert.equal(fs.existsSync(marker),false);chars(manifest(root,'a'),'安全');
});

for (const [name, code, main] of [
  ['default function','export default function(value){return value+"函数";}','import format from "./labels.js";const label=format("默认");'],
  ['named function','export function format(value){return value+"函数";}','import {format} from "./labels.js";const label=format("命名");'],
  ['namespace','export const label="命名空间";','import * as labels from "./labels.js";const label=labels.label;'],
  ['CJS member export','module.exports.label="成员导出";','const {label}=require("./labels.js");'],
  ['CJS named export','exports.label="成员导出";','const {label}=require("./labels.js");'],
  ['CJS default import','module.exports={label:"默认导入"};','import labels from "./labels.js";const label=labels.label;'],
]) {
  test('module export: '+name,t=>{
    const root=fixture(t,{'dist/index.html':'<b class="a">{{label}}</b><script src="main.js"></script>',
      'dist/main.js':main,'dist/labels.js':code});
    const result=subset(root);assert.ok(manifest(root,'a').length);assert.deepEqual(result.risks,[]);
  });
}

test('unknown object class flag expands both font possibilities with a risk',()=>{
  const r=scan('<b :class="{b:active}">文字</b>');
  chars(r.A,'文字');chars(r.B,'文字');assert.ok(r.risks.length);
});

test('strict mode rejects a symlink dependency outside output without publishing',t=>{
  const root=fixture(t,{'dist/index.html':'<b class="a">{{label}}</b><script src="main.js"></script>',
    'dist/main.js':'import {label} from "./escape/labels.js";','outside/labels.js':'export const label="越界";'});
  fs.symlinkSync(path.join(root,'outside'),path.join(root,'dist/escape'),'junction');
  assert.throws(()=>subset(root,{dynamicTextPolicy:'error'}),/动态展示文字/);
  assert.equal(fs.readFileSync(path.join(root,'dist/font/a.ttf'),'utf8'),'source-a');
  assert.equal(fs.existsSync(path.join(root,'font')),false);
});

test('parenthesized expressions remain valid and known-empty stays risk-free',()=>{
  const r=scan('{{(label)}}/{{(1+2)}}/{{user?.missing}}','const label="括号";const user={};');
  chars(r.A,'括号/3');assert.deepEqual(r.risks,[]);
});

test('candidate and recursion limits cannot publish in strict mode',t=>{
  const root=fixture(t,{'dist/index.html':'<b class="a">{{label()}}</b><script>function label(){return label();}</script>'});
  assert.throws(()=>subset(root,{dynamicTextPolicy:'error'}),/动态展示文字/);
  assert.equal(fs.readFileSync(path.join(root,'dist/font/a.ttf'),'utf8'),'source-a');
  assert.equal(fs.existsSync(path.join(root,'font')),false);
});

test('CSS url imports and inline cascade remain scoped to their page',t=>{
  const root=fixture(t,{
    'dist/index.html':'<link rel="stylesheet" href="site.css"><style>.text{font-family:B}</style><b class="text">乙</b>',
    'dist/site.css':'@import url(base.css);.text{font-family:A}',
    'dist/other.html':'<link rel="stylesheet" href="site.css"><b class="text">甲</b>',
  });
  subset(root);chars(manifest(root,'a'),'甲');chars(manifest(root,'b'),'乙');
});

test('complete documents do not inherit unrelated unlinked stylesheets',t=>{
  const root=fixture(t,{'dist/index.html':'<!doctype html><html><body><b class="a">未引用</b></body></html>'});
  const result=subset(root);assert.equal(result.processed.length,0);
  assert.equal(fs.existsSync(path.join(root,'dist/font/txt/a.txt')),false);
});

test('dynamic CSS variables warn instead of silently guessing a font',()=>{
  const r=scan('<b :style="style">文字</b>','const style="font-family:var(--remote-font)";');
  assert.ok(r.risks.length);
});

test('Vue method parameters do not shadow this data properties',()=>{
  const r=scan('{{format("参数")}}','new Vue({data:{name:"数据"},methods:{format(name){return this.name+name;}}});');
  chars(r.A,'数据参数');assert.deepEqual(r.risks,[]);
});

test('hoisted mutating calls cannot leave a stale initializer unnoticed',()=>{
  const r=scan('{{copy}}','function update(){label="新";}let label="旧";update();const copy=label;');
  assert.ok(r.risks.length);
});

test('destructured block locals do not leak into the page',()=>{
  const r=scan('{{label}}','const label="外";{const {label}={label:"内"};}');
  chars(r.A,'外');assert.deepEqual(r.risks,[]);
});

for (const [name,script] of [
  ['named factory','function data(){return {label:"文案"};}new Vue({data});'],
  ['referenced object','const data={label:"文案"};new Vue({data});'],
]) {
  test('Vue data supports '+name,()=>{
    const r=scan('{{label}}',script);chars(r.A,'文案');assert.deepEqual(r.risks,[]);
  });
}

test('repeated linked styles keep document cascade order',t=>{
  const root=fixture(t,{'dist/index.html':'<link rel="stylesheet" href="a.css"><link rel="stylesheet" href="b.css"><link rel="stylesheet" href="a.css"><b class="text">甲</b>',
    'dist/a.css':'@import "base.css";.text{font-family:A}','dist/b.css':'.text{font-family:B}'});
  subset(root);chars(manifest(root,'a'),'甲');assert.equal(fs.existsSync(path.join(root,'dist/font/txt/b.txt')),false);
});

test('inline style imports use the page as dependency base',t=>{
  const root=fixture(t,{'dist/index.html':'<style>@import "base.css";</style><b class="a">甲</b>'});
  subset(root);chars(manifest(root,'a'),'甲');
});

test('CLI strict-mode diagnostics identify page expression and font without a stack',t=>{
  const root=fixture(t,{'dist/index.html':'<link rel="stylesheet" href="base.css"><b class="a">{{remoteLabel}}</b>',
    'package.json':JSON.stringify({mikit:{font:{dynamicTextPolicy:'error'}}})});
  const {spawnSync}=require('node:child_process');
  const result=spawnSync(process.execPath,[path.resolve(__dirname,'../bin/mikit.js'),'font'],{cwd:root,encoding:'utf8'});
  assert.equal(result.status,1,result.stderr);assert.match(result.stderr,/\[mikit font\]/);
  assert.match(result.stderr,/index\.html/);assert.match(result.stderr,/remoteLabel/);assert.match(result.stderr,/字体 A/);
  assert.doesNotMatch(result.stderr,/\n\s+at /);
  assert.equal(fs.readFileSync(path.join(root,'dist/font/a.ttf'),'utf8'),'source-a');
  assert.equal(fs.existsSync(path.join(root,'font')),false);
});

test('Vue event: positional argument and popup before trigger in DOM order', () => {
  const r = scan(`<section v-if="detail" class="b"><i v-for="line in detail.lines">-{{line}}</i><b v-for="hero in detail.heroes">{{hero.name}}</b></section>
    <a v-for="(item, index) in items" @click.prevent="open(index, item, $event.currentTarget)">{{item.title}}</a>`,
    `new Vue({data: {detail: null, items: [
      {title:'玩法', lines:['天命','之谷'], key:'skip'}, {title:'觉醒', heroes:[{name:'周瑜', image:'x.png'}]}
    ]}, methods: {open(i, row, trigger) { this.trigger = trigger; this.detail = row; this.showPop('弹窗'); },
      close() { this.detail = null; }}});`);
  chars(r.A, '玩法觉醒');
  chars(r.B, '-天命之谷周瑜');
  assert.deepEqual(r.risks, []);
});

test('Vue event: direct selection uses nested loop aliases, keeps initial item and combines triggers', () => {
  const r = scan(`<div v-for="group in groups"><a v-for="entry in group.rows"><i v-on:click="detail = entry"></i></a></div>
    <a v-for="row in extra" @mouseenter="detail = row"></a><b class="b">{{detail.name}}</b>`,
    `new Vue({data: {detail:{name:'初'}, groups:[{rows:[{name:'甲'}]},{rows:[{name:'乙'}]}],extra:[{name:'丙'}]}});`);
  chars(r.A, '');
  chars(r.B, '初甲乙丙');
  assert.deepEqual(r.risks, []);
});

test('Vue event: keep unresolved writes visible alongside known popup choices', () => {
  const r = scan('<a v-for="item in items" @click="open(item)"></a><i>{{detail.name}}</i>',
    `new Vue({data:{items:[{name:'可见'}],detail:null},methods:{open(row){this.detail=row;},refresh(){this.detail=remote;}}});`);
  chars(r.A, '可见');
  assert.ok(r.risks.some(message => message.includes('detail') && message.includes('未执行')));
});

test('Vue event: skip nested callbacks and reassigned parameters', () => {
  const r = scan('<a v-for="item in items" @click="open(item)"></a>{{detail.name}}{{other.name}}',
    `new Vue({data:{items:[{name:'错误'}],detail:null,other:null},methods:{open(row){
      setTimeout(()=>{this.other=row;}); row=remote; this.detail=row;
    }}});`);
  chars(r.A, '');
  assert.ok(r.risks.some(message => message.includes('detail')));
  assert.ok(r.risks.some(message => message.includes('other')));
});

test('Vue event: a shared method with an unknown second source still warns at the displayed field', () => {
  const r = scan('<b v-for="item in items" @click="open(item)"></b><a @click="open(remote)"></a>{{detail.name}}',
    `new Vue({data:{items:[{name:'甲'}], detail:null},methods:{open(item){this.detail=item;}}});`);
  chars(r.A, '甲');
  assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 A')));
});

const popupTemplate = '<a v-for="item in items" @click="open(item)"></a><b class="b">{{detail.name}}</b>';

test('Vue event: combine a lifecycle argument with the list without collecting hidden fields', () => {
  const r = scan(popupTemplate, `new Vue({data:{items:[{name:'点击'}],detail:null},
    mounted(){this.open({name:'初始',id:'skip'});},methods:{open(row){this.detail=row;}}});`);
  chars(r.B, '点击初始');
  assert.deepEqual(r.risks, []);
});

test('Vue event: an unresolved script caller keeps known choices and warns at the popup', () => {
  const r = scan(popupTemplate, `new Vue({data:{items:[{name:'点击'}],detail:null},
    mounted(){this.open({name:'初始'});},methods:{open(row){this.detail=row;},refresh(row){this.open(row);}}});`);
  chars(r.B, '点击初始');
  assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
});

for (const mutation of ["row.name='替换'", "if (enabled) Object.assign(row,{name:'替换'})", "setTimeout(()=>{row.name='替换'})"]) {
  test('Vue event: flag changes to a selected parameter after assignment: ' + mutation, () => {
    const r = scan(popupTemplate, `new Vue({data:{items:[{name:'点击'}],detail:null},
      methods:{open(row){this.detail=row;${mutation};}}});`);
    chars(r.B, '点击');
    assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
  });
}

test('Vue event: changing a different argument or reading the selected item is safe', () => {
  const r = scan(popupTemplate.replace('open(item)', 'open(item, $event.currentTarget)'),
    `new Vue({data:{items:[{name:'点击'}],detail:null},methods:{open(row,trigger){
      this.detail=row;trigger.title=row.name;this.showPop('detail');}}});`);
  chars(r.B, '点击');
  assert.deepEqual(r.risks, []);
});

function popupScript(after = '', external = '') {
  return `const app = new Vue({data:{items:[{name:'点击'}],detail:null,active:false},
    methods:{open(row){this.detail=row;${after}},rename(value){value.name='替换';}}});${external}`;
}

const inlinePopupScript = `new Vue({data:{items:[{name:'点击'}],detail:null}});`;

test('Vue event: strict mode blocks an inline edit of the selected popup object before publishing', t => {
  const html = popupTemplate.replace('open(item)', `detail=item; detail.name='替换'`);
  const script = inlinePopupScript;
  const r = scan(html, script);
  chars(r.B, '点击');
  assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
  const root = fixture(t, { 'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${script}</script>` });
  assert.throws(() => subset(root, { dynamicTextPolicy: 'error' }), /动态展示文字.*detail\.name/);
  assert.equal(fs.readFileSync(path.join(root, 'dist/font/b.ttf'), 'utf8'), 'source-b');
});

for (const handler of [
  `detail=item; item.name=remote`,
  `detail=item; const chosen=detail; chosen['name']=remote`,
  `detail=item; if (active) Object.assign(detail, remote)`,
  `detail=item; rename(detail)`,
  `detail=item; setTimeout(()=>{this.detail.name=remote})`,
  `open(item); detail.name=remote`,
  `open(item); item.name=remote`,
]) {
  test('Vue event: warn about inline changes to the selected object in ' + handler, () => {
    const r = scan(popupTemplate.replace('open(item)', handler), handler.startsWith('open(') ? popupScript() : inlinePopupScript);
    chars(r.B, '点击');
    assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
  });
}

for (const [label, change] of [
  ['literal write', `this['detail'].name='替换'`],
  ['literal alias', `const chosen=this['detail']; chosen.name='替换'`],
  ['dynamic write', `this[key].name='替换'`],
  ['dynamic alias', `const chosen=this[key]; chosen.name='替换'`],
  ['dynamic replacement', `this[key]=remote`],
]) {
  test('Vue member: strict mode blocks ' + label, t => {
    const html = popupTemplate.replace('open(item)', `detail=item; ${change}`);
    const r = scan(html, inlinePopupScript);
    chars(r.B, '点击');
    assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
    const root = fixture(t, { 'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${inlinePopupScript}</script>` });
    assert.throws(() => subset(root, { dynamicTextPolicy: 'error' }), /动态展示文字.*detail\.name/);
    assert.equal(fs.readFileSync(path.join(root, 'dist/font/b.ttf'), 'utf8'), 'source-b');
  });
}

for (const field of ['this.detail', `this['detail']`, 'this["detail"]']) {
  test('Vue member: direct selection and read through ' + field, () => {
    const html = popupTemplate.replace('open(item)', `${field}=item; const chosen=${field}; log(chosen.name)`.replaceAll('"', '&quot;'));
    const r = scan(html, inlinePopupScript);
    chars(r.B, '点击');
    assert.deepEqual(r.risks, []);
  });

  test('Vue member: combine template, lifecycle and external calls assigning ' + field, () => {
    const r = scan(popupTemplate.replace('open(item)', `this['open'](item)`),
      `const app=new Vue({data:{items:[{name:'点击'}],detail:null}, mounted(){this['open']({name:'初始'})},
        methods:{open(row){${field}=row;}}}); app["open"]({name:'外部'});`);
    chars(r.B, '点击初始外部');
    assert.deepEqual(r.risks, []);
  });
}

for (const change of [
  `const chosen=this['detail']; chosen['name']=remote`,
  `this['rename'](this['detail'])`,
  `const chosen=this[key]; chosen.name=remote`,
  `this[key].name=remote`,
]) {
  test('Vue member: detect method mutation through ' + change, () => {
    const r = scan(popupTemplate, popupScript(change));
    chars(r.B, '点击');
    assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
  });
}

for (const [label, handler, method, hook, expected] of [
  ['inline assignment', 'this[key]=item', '', '', '默认'],
  ['method assignment', 'open(item)', 'this[key]=row', '', '默认'],
  ['lifecycle edit', 'open(item)', 'this.detail=row', `mounted(){ this[key].name=remote; },`, '默认点击'],
]) {
  test('Vue member: a default value cannot hide an unresolved ' + label, () => {
    const r = scan(popupTemplate.replace('open(item)', handler),
      `new Vue({data:{items:[{name:'点击'}],detail:{name:'默认'}},${hook}methods:{open(row){${method}}}});`);
    chars(r.B, expected);
    assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
  });
}

for (const field of ['this.detail', `this['detail']`, 'this[key]']) {
  test('Vue member: lifecycle alias writes warn but reads stay safe for ' + field, () => {
    const script = change => `new Vue({data:{items:[{name:'点击'}],detail:{name:'默认'}},
      mounted(){const chosen=${field}; ${change}},methods:{open(row){this.detail=row;}}});`;
    const r = scan(popupTemplate, script(`chosen['name']='替换'`));
    chars(r.B, '默认点击');
    assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
    const read = scan(popupTemplate, script('log(chosen.name)'));
    chars(read.B, '默认点击');
    assert.deepEqual(read.risks, []);
  });
}

test('Vue member: an explicit this field is distinct from a same-named loop alias', () => {
  const html = popupTemplate.replace('item in items', 'detail in items').replace('open(item)', `this['detail']=detail`);
  const r = scan(html, inlinePopupScript);
  chars(r.B, '点击');
  assert.deepEqual(r.risks, []);
});

test('Vue member: Object.assign reads a source object, but can modify its target', () => {
  const copy = scan(popupTemplate, popupScript(`Object['assign']({}, this['detail'])`));
  chars(copy.B, '点击');
  assert.deepEqual(copy.risks, []);
  const edit = scan(popupTemplate, popupScript(`Object['assign'](this['detail'], remote)`));
  chars(edit.B, '点击');
  assert.ok(edit.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
});

const nestedPopup = popupTemplate.replace('detail.name', 'detail.info.name');
function nestedScript(after = '', mounted = '') {
  return `new Vue({data:{items:[{info:{name:'点击'}}],detail:null},mounted(){${mounted}},
    methods:{open(row){this.detail=row;${after}}}});`;
}

const selectGroup = '<a v-for="g in groups" @click="selected=g"></a>';
const selectItem = '<i v-for="item in selected.items" @click="detail=item"></i>';
const showDetail = '<b class="b">{{detail.name}}</b>';
const groupScript = `new Vue({data:{groups:[{items:[{name:'替换'}]}],selected:{items:[{name:'原字'}]},detail:null}})`;

for (const [order, triggers] of [['forward', selectGroup + selectItem], ['reverse', selectItem + selectGroup]]) {
  test('Vue dependency: linked lists include later choices in ' + order + ' order', t => {
    const html = triggers + showDetail;
    const root = fixture(t, { 'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${groupScript}</script>` });
    subset(root, { dynamicTextPolicy: 'error' });
    chars(manifest(root, 'b'), '原字替换');
    assert.deepEqual(scan(html, groupScript).risks, []);
  });
}

test('Vue dependency: a method selection feeds a later loop through multiple levels', () => {
  const html = selectItem + selectGroup.replace('selected=g', 'choose(g)').replace('in groups', 'in category.groups') +
    '<a v-for="c in categories" @click="category=c"></a>' + showDetail;
  const script = `new Vue({data:{categories:[{groups:[{items:[{name:'联动'}]}]}],category:null,selected:null,detail:null},
    methods:{choose(group){this.selected=group}}})`;
  const r = scan(html, script);
  chars(r.B, '联动');
  assert.deepEqual(r.risks, []);
});

test('Vue dependency: external instance aliases retain known calls and allow primitive reads', () => {
  const r = scan(popupTemplate, popupScript('', `const vm=app; vm.open({name:'初始'}); log(vm.detail.name)`));
  chars(r.B, '点击初始');
  assert.deepEqual(r.risks, []);
});

test('Vue dependency: cycles warn and retain known choices', () => {
  const r = scan(selectGroup.replace('in groups', 'in selected.groups') + selectItem + showDetail, groupScript.replace('selected:{items', 'selected:{groups:[],items'));
  chars(r.B, '原字');
  assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('循环依赖')));
});

for (const [label, html, script] of [
  ['another event', `<a v-for="item in items" @mouseenter="item.name='替换'" @click="detail=item"></a>` + showDetail, inlinePopupScript],
  ['another child', `<div v-for="item in items"><a @click="open(item)"></a><i @mouseenter="rename(item)"></i></div>` + showDetail, popupScript()],
  ['external callback', popupTemplate, popupScript('', `setTimeout(()=>{if(app.detail) app.detail.name='替换'},5000)`)],
  ['external assignment', popupTemplate, popupScript('', `app.detail={name:'替换'}`)],
  ['instance alias', popupTemplate, popupScript(`const vm=this; vm.detail.name='替换'`)],
  ['external alias', popupTemplate, popupScript('', `const vm=app; const d=vm['detail']; d.name='替换'`)],
  ['destructured member', nestedPopup, nestedScript(`const {info}=row; info.name='替换'`)],
  ['renamed member', nestedPopup, nestedScript(`let d; ({info:d}=row); d.name='替换'`)],
  ['instance destructuring', nestedPopup, nestedScript(`const {detail:{info}}=this; info.name='替换'`)],
]) {
  test('Vue dependency: strict mode catches ' + label, t => {
    const root = fixture(t, { 'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${script}</script>` });
    assert.throws(() => subset(root, { dynamicTextPolicy: 'error' }), /动态展示文字.*detail\.(info\.)?name/);
    assert.equal(fs.readFileSync(path.join(root, 'dist/font/b.ttf'), 'utf8'), 'source-b');
    const r = scan(html, script);
    chars(r.B, '点击');
    assert.ok(r.risks.some(message => message.includes('detail.') && message.includes('字体 B')));
  });
}

const linkedTrigger = '<i v-for="choice in others" @click="selected=choice"></i><button @click="show()">查看</button>';
const linkedScript = `new Vue({data:{items:[{name:'点击'}],detail:null,selected:{name:'原字'},others:[{name:'替换'}]},
  methods:{show(){this.open(this.selected)},open(row){this.detail=row}}})`;

for (const [label, html, script, expected] of [
  ['lifecycle instance alias', popupTemplate, popupScript().replace('methods:', `mounted(){const vm=this;vm.open({name:'替换'})},methods:`), '点击替换'],
  ['method instance alias', popupTemplate, popupScript().replace('methods:{', `methods:{show(){const vm=this;vm['open']({name:'替换'})},`), '点击替换'],
  ['method argument after selection', popupTemplate + linkedTrigger, linkedScript, '点击原字替换'],
  ['reverse order selection', linkedTrigger + popupTemplate, linkedScript, '点击原字替换'],
]) {
  test('Vue review: strict mode collects ' + label, t => {
    const root = fixture(t, { 'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${script}</script>` });
    subset(root, { dynamicTextPolicy: 'error' });
    chars(manifest(root, 'b'), expected);
    assert.deepEqual(scan(html, script).risks, []);
  });
}

const editOtherLoop = `<i v-for="row in items" @mouseenter="row.name='替换'"></i>`;
const nestedCallback = `[{name:'替换'}].forEach(item => open(item))`;
for (const [label, html, script, known = '点击'] of [
  ['shared list', popupTemplate + editOtherLoop, popupScript()],
  ['shared list in reverse order', editOtherLoop + popupTemplate, popupScript()],
  ['shared list member path', popupTemplate.replace('in items', 'in group.items') + editOtherLoop.replace('in items', "in group['items']"),
    popupScript().replace('items:[', 'group:{items:[').replace('],detail:', ']},detail:')],
  ['shared list helper', popupTemplate + editOtherLoop.replace("row.name='替换'", 'rename(row)'), popupScript()],
  ['block assignment', popupTemplate, popupScript(`let saved; if(row){saved=row} saved.name='替换'`)],
  ['many conditional aliases', popupTemplate, popupScript(`let saved=row; ${Array.from({length: 24}, (_, i) =>
    `if(active){saved=saved.key${i}}`).join('')} saved.name='替换'`)],
  ['alternative block assignments', popupTemplate, popupScript(`let saved; if(active){saved=row}else{saved=this.other} saved.name='替换'`)],
  ['callback local variable', popupTemplate.replace('open(item)', `others.forEach(other => {const item=other; open(item)})`), popupScript(), ''],
  ['callback parameter', popupTemplate.replace('open(item)', nestedCallback), popupScript(), ''],
  ['callback direct assignment', popupTemplate.replace('open(item)', nestedCallback.replace('open(item)', 'detail=item')), inlinePopupScript, ''],
  ['callback plus safe choice', popupTemplate.replace('open(item)', 'open(item);' + nestedCallback), popupScript()],
  ['other mutable argument', popupTemplate + linkedTrigger, linkedScript.replace('this.open(this.selected)', 'rename(this.selected);this.open(this.selected)'), '点击原字替换'],
]) {
  test('Vue review: strict mode rejects ' + label, t => {
    const r = scan(html, script);
    assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
    chars(r.B || '', known);
    const root = fixture(t, { 'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${script}</script>` });
    assert.throws(() => subset(root, { dynamicTextPolicy: 'error' }), /动态展示文字.*detail\.name/);
    assert.equal(fs.readFileSync(path.join(root, 'dist/font/b.ttf'), 'utf8'), 'source-b');
  });
}

test('Vue review: local declarations and unrelated callback parameters do not change the selection', () => {
  const r = scan(popupTemplate.replace('open(item)', 'items.forEach(other => open(item))'),
    popupScript(`let saved={}; if(row){const saved=row} saved.name='其他'`));
  chars(r.B, '点击');
  assert.deepEqual(r.risks, []);
});

test('Vue review: replacing a local before editing it leaves the selection unchanged', () => {
  const r = scan(popupTemplate, popupScript(`let saved=row; saved={}; saved.name='其他'`));
  chars(r.B, '点击');
  assert.deepEqual(r.risks, []);
});

test('Vue review: a cyclic method argument preserves the known list and warns', () => {
  const r = scan(popupTemplate, linkedScript.replace('this.open(this.selected)', 'this.open(this.detail)'));
  chars(r.B, '点击');
  assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('循环依赖')));
});

const popupHook = hook => popupScript().replace('methods:', `mounted(){${hook}},methods:`);
const childLists = `<div v-for="group in groups">${popupTemplate.replace(showDetail, '').replace('in items', 'in group.items')}
  ${editOtherLoop.replace('in items', 'in group.items')}</div>${showDetail}`;
const childListScript = popupScript().replace('items:[', 'groups:[{items:[').replace('],detail:', ']}],detail:');
const listOnly = popupTemplate.replace('detail.name', 'items[0].name');
const computedTitle = member => inlinePopupScript.replace('}});', `},computed:{title(){return ${member} ? ${member}.name : '初始'}}});`);
const titleTemplate = popupTemplate.replace('open(item)', 'detail=item').replace('detail.name', 'title');
const textUpdate = `<a v-for="item in items" @click="label=item"></a><button @click="label += '替换'"></button><b class="b">{{label}}</b>`;
const textData = `new Vue({data:{items:['点击'],label:''}})`;

const selectedList = listOnly.replace('open(item)', 'detail=item');
const changeSelection = `<button v-if="detail" @click="detail.name='替换'"></button>`;
const viaComputed = listOnly.replace('in items', 'in visible');
const computedItems = (expr, change = `row.name='替换'`) => popupScript(change)
  .replace('methods:', `computed:{visible(){return ${expr}}},methods:`);
const rowView = handler => `<b class="b" v-for="item in items" @click="${handler}">{{item.name}}</b>`;
const indexData = `new Vue({data:{index:0,items:[{name:'点击'},{name:'替换'}]}})`;
const switchItem = handler => `<button @click="${handler}"></button><b class="b">{{items[index].name}}</b>`;

const groupName = 'groups[0].items[0].name';
const groupView = `<b class="b">{{${groupName}}}</b>`;
const groupData = groupScript.replace('替换', '点击');
const indexedItems = selectItem.replace('selected.items', 'groups[index].items') + changeSelection + groupView;
const indexedData = groupData.replace('groups:[', 'index:0,groups:[');
const chainedItems = (expr, edit) => computedItems('this.filtered', edit).replace('computed:{', `computed:{filtered(){return ${expr}},`);
const templateCall = popupTemplate + '<button @click="open(selected)"></button>';
const templateData = popupScript().replace('detail:null', "selected:{name:'替换'},detail:null");
const toggleDetail = popupScript('this.detail.active=true');
const lineView = expr => popupTemplate.replace('detail.name', expr);
const lineData = edit => popupScript(edit).replace("name:'点击'", "lines:['点击']");

const copyView = '<b class="b">{{copy.name}}</b>';
const copyData = (sources, key = '.name') => `new Vue({data:{info:{name:'点击'}},
  computed:{copy(){return Object.assign({},${sources})}},methods:{change(){this.info${key}='替换'}}})`;
const inlineCall = handler => popupTemplate + `<button @click="${handler}"></button>`;
const selectedView = lineView('selected.name') + changeSelection;
const selectedHook = argument => templateData.replace("name:'替换'", "name:'点击'")
  .replace('methods:', `mounted(){this.open(${argument})},methods:`);

const nestedSelection = selectedView.replace('selected.name', 'selected.row.name');
const nestedSelectionData = selectedHook('this.selected.row').replace("selected:{name:'点击'}", "selected:{name:'点击',row:{name:'点击'}}");

const resetView = lineView("detail ? detail.name : '关闭'") + '<button @click="close()"></button>';
const resetData = popupScript().replace('detail:null', "detail:{name:'初始'}").replace('methods:{', 'methods:{close(){this.detail=null},');
const mountedData = popupScript().replace('data:', "el:'#app',data:");
const mountedView = `<div id="app">${popupTemplate}</div>`;
const remoteButton = '<button @click="open(remote)"></button>';
const indexedPopup = '<button @click="open(items[index])"></button>' + showDetail;
const indexedPopupData = popupScript().replace("items:[{name:'点击'}]", "index:1,items:[{name:'甲'},{name:'乙'}]");

for (const [key, expression, change] of [
  ['class', 'info.classes', 'this.info.classes.active=true'],
  ['class', '[info.classes]', 'this.info.classes.active=true'],
  ['style', 'info.style', "this.info.style.fontFamily='B'"],
  ['style', '[info.style]', "this.info.style.fontFamily='B'"],
]) {
  test('Vue bindings: strict mode checks edits in ' + expression, t => {
    const html = `<button @click="change()"></button><b class="base" :${key}="${expression}">文字</b><b class="b">原</b>`;
    const script = `new Vue({data:{info:{classes:{active:false},style:{fontFamily:'A'}}},methods:{change(){${change}}}})`;
    const css = '.base{font-family:A}.base.active{font-family:B}.b{font-family:B}';
    const options = { cssFiles: [{ content: css }] };
    const root = fixture(t, {
      'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${script}</script>`,
      'dist/base.css': '@font-face{font-family:A;src:url(font/a.ttf)}@font-face{font-family:B;src:url(font/b.ttf)}' + css,
    });
    assert.throws(() => subset(root, { dynamicTextPolicy: 'error' }), /动态展示文字/);
    for (const font of ['a', 'b']) {
      assert.equal(fs.readFileSync(path.join(root, `dist/font/${font}.ttf`), 'utf8'), `source-${font}`);
      assert.equal(fs.existsSync(path.join(root, `dist/font/txt/${font}.txt`)), false);
    }
    const r = scan(html, script, options);
    assert.ok(r.risks.some(message => message.includes(`表达式 ${expression} | 字体 A`)), JSON.stringify(r.risks));
    const stable = scan(html, script.replace(change, 'this.info.other=true'), options);
    chars(stable.A, '文字'); chars(stable.B, '原');
    assert.deepEqual(stable.risks, []);
  });
}

const modelRows = (list, field = 'name') => `<div v-for="item in ${list}">
  <input v-model="item.${field}"><b class="b">{{ item.name }}</b></div>`;
const guardedLists = ['(items)', 'items || []', 'items ?? []', 'true ? items : []', 'false ? [] : items',
  'items.map(x => x) || []', '(items || []).map(x => (x))', 'items?.map(x => x)'];
const modelSelect = '<select v-model="index"><option :value="0">一</option><option :value="1">二</option></select>';
const modelData = indexedPopupData.replace('index:1', 'index:0').replace('甲', '点击');
const eventObject = handler => popupTemplate + `<button v-on="${handler}"></button>`;
const mappedView = (callback, read = 'groups[0].details.name') =>
  `<button v-for="item in groups.map(${callback})" @click="open(item)"></button><b class="b">{{${read}}}</b>`;
const mappedData = (change = "row.name='更新'") => popupScript(change)
  .replace("items:[{name:'点击'}]", "groups:[{name:'其他',details:{name:'点击'}}]");

test('Vue flow: a map parameter shadows the same Vue data name', () => {
  const result = scan(mappedView('selected => selected.details || selected', 'selected.name'),
    mappedData().replace('detail:null', "selected:{name:'点击'},detail:null"));
  chars(result.B, '点击');
  assert.ok(result.risks.some(message => message.includes('影响 groups')));
  assert.ok(!result.risks.some(message => message.includes('表达式 selected.name')));
});

for (const [label, html, script, expected] of [
  ...guardedLists.map(list => ['guarded sibling ' + list, modelRows(list, 'active'), inlinePopupScript, '点击']),
  ...[
    'const wrap={row}; wrap.row={}; wrap.row.name="其他"',
    'const wrap={row}; const copy={...wrap,row:{}}; copy.row.name="其他"',
    'const wrap={row}; wrap.row.active=true', 'const wrap={row}; wrap.row={}',
    'const wrap={...row}; wrap.name="其他"', 'const wrap=[{...row}]; wrap[0].name="其他"',
    'const wrap={row,row:{}}; wrap.row.name="其他"', 'const wrap=[row,{}]; wrap[1].name="其他"',
    'const wrap={row}; log(wrap.row.name)', 'const copy=[...arguments]; copy[0]={}',
  ].map(code => ['container safe ' + code, popupTemplate, popupScript(code), '点击']),
  ['guarded literal sibling', modelRows("[{name:'点击'}]", 'active'), inlinePopupScript, '点击'],
  ['transparent event read', eventObject('{click: () => (detail).active=true}'), popupScript(), '点击'],
  ['transparent event argument', popupTemplate.replace('@click="open(item)"', 'v-on="{click: () => (open)((item))}"'), popupScript(), '点击'],
  ['model string options', modelSelect.replaceAll(':value', 'value') + indexedPopup, modelData, '点击乙'],
  ['arguments read only', popupTemplate, popupScript('log(arguments[0].name)'), '点击'],
  ['model static options', modelSelect + indexedPopup, modelData, '点击乙'],
  ['model after selection', indexedPopup + modelSelect, modelData, '点击乙'],
  ['unrelated model member', rowView('') + '<input v-model="items[0].active">', inlinePopupScript, '点击'],
  ['model under v-pre', indexedPopup + '<div v-pre><input v-model="index"></div>', modelData, '点击'],
  ['event object arrow', eventObject('{ click: () => open(selected) }'), templateData, '点击替换'],
  ['event object shorthand method', eventObject('{ click() { open(selected) } }'), templateData, '点击替换'],
  ['event object loop', popupTemplate.replace('@click="open(item)"', 'v-on="{ click: () => open(item) }"'), popupScript(), '点击'],
  ['event object inline assignment', eventObject('{click: () => detail=selected}'), templateData, '点击替换'],
  ['mapped unrelated member', mappedView('x => x.details'), mappedData('row.active=true'), '点击'],
  ['mapped sibling', mappedView('x => x.details', 'groups[0].name'), mappedData(), '其他'],
  ['arguments sibling', popupTemplate, popupScript('arguments[0].active=true'), '点击'],
  ['arguments nested function', popupTemplate, popupScript("function other(){ arguments[0].name='其他' }"), '点击'],
  ['arguments other parameter', popupTemplate, popupScript("arguments[1].name='其他'").replace('open(row)', 'open(row,other)'), '点击'],
  ['method reset', resetView, resetData, '初始点击关闭'],
  ['bracket reset', resetView, resetData.replace('this.detail=null', "this['detail']=null"), '初始点击关闭'],
  ['inline reset', resetView.replace('close()', 'detail=null'), resetData.replace('close(){this.detail=null},', ''), '初始点击关闭'],
  ['direct read after reset', inlineCall('close()'), resetData, '初始点击'],
  ['mounted events only', mountedView + remoteButton, mountedData, '点击'],
  ['mounted root handler', `<div id="app" @click="open({name:'初始'})">${popupTemplate}</div>` + remoteButton, mountedData, '点击初始'],
  ['indexed template argument', indexedPopup, indexedPopupData, '乙'],
  ['indexed inline assignment', indexedPopup.replace('open(items[index])', 'detail=items[index]'),
    `new Vue({data:{index:1,items:[{name:'甲'},{name:'乙'}],detail:null}})`, '乙'],
  ['indexed selection leaves other rows alone', indexedPopup.replace('detail.name', 'items[0].name') + changeSelection,
    indexedPopupData, '甲'],
  ['explicit this index', indexedPopup.replace('items[index]', 'this.items[this.index]'), indexedPopupData, '乙'],
  ['nested lifecycle source sibling', selectedView, nestedSelectionData, '点击'],
  ['overwritten edit in nested copy', copyView, copyData("Object.assign({},this.info,{name:'固定'})", '[key]'), '固定'],
  ['inline destructured alias', inlineCall("const {open:fn}=this; fn({name:'替换'})"), popupScript(), '点击替换'],
  ['copy with overwritten edit', copyView, copyData("this.info,{name:'固定'}"), '固定'],
  ['copy with overwritten unknown edit', copyView, copyData("this.info,{name:'固定'}", '[key]'), '固定'],
  ['copy with sibling edit', copyView, copyData('this.info', '.active'), '点击'],
  ['lifecycle source with sibling edit', selectedView.replace('detail.name', 'detail.active'), selectedHook('this.selected'), '点击'],
  ['inline method alias', inlineCall("const fn=open; fn({name:'替换'})"), popupScript(), '点击替换'],
  ['inline assigned alias', inlineCall("let fn; fn=this.open; fn({name:'替换'})"), popupScript(), '点击替换'],
  ['inline alias with loop item', popupTemplate.replace('open(item)', 'const fn=open; fn(item)'), popupScript(), '点击'],
  ['inline shadowed alias', inlineCall("const fn=open; rows.forEach(fn=>fn(remote))"), popupScript(), '点击'],
  ['v-pre nested handler', popupTemplate + '<div v-pre><button @click="open(remote)"></button></div>', popupScript(), '点击'],
  ['v-pre own handler and literal text', popupTemplate + '<b class="b" v-pre v-for="x in remote" @click="open(x)" v-text="x">{{x}}</b>', popupScript(), '点击{{x}}'],
  ['assigned method alias', popupTemplate, popupHook("let fn; fn=this.open; fn({name:'替换'})"), '点击替换'],
  ['external assigned alias', popupTemplate, popupScript('', "let fn; fn=app['open']; fn({name:'替换'})"), '点击替换'],
  ['unassigned Vue instance', popupTemplate, toggleDetail.replace('const app = ', ''), '点击'],
  ['assigned Vue instance', popupTemplate, toggleDetail, '点击'],
  ['template data argument', templateCall, templateData, '点击替换'],
  ['independent source of same selection', selectedList + '<i v-for="row in others" @click="detail=row; row.name=remote"></i>',
    inlinePopupScript.replace('detail:null', "others:[{name:'其他'}],detail:null"), '点击'],
  ['template argument changes another property', templateCall, templateData.replace('this.detail=row;', 'this.detail=row; row.active=true;'), '点击替换'],
  ['nested unrelated edit', selectGroup + selectItem + changeSelection.replace('detail.name', 'detail.active') + groupView, groupData, '点击'],
  ['chained unrelated edit', viaComputed, chainedItems('this.items', 'row.active=true'), '点击'],
  ['unaffected list at another index', indexedItems.replace('groups[0]', 'groups[1]'),
    indexedData.replace('groups:[', "groups:[{items:[{name:'其他'}]},"), '点击'],
  ['array with sibling edit', lineView("detail.lines.join('')"), lineData('row.active=true'), '点击'],
  ['method variable', popupTemplate, popupHook(`const fn=this.open; fn({name:'替换'})`), '点击替换'],
  ['method variable via vm', popupTemplate, popupHook(`const vm=this; const fn=vm['open']; fn({name:'替换'})`), '点击替换'],
  ['external method variable', popupTemplate, popupScript('', `const fn=app.open; fn({name:'替换'})`), '点击替换'],
  ['row toggle', rowView('item.active=!item.active'), inlinePopupScript, '点击'],
  ['selected toggle', popupTemplate, popupScript('row.active=!row.active'), '点击'],
  ['nested toggle', nestedPopup, nestedScript('const info=row.info; info.active++'), '点击'],
  ['computed toggle', viaComputed, computedItems('this.items', 'row.active=true'), '点击'],
  ['other event toggle', selectedList + `<button @click="detail.active=true"></button>`, inlinePopupScript, '点击'],
  ['replace selection', selectedList + `<button @click="detail={name:'替换'}"></button>`, inlinePopupScript, '点击'],
  ['loop index shadows data', switchItem('').replace('<button', '<button v-for="(row,index) in items" @focus="index++"'), indexData, '点击'],
  ['destructured method', popupTemplate, popupHook(`const {open}=this; open({name:'替换'})`), '点击替换'],
  ['renamed destructured method', popupTemplate, popupHook(`const vm=this; const {open:show}=vm; show({name:'替换'})`), '点击替换'],
  ['shadowed destructured method', popupTemplate, popupHook(`const {open}=this; function local(open){open({name:'其他'})}`), '点击'],
  ['guarded computed property', titleTemplate, computedTitle('this.detail'), '点击初始'],
  ['guarded computed bracket member', titleTemplate, computedTitle("this['detail']"), '点击初始'],
  ['independent child lists', childLists.replace('row in group.items', 'row in group.others'),
    childListScript.replace('items:[', `others:[{name:'其他'}],items:[`), '点击'],
  ['shadowed compound assignment', popupTemplate.replace('open(item)', `open(item); items.forEach(detail => {detail ||= {}})`), popupScript(), '点击'],
  ['read-only fallback', listOnly, popupScript(`const saved=row || {}; log(saved.name)`), '点击'],
]) {
  test('Vue flow: strict mode collects ' + label, t => {
    const r = scan(html, script);
    chars(r.B, expected);
    const root = fixture(t, { 'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${script}</script>` });
    subset(root, { dynamicTextPolicy: 'error' });
    chars(manifest(root, 'b'), expected);
    assert.deepEqual(r.risks, []);
  });
}

for (const [label, html, script, expression = 'detail.name'] of [
  ...guardedLists.map(list => ['guarded list ' + list, modelRows(list), inlinePopupScript, 'item.name']),
  ['guarded literal row', modelRows("[{name:'点击'}]"), inlinePopupScript, 'item.name'],
  ['guarded mixed fallback row', modelRows("items || [{name:'点击'}]"), inlinePopupScript.replace("[{name:'点击'}]", 'null'), 'item.name'],
  ['guarded alternative', modelRows('false ? items : others').replace('{{ item.name }}', '{{ others[0].name }}'),
    inlinePopupScript.replace('detail:null', "others:[{name:'点击'}],detail:null"), 'others[0].name'],
  ['guarded member', mappedView('x => x.details').replace('groups.map', '(groups || []).map'), mappedData(), 'groups[0].details.name'],
  ['transparent event edit', eventObject("{click: () => { (detail).name='更新' }}"), popupScript()],
  ...[
    'const wrap={}; wrap.row=row; wrap.row', 'const a=[]; a[0]=row; a[0]',
    'const wrap={row}; const copy={...wrap}; wrap.row={}; copy.row',
    'const wrap={row}; if (active) wrap.row={}; wrap.row',
    'const wrap={row}; const copy={...wrap}; const next={...copy}; next.row',
    'const wrap={row}; wrap.row', 'const wrap={saved:row}; wrap.saved', 'const wrap=[row]; wrap[0]',
    'const wrap=[...arguments]; wrap[0]', 'const wrap=[0,...arguments]; wrap[1]',
    'const wrap=[row]; const copy=[...wrap]; copy[0]', 'const wrap={row}; const copy={...wrap}; copy.row',
    'const wrap={items:[{row}]}; wrap.items[0].row', 'const wrap={row}; wrap[key]',
    'const wrap={[key]:row}; wrap.saved', 'const {saved}={saved:row}; saved',
  ].map(code => ['container edit ' + code, popupTemplate, popupScript(code + ".name='修改'")]),
  ['container escape', popupTemplate, popupScript('change({row})')],
  ['container shallow nested', nestedPopup, nestedScript("const copy={...row}; copy.info.name='修改'"), 'detail.info.name'],
  ['mapped chain', mappedView('x => x.details').replace('x.details)', 'x.details).map(y => y.row)').replace('details.name', 'details.row.name'),
    mappedData().replace("details:{name:'点击'}", "details:{row:{name:'点击'}}"), 'groups[0].details.row.name'],
  ['mapped nested list', `<div v-for="group in groups"><button v-for="item in group.items.map(x => x.details)" @click="open(item)"></button></div>
    <b class="b">{{groups[0].items[0].details.name}}</b>`, mappedData().replace('groups:[', 'groups:[{items:[').replace('],detail:', ']}],detail:'),
    'groups[0].items[0].details.name'],
  ['mapped external data reference', mappedView('x => selected', 'selected.name'),
    mappedData().replace('detail:null', "selected:{name:'点击'},detail:null"), 'selected.name'],
  ['mapped conditional external reference', mappedView('x => x.missing || selected', 'selected.name'),
    mappedData().replace('detail:null', "selected:{name:'点击'},detail:null"), 'selected.name'],
  ['arguments spread to helper', popupTemplate, popupScript('change(...arguments)')],
  ['arguments passed to helper', popupTemplate, popupScript('change(arguments)')],
  ['model input index', indexedPopup + '<input v-model="index">', modelData],
  ['model with modifiers', '<input v-model.lazy.number="index">' + indexedPopup, modelData],
  ['model unknown options', modelSelect.replace(':value="1"', ':value="remote"') + indexedPopup, modelData],
  ['model loop member', rowView('').replace('@click=""', 'v-model.trim="item.name"'), inlinePopupScript, 'item.name'],
  ['model member', popupTemplate + '<input v-model="detail.name">', popupScript()],
  ['event object unresolved', eventObject('{click: () => open(remote)}'), popupScript()],
  ['event object method reference', eventObject('{click: open}'), popupScript()],
  ['event object spread', eventObject('{...listeners}'), popupScript()],
  ['event object opaque', eventObject('listeners'), popupScript()],
  ['mapped member', mappedView('x => x.details'), mappedData(), 'groups[0].details.name'],
  ['mapped member block', mappedView("function(x){return x['details']}"), mappedData(), 'groups[0].details.name'],
  ['mapped identity', listOnly.replace('in items', 'in items.map(x => x)'), popupScript("row.name='更新'"), 'items[0].name'],
  ['mapped conditional', mappedView('x => x.details || x'), mappedData(), 'groups[0].details.name'],
  ['mapped cross event', mappedView('x => x.details') + changeSelection, mappedData(''), 'groups[0].details.name'],
  ['arguments member', popupTemplate, popupScript("arguments[0].name='修改'")],
  ['arguments alias', listOnly, popupScript("const args=arguments; args['0'].name='修改'"), 'items[0].name'],
  ['arguments arrow', popupTemplate, popupScript("const edit=()=>{arguments[0].name='修改'};edit()")],
  ['arguments unknown index', popupTemplate, popupScript("arguments[n].name='修改'")],
  ['indexed selection changes source', indexedPopup.replace('detail.name', 'items[1].name') + changeSelection,
    indexedPopupData.replace('乙', '点击'), 'items[1].name'],
  ['unknown write despite reset', inlineCall('close()'), resetData.replace("detail:{name:'初始'}", 'detail:null').replace('methods:{', 'methods:{load(){this.detail=remote},')],
  ['unknown event inside mount', mountedView.replace('</div>', remoteButton + '</div>'), mountedData],
  ['duplicate mount fallback', mountedView + '<div id="app"></div>' + remoteButton, mountedData],
  ['multiple Vue instances fallback', mountedView + remoteButton, mountedData + `new Vue({data:{other:1}})`],
  ['missing mount fallback', popupTemplate + remoteButton, mountedData],
  ['dynamic mount fallback', mountedView + remoteButton, mountedData.replace("'#app'", 'selector')],
  ['nested lifecycle selection', nestedSelection, nestedSelectionData, 'selected.row.name'],
  ['nested template selection', nestedSelection + '<button @click="open(this.selected.row)"></button>',
    nestedSelectionData.replace('this.open(this.selected.row)', ''), 'selected.row.name'],
  ['new property in copy', copyView, copyData("{name:'点击'},this.info").replace("info:{name:'点击'}", 'info:{}'), 'copy.name'],
  ['untracked method assignment', popupTemplate, popupHook('external=this.open')],
  ['edited property in copy', copyView, copyData('this.info'), 'copy.name'],
  ['last source in copy', copyView, copyData("{name:'固定'},this.info"), 'copy.name'],
  ['unknown edit in nested copy', copyView, copyData('Object.assign({},this.info)', '[key]'), 'copy.name'],
  ['lifecycle selection', selectedView, selectedHook('this.selected'), 'selected.name'],
  ['lifecycle bracket selection', selectedView, selectedHook("this['selected']"), 'selected.name'],
  ['explicit template selection', templateCall.replace('open(selected)', 'open(this.selected)').replace('detail.name', 'selected.name') + changeSelection,
    templateData.replace("name:'替换'", "name:'点击'"), 'selected.name'],
  ['unknown inline alias argument', inlineCall('const fn=open; fn(remote)'), popupScript()],
  ['escaped inline alias', inlineCall('const fn=open; register(fn)'), popupScript()],
  ['inline alias with shadowed argument', inlineCall('const fn=open; const selected=remote; fn(selected)'), templateData],
  ['unknown assigned alias argument', popupTemplate, popupHook('let fn; fn=this.open; fn(remote)')],
  ['escaped assigned alias', popupTemplate, popupHook('let fn; fn=this.open; register(fn)')],
  ['nested selection via a method', selectGroup + selectItem.replace('detail=item', 'open(item)') + groupView,
    popupScript("row.name='替换'").replace('items:[', 'groups:[{items:[').replace('],detail:', ']}],selected:null,detail:'), groupName],
  ['selection via ordinary data argument', templateCall.replace('detail.name', 'selected.name') + changeSelection,
    templateData.replace("name:'替换'", "name:'点击'"), 'selected.name'],
  ['cyclic selection with another source', selectedList + changeSelection + '<i v-for="row in detail.children" @click="detail=row"></i>',
    inlinePopupScript, 'items[0].name'],
  ['cycle in computed alternatives', viaComputed, chainedItems('this.active ? this.visible : this.items'), 'items[0].name'],
  ['nested selection', selectGroup + selectItem + changeSelection + groupView, groupData, groupName],
  ['nested selection in reverse order', groupView + changeSelection + selectItem + selectGroup, groupData, groupName],
  ['chained computed list', viaComputed, chainedItems('this.items'), 'items[0].name'],
  ['chained computed fallback', viaComputed, chainedItems('this.active ? [] : this.items'), 'items[0].name'],
  ['array join after push', lineView("detail.lines.join('')"), lineData("this.detail.lines.push('替换')"), "detail.lines.join('')"],
  ['array map after push', lineView("detail.lines.map(x=>x).join('')"), lineData("row.lines.push('替换')"), "detail.lines.map(x=>x).join('')"],
  ['known list index', indexedItems, indexedData, groupName],
  ['unknown list index', indexedItems, indexedData.replace('index:0', 'index:remote'), groupName],
  ['changed list index', indexedItems + '<button @click="index--"></button>', indexedData.replace('index:0', 'index:1'), groupName],
  ['shadowed template argument', templateCall.replace('open(selected)', 'const selected=remote; open(selected)'), templateData],
  ['shadowed script argument', popupTemplate, templateData.replace('methods:', 'mounted(){const selected=remote; this.open(selected)},methods:')],
  ['separate event', selectedList + changeSelection, inlinePopupScript, 'items[0].name'],
  ['separate event before selection', changeSelection + listOnly, popupScript(), 'items[0].name'],
  ['separate Vue method', listOnly + '<button @click="renameDetail()"></button>',
    popupScript().replace('methods:{', `methods:{renameDetail(){this.detail.name='替换'},`), 'items[0].name'],
  ['separate event via helper', selectedList + changeSelection.replace("detail.name='替换'", 'rename(detail)'), inlinePopupScript, 'items[0].name'],
  ['computed list', viaComputed, computedItems('this.items'), 'items[0].name'],
  ['computed bracket list', viaComputed, computedItems("this['items']"), 'items[0].name'],
  ['uncertain computed list', viaComputed, computedItems('this.active ? [] : this.items'), 'items[0].name'],
  ['unknown field edit', rowView(`item[key]='替换'`), inlinePopupScript, 'item.name'],
  ['unknown method variable argument', popupTemplate, popupHook('const fn=this.open; fn(remote)')],
  ['indirect method variable call', popupTemplate, popupHook(`const fn=this.open; fn.call(this, remote)`)],
  ['method variable returned', popupTemplate, popupHook('const fn=this.open; return fn')],
  ['array mutated before loop', rowView(`items.push({name:'替换'})`), inlinePopupScript, 'item in items'],
  ['row member update', rowView('item.name++'), inlinePopupScript, 'item.name'],
  ['escaped method variable', popupTemplate, popupHook('const fn=this.open; register(fn)')],
  ...['index++', '++index', 'index--', '--index', "this['index']++", '--this.index'].map(op =>
    [op, switchItem(op), indexData, 'items[index].name']),
  ['unknown destructured call', popupTemplate, popupHook('const {open}=this; open(remote)')],
  ['nested shared rows', childLists, childListScript],
  ['logical fallback', popupTemplate, popupScript(`const saved=row || {}; saved.name='替换'`)],
  ['nullish fallback', popupTemplate, popupScript(`const saved=row ?? {}; saved.name='替换'`)],
  ['conditional branch', popupTemplate, popupScript(`const saved=active ? {} : row; saved.name='替换'`)],
  ['logical assignment', popupTemplate + `<button @click="detail ||= {name:'替换'}"></button>`, popupScript()],
  ['text append', textUpdate, textData, 'label'],
  ['explicit instance append', textUpdate.replace('label +=', "this['label'] +="), textData, 'label'],
  ['original list', listOnly, popupScript(`row.name='替换'`), 'items[0].name'],
  ['original list via alias', listOnly, popupScript(`const saved=row ?? {}; saved.name='替换'`), 'items[0].name'],
  ['original list via inline edit', listOnly.replace('open(item)', `detail=item; detail.name='替换'`), inlinePopupScript, 'items[0].name'],
]) {
  test('Vue flow: strict mode rejects ' + label, t => {
    const r = scan(html, script);
    chars(r.B, '点击');
    const root = fixture(t, { 'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${script}</script>` });
    assert.throws(() => subset(root, { dynamicTextPolicy: 'error' }), /动态展示文字/);
    assert.equal(fs.readFileSync(path.join(root, 'dist/font/b.ttf'), 'utf8'), 'source-b');
    assert.equal(fs.existsSync(path.join(root, 'dist/font/txt/b.txt')), false);
    assert.ok(r.risks.some(message => message.includes(`表达式 ${expression} | 字体 B`)), JSON.stringify(r.risks));
  });
}

for (const [label, html, script] of [
  ['untracked method alongside inline assignment', indexedPopup.replace('open(items[index])', 'detail=items[index]'), indexedPopupData],
  ['handler local', indexedPopup.replace('open(items', 'const index=remote; open(items'), indexedPopupData],
  ['loop index', `<div v-for="index in [0]">${indexedPopup.replace(showDetail, '')}</div>${showDetail}`, indexedPopupData],
  ['script local', popupTemplate, indexedPopupData.replace('methods:', 'mounted(){const index=remote; this.open(this.items[index])},methods:')],
  ['mutable index', indexedPopup + '<button @click="index++"></button>', indexedPopupData],
]) {
  test('Vue bindings: indexed selection retains risk for ' + label, () => {
    const r = scan(html, script);
    assert.ok(r.risks.some(message => message.includes('表达式 detail.name')), JSON.stringify(r.risks));
  });
}

test('Vue flow: only the font reading the changed property needs a warning', () => {
  const html = rowView('item.active=!item.active').replace('{{item.name}}', '{{item.name}}<i class="a">{{item.active}}</i>');
  const r = scan(html, inlinePopupScript.replace("name:'点击'", "name:'点击',active:0"));
  chars(r.B, '点击');
  chars(r.A, '0');
  assert.equal(r.risks.length, 1);
  assert.match(r.risks[0], /表达式 item\.active \| 字体 A/);
});

for (const change of ["row.name='替换'", 'this.rename(row)']) {
  test('Vue flow: report each affected font once for ' + change, t => {
    const html = popupTemplate + '<i class="a">{{items[0].name}}</i>';
    const script = popupScript(change);
    const root = fixture(t, { 'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${script}</script>` });
    subset(root);
    chars(manifest(root, 'a'), '点击');
    chars(manifest(root, 'b'), '点击');
    const report = fs.readFileSync(path.join(root, 'dist', 'font', 'txt', 'font-report.md'), 'utf8');
    const rows = report.split('\n').filter(line => line.startsWith('| index.html |'));
    assert.equal(rows.filter(line => line.includes('| A | items&#91;0&#93;.name |')).length, 1, rows.join('\n'));
    assert.equal(rows.filter(line => line.includes('| B | detail.name |')).length, 1, rows.join('\n'));
  });
}

test('Vue dependency: independent loops and shadowed aliases stay isolated', () => {
  const html = popupTemplate + `<div v-for="item in others" @click="item.name='其他'"></div>`;
  const r = scan(html, popupScript(`const vm=this; log(vm.detail.name)`, `function unrelated(app){app.detail.name='其他'}
    function local(){const app={detail:{}}; app.detail.name='其他'}`).replace('active:false', 'active:false,others:[]'));
  chars(r.B, '点击');
  assert.deepEqual(r.risks, []);
});

for (const [label, handler, method, mounted] of [
  ['method alias', 'open(item)', `const nested=row.info; nested.name='替换'`],
  ['chained alias', 'open(item)', `const copy=row; let nested; nested=copy['info']; nested.name='替换'`],
  ['nested helper argument', 'open(item)', `this.rename(row.info)`],
  ['inline alias', `detail=item; const nested=detail.info; nested.name='替换'`],
  ['inline helper argument', `open(item); rename(item.info)`],
  ['lifecycle alias', 'open(item)', '', `const nested=this['detail'].info; nested.name='替换'`],
  ['lifecycle helper argument', 'open(item)', '', `rename(this.detail.info)`],
]) {
  test('Vue reference: strict mode catches ' + label, t => {
    const html = nestedPopup.replace('open(item)', handler);
    const script = nestedScript(method, mounted);
    const root = fixture(t, { 'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${script}</script>` });
    assert.throws(() => subset(root, { dynamicTextPolicy: 'error' }), /动态展示文字.*detail\.info\.name/);
    assert.equal(fs.readFileSync(path.join(root, 'dist/font/b.ttf'), 'utf8'), 'source-b');
    const r = scan(html, script);
    chars(r.B, '点击');
    assert.ok(r.risks.some(message => message.includes('detail.info.name') && message.includes('字体 B')));
  });
}

for (const [label, data, method, handler = ''] of [
  ['String conversion', `{label:'固定'}`, 'return String(this.label)'],
  ['primitive arguments', `{label:'固定',count:2,ready:true}`, 'log(this.label, this.count, this.ready)'],
  ['data factory alias', `function(){return {label:'固定'}}`, `const text=this['label']; log(text)`],
  ['inline argument', `{label:'固定'}`, '', 'log(label)'],
]) {
  test('Vue reference: strict mode allows ' + label, t => {
    const html = `<b class="b" @click="${handler}">{{label}}</b>`;
    const script = `new Vue({data:${data},methods:{show(){${method}}}});`;
    const root = fixture(t, { 'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${script}</script>` });
    subset(root, { dynamicTextPolicy: 'error' });
    chars(manifest(root, 'b'), '固定');
    assert.deepEqual(scan(html, script).risks, []);
  });
}

test('Vue reference: nested primitive arguments stay read-only across handlers', () => {
  const r = scan(nestedPopup.replace('open(item)', `open(item); log(item.info.name)`),
    nestedScript(`const nested=row.info; const text=nested.name; log(text)`, `log(this.detail.info.name)`));
  chars(r.B, '点击');
  assert.deepEqual(r.risks, []);
});

test('Vue reference: a primitive loop parameter passed to a helper stays read-only', () => {
  const r = scan(popupTemplate.replace('detail.name', 'detail'),
    `new Vue({data:{items:['甲','乙'],detail:''},methods:{open(row){this.detail=row; log(row)}}});`);
  chars(r.B, '甲乙');
  assert.deepEqual(r.risks, []);
});

test('Vue reference: a primitive candidate cannot hide another mutable argument', () => {
  const r = scan(nestedPopup, nestedScript('rename(row.info)').replace("[{info:", "[{info:'文字'},{info:"));
  chars(r.B, '点击');
  assert.ok(r.risks.some(message => message.includes('detail.info.name') && message.includes('字体 B')));
});

test('Vue reference: an unused object argument leaves visible primitives safe', () => {
  const r = scan('{{label}}', `new Vue({data:{label:'固定',hidden:{name:'隐藏'}},
    methods:{show(){log(this.hidden); return String(this.label)}}});`);
  chars(r.A, '固定');
  assert.deepEqual(r.risks, []);
});

test('Vue member: unrelated literal writes and dynamic reads leave the selection safe', () => {
  const html = popupTemplate.replace('open(item)', `detail=item; this['other'].name=remote; const chosen=this[key]; log(chosen.name)`);
  const r = scan(html, `new Vue({data:{items:[{name:'点击'}],detail:null,other:{}}});`);
  chars(r.B, '点击');
  assert.deepEqual(r.risks, []);
});

for (const [label, handler, external] of [
  ['template', `<a @click="this[key](remote)"></a>`, ''],
  ['external', '', 'app[key](remote);'],
]) {
  test('Vue member: unresolved ' + label + ' method retains known choices and warns', () => {
    const r = scan(popupTemplate + handler, popupScript('', external));
    chars(r.B, '点击');
    assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
  });
}

test('Vue event: inline mutation in another handler also affects the selection regardless of DOM order', () => {
  const r = scan(`<a @click="detail.name=remote"></a>` + popupTemplate.replace('open(item)', 'detail=item'), inlinePopupScript);
  chars(r.B, '点击');
  assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
});

test('Vue event: passing a loop index to a helper does not mutate the selected row', () => {
  const html = popupTemplate.replace('item in items', '(item, index) in items').replace('open(item)', 'detail=item; log(index)');
  const r = scan(html, inlinePopupScript);
  chars(r.B, '点击');
  assert.deepEqual(r.risks, []);
});

test('Vue event: inline reads, unrelated writes and shadowed names are safe', () => {
  const r = scan(popupTemplate.replace('open(item)',
    `detail=item; $event.target.title=detail.name; items.forEach(detail=>{detail.name=remote})`), inlinePopupScript);
  chars(r.B, '点击');
  assert.deepEqual(r.risks, []);
});

test('Vue event: collect literal options from a multi-statement handler', () => {
  const r = scan(popupTemplate + `<a @click="open({name:'特殊',id:'skip'}); active=true"></a>`, popupScript());
  chars(r.B, '点击特殊');
  assert.deepEqual(r.risks, []);
});

test('Vue event: only the Vue instance supplies external popup arguments', () => {
  const r = scan(popupTemplate, popupScript('', `app.open({name:'初始'}); other.open({name:'无关'});`));
  chars(r.B, '点击初始');
  assert.deepEqual(r.risks, []);
});

test('Vue event: inspect explicit this in templates and external calls inside initializers', () => {
  const r = scan(popupTemplate + `<a @click="this.open({name:'特殊'}); active=true"></a>`,
    popupScript('', `const result=app.open({name:'初始'}); function unrelated(app){app.open({name:'无关'});}`));
  chars(r.B, '点击初始特殊');
  assert.deepEqual(r.risks, []);
});

for (const [label, handler, after, external] of [
  ['multi-statement handler', 'active=true; open(remote)'],
  ['conditional handler', 'if (active) open(remote)'],
  ['external call', '', '', 'app.open(remote);'],
  ['alias mutation', '', `const chosen=row; chosen.name='替换';`],
  ['helper method', '', 'this.rename(row);'],
  ['alias passed to helper', '', 'let chosen; chosen=row; this.rename(chosen);'],
]) {
  test('Vue event: strict mode rejects an uncertain ' + label, t => {
    const html = popupTemplate + (handler ? `<a @click="${handler}"></a>` : '');
    const script = popupScript(after, external);
    const r = scan(html, script);
    chars(r.B, '点击');
    assert.ok(r.risks.some(message => message.includes('detail.name') && message.includes('字体 B')));
    const root = fixture(t, { 'dist/index.html': `<link rel="stylesheet" href="base.css">${html}<script>${script}</script>` });
    assert.throws(() => subset(root, { dynamicTextPolicy: 'error' }), /动态展示文字.*detail\.name/);
    assert.equal(fs.readFileSync(path.join(root, 'dist/font/b.ttf'), 'utf8'), 'source-b');
  });
}

test('Vue event: reading an alias and modifying a shadowed parameter do not invalidate the selection', () => {
  const r = scan(popupTemplate, popupScript(`const chosen=row; this.title=chosen.name;
    items.forEach(chosen=>{chosen.name='其他';});`));
  chars(r.B, '点击');
  assert.deepEqual(r.risks, []);
});

test('Vue event: no pages required for a local mixin list and a popup with a separate font', t => {
  const root = fixture(t, {
    'dist/index.html': `<link rel="stylesheet" href="base.css"><script type="module" src="main.js"></script>
      <a class="a" v-for="item in cards" @click.prevent="show(item, $event.currentTarget)">{{item.title}}</a>
      <ul class="b" v-if="selected"><li v-for="line in selected.lines">-{{line}}</li></ul>`,
    'dist/data.js': `export default {data(){return {cards:[{title:'玩法',lines:['天命之谷'],id:'skip'},{title:'风暴',lines:['战境']} ]};}};`,
    'dist/main.js': `import source from './data.js'; const app=new Vue({mixins:[source],data:{selected:null},
      methods:{show(row,target){this.visible=true;this.trigger=target;this.selected=row;this.open();}}});`,
  });
  subset(root, { pages: [], dynamicTextPolicy: 'error' });
  chars(manifest(root, 'a'), '玩法风暴');
  chars(manifest(root, 'b'), '-天命之谷战境');
});
