'use strict';

// CSS strings are not JavaScript strings: hex escapes consume up to six digits
// and one optional whitespace character. Keep this decoder shared by both paths.
function parseGeneratedContent(value, attribute = () => undefined) {
  let texts = [''];
  let unresolved = false;
  let index = 0;
  const append = (values) => {
    if (values === null) { unresolved = true; return; }
    if (texts.length * values.length > 100) unresolved = true;
    texts = [...new Set(texts.flatMap((text) => values.map((item) => text + item)))].slice(0, 100);
  };
  const string = () => {
    const quote = value[index++];
    let text = '';
    while (index < value.length) {
      let character = value[index++];
      if (character === quote) return text;
      if (character !== '\\') { text += character; continue; }
      if (index >= value.length) break;
      const hex = value.slice(index).match(/^[0-9a-f]{1,6}/i);
      if (hex) {
        const point = parseInt(hex[0], 16);
        text += String.fromCodePoint(!point || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? 0xfffd : point);
        index += hex[0].length;
        if (value[index] === '\r' && value[index + 1] === '\n') index += 2;
        else if (/[\t\n\f\r ]/.test(value[index] || '')) index++;
      } else {
        character = value[index++];
        if (character === '\r' && value[index] === '\n') index++;
        else if (!/[\n\r\f]/.test(character)) text += character;
      }
    }
    unresolved = true;
    return text;
  };
  if (typeof value !== 'string') return { texts: [], unresolved: true };
  if (/^(?:none|normal|initial|unset)$/i.test(value.trim())) return { texts: [], unresolved: false };
  while (index < value.length) {
    if (/\s/.test(value[index])) { index++; continue; }
    if (value.slice(index, index + 2) === '/*') {
      const end = value.indexOf('*/', index + 2);
      if (end < 0) { unresolved = true; break; }
      index = end + 2;
      continue;
    }
    // The slash introduces accessibility alternative text, not rendered glyphs.
    if (value[index] === '/') break;
    if (value[index] === '"' || value[index] === "'") { append([string()]); continue; }
    const name = value.slice(index).match(/^([\w-]+)\(/);
    if (!name) { unresolved = true; index++; continue; }
    index += name[0].length;
    const start = index;
    let depth = 1;
    let comma = -1;
    while (index < value.length && depth) {
      if (value[index] === '"' || value[index] === "'") { string(); continue; }
      if (value[index] === '\\') { index += 2; continue; }
      if (value[index] === '(') depth++;
      if (value[index] === ')') depth--;
      if (value[index] === ',' && depth === 1 && comma < 0) comma = index;
      if (depth) index++;
    }
    const end = index++;
    if (depth) { unresolved = true; break; }
    if (name[1].toLowerCase() === 'url') continue;
    if (name[1].toLowerCase() !== 'attr') { unresolved = true; continue; }
    const argument = value.slice(start, comma < 0 ? end : comma).trim();
    const match = argument.match(/^([\w-]+)(?:\s+(?:string|raw-string))?$/i);
    if (!match) { unresolved = true; continue; }
    let values = attribute(match[1].toLowerCase());
    // undefined represents a missing attribute, including one branch of a
    // dynamic binding. An existing empty string must not use the fallback.
    if (values === undefined) values = [undefined];
    if (Array.isArray(values) && values.includes(undefined)) {
      const fallback = comma < 0 ? { texts: [''], unresolved: false }
        : parseGeneratedContent(value.slice(comma + 1, end), attribute);
      values = [...values.filter(item => item !== undefined), ...fallback.texts];
      unresolved ||= fallback.unresolved;
    }
    if (Array.isArray(values) && values.includes(null)) {
      unresolved = true;
      values = values.map(item => item === null ? '' : item);
    }
    append(values);
  }
  return { texts, unresolved };
}

// Custom properties compute attr() on the element that defines them, before
// inheritance. Preserve other CSS tokens so the result also works in var().
function resolveGeneratedAttributes(value, attribute) {
  if (value === null) return [null];
  let values = [''];
  let start = 0;
  let quote = '';
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (character === '\\') { index++; continue; }
    if (quote) { if (character === quote) quote = ''; continue; }
    if (character === '"' || character === "'") { quote = character; continue; }
    if (value.slice(index, index + 2) === '/*') {
      const end = value.indexOf('*/', index + 2);
      if (end < 0) break;
      index = end + 1;
      continue;
    }
    if (!/^attr\(/i.test(value.slice(index, index + 5)) || /[\w-]/.test(value[index - 1] || '')) continue;
    let end = index + 5;
    let depth = 1;
    let innerQuote = '';
    for (; end < value.length && depth; end++) {
      const current = value[end];
      if (current === '\\') { end++; continue; }
      if (innerQuote) { if (current === innerQuote) innerQuote = ''; continue; }
      if (current === '"' || current === "'") { innerQuote = current; continue; }
      if (current === '(') depth++;
      if (current === ')') depth--;
    }
    const parsed = parseGeneratedContent(value.slice(index, end), attribute);
    const replacements = parsed.texts.map(text => '"' + text.replace(/["\\\x00-\x1f\x7f]/g,
      char => '\\' + char.codePointAt(0).toString(16) + ' ') + '"' +
      (parsed.unresolved ? ' mikit-unresolved-attr()' : ''));
    const prefix = value.slice(start, index);
    values = [...new Set(values.flatMap(text => replacements.map(item => text + prefix + item)))].slice(0, 100);
    start = end;
    index = end - 1;
  }
  return values.map(text => text + value.slice(start));
}

module.exports = { parseGeneratedContent, resolveGeneratedAttributes };
