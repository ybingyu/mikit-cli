'use strict';

const acorn = require('acorn');
const { candidates, parseExpression, evaluate, evaluateText, limit, checkContainerEdits } = require('./font-static-text');
const { DYNAMIC_THIS, MAX_REFERENCE_PATHS, referenceNode, referenceBranches, patternNames, blockNames, recordEffects, mutationTarget, isThisMember, staticMemberKey, modifiedReferences } = require('./font-vue-references');

function parseLoop(loop, risks) {
  const match = loop.match(/^\s*(?:\(([^)]+)\)|([\w$]+))\s+(?:in|of)\s+([\s\S]+)$/);
  if (!match) { risks.add('无法解析 v-for'); return null; }
  const names = (match[1] || match[2]).split(',').map(name => name.trim());
  if (names.length > 3 || names.some(name => !/^[a-zA-Z_$][\w$]*$/.test(name))) {
    risks.add('暂不支持此 v-for 解构或别名'); return null;
  }
  return { names, expression: match[3] };
}

function loopRows(iterable, risks) {
  checkContainerEdits(iterable, risks);
  if (Array.isArray(iterable) || typeof iterable === 'string') return Array.from(iterable, (item, index) => [item, index]);
  if (typeof iterable === 'number' && Number.isSafeInteger(iterable) && iterable >= 0) {
    if (iterable > 100) risks.add('v-for 数值范围超过上限 100，已截断');
    return Array.from({ length: Math.min(iterable, 100) }, (_, index) => [index + 1, index]);
  }
  if (iterable && typeof iterable === 'object') return Object.entries(iterable).map(([key, value], index) => [value, key, index]);
  if (iterable == null) return [];
  risks.add('v-for 不是可确定的数组、对象、字符串或数值范围');
  return null;
}

// Only follow a parameter into a top-level this.field = parameter.
// Never evaluate the handler, DOM event arguments, callbacks or other calls.
function methodWrites(fn) {
  const writes = [];
  const node = fn.node;
  if (node.async || node.generator || node.type === 'ArrowFunctionExpression') return writes;
  const params = new Map();
  node.params.forEach((param, index) => {
    if (param.type === 'Identifier') params.set(param.name, index);
  });
  for (const statement of node.body.body) {
    if (statement.type !== 'ExpressionStatement') break;
    const expr = statement.expression;
    if (expr.type !== 'AssignmentExpression') break;
    const { left, right } = expr;
    const target = staticMemberKey(left);
    if (!isThisMember(left) || target === undefined) break;
    if (right.type === 'Literal') continue;
    if (right.type !== 'Identifier') break;
    if (expr.operator === '=' && params.has(right.name)) {
      writes.push({ target, index: params.get(right.name), write: expr });
    }
  }
  if (writes.length) {
    const { modified, effects } = modifiedReferences(node.body, new Map([...params.keys()].map(name => [name, name])), {
      argumentNames: node.params.map(param => param.type === 'Identifier' ? param.name : undefined),
    });
    for (const assignment of writes) {
      const param = assignment.write.right.name;
      assignment.modified = modified.has(DYNAMIC_THIS) || modified.has(param);
      assignment.effects = effects.get(param) || [];
    }
  }
  return writes;
}

function collectEventSelections(root, data, fields, decode) {
  const loopBindings = new Map();
  const selections = new Map();
  const methods = new Map();
  const safeArguments = new Set();
  const eventMutations = new Set();
  const rowEffects = new Map();
  const sharedRows = new Map();
  const rowSources = new Map();
  const bindings = new Map();
  for (const key of fields.keys()) {
    bindings.set(key, key);
    bindings.set(`this.${key}`, key);
  }
  const methodNames = new Map();
  for (const [key, value] of data) {
    if (!value?.vueCalls) continue;
    methodNames.set(value, key);
    bindings.set(key, value);
  }

  // Loops and method arguments must point back to the same list member.
  function memberPathKey(node, shadowed) {
    const key = staticMemberKey(node);
    if (key !== undefined) return String(key);
    const property = node.property;
    const index = isThisMember(property) ? staticMemberKey(property) :
      property.type === 'Identifier' && shadowed && !shadowed.has(property.name) ? property.name : undefined;
    return fields.has(index) ? { index } : null;
  }

  // A bare name is a Vue binding only in an unshadowed template scope.
  function argumentSource(argument, shadowed) {
    const path = [];
    let base = referenceNode(argument);
    while (base?.type === 'MemberExpression' && !isThisMember(base)) {
      path.unshift(memberPathKey(base, shadowed));
      base = referenceNode(base.object);
    }
    const field = isThisMember(base) ? staticMemberKey(base) :
      shadowed && base?.type === 'Identifier' ? base.name : undefined;
    return fields.has(field) ? { field, path } : {};
  }

  function resolveArgument(entry, { argument, field, shadowed, message }, depth) {
    const issues = new Set();
    let values = [];
    // Caller locals must not resolve to unrelated template bindings.
    if (argument) {
      const scope = new Map([['$this', data]]);
      if (shadowed && field !== undefined) {
        for (const name of fields.keys()) if (!shadowed.has(name)) scope.set(name, data.get(name));
      }
      try { values = evaluate(argument, scope, issues, depth); }
      catch { issues.add('无法静态求值'); }
    }
    if (!values.length || issues.size) entry.issues.add(message);
    for (const value of values) entry.values.add(value);
  }

  function argumentAt(call, index) {
    if (!call || call.arguments.slice(0, index + 1).some(arg => arg.type === 'SpreadElement')) return;
    return call.arguments[index];
  }

  function selectionFor(target) {
    if (!selections.has(target)) selections.set(target, { values: new Set(), writes: new Set(), issues: new Set(), loops: new Map(), args: [] });
    return selections.get(target);
  }

  function record(target, source, write, loop, sources, locals) {
    if (!fields.has(target)) return;
    let origin;
    for (let current = loop; current; current = current.parent) {
      if (!origin && source?.type === 'Identifier' && current.names.includes(source.name)) origin = current;
    }
    const entry = selectionFor(target);
    if (write) entry.writes.add(write);
    if (!origin) {
      const shadowed = new Set(locals);
      for (const name of loop?.bindings.keys() || []) shadowed.add(name);
      const ref = argumentSource(source, shadowed);
      if (ref.field !== undefined) sources.add(source);
      entry.args.push({ argument: source, shadowed, ...ref, message: `无法确定事件赋给 ${target} 的值` });
      return ref;
    }
    sources.add(source);
    const alias = origin.bindings.get(source.name);
    entry.loops.set(alias, { origin, name: source.name });
    return alias;
  }

  // Install all selections before following dependencies, regardless of template order.
  function resolveSelection(entry, target, depth) {
    if (!entry.loops.size && !entry.args.length) return entry.values;
    if (entry.resolving) {
      entry.issues.add(`事件绑定 ${target} 存在循环依赖`);
      return entry.values;
    }
    entry.resolving = true;
    try {
      for (const { origin, name } of entry.loops.values()) {
        const { aliases, issues } = resolveLoop(origin, depth);
        for (const issue of issues) entry.issues.add(issue);
        for (const value of aliases.get(name).values) {
          if (typeof value === 'symbol') entry.issues.add(`事件绑定 ${target} 包含无法确定的循环项`);
          else entry.values.add(value);
        }
      }
      for (const arg of entry.args) resolveArgument(entry, arg, depth);
      entry.args.length = 0;
      entry.loops.clear();
      return entry.values;
    } finally {
      entry.resolving = false;
    }
  }

  // A matched template call accounts for one source, not every call to this method.
  function includeScriptCalls(key, assignments) {
    for (const { target, index, modified, effects } of assignments) {
      const entry = selections.get(target);
      if (!entry) continue;
      const calls = data.get(key).vueCalls;
      if (calls.size) fields.get(target).push(...effects);
      if (modified) entry.mutation = `方法 ${key} 赋值后可能修改 ${target} 引用的对象`;
      for (const call of calls) {
        const argument = argumentAt(call, index);
        const ref = argumentSource(argument);
        entry.args.push({ argument, ...ref, message: `无法确定方法 ${key} 的其他调用赋给 ${target} 的值` });
        // Only exempt this exact read-only call site. Other helpers can still mutate the field.
        if (ref.field !== undefined && !modified && !effects.length && data.get(key).values.length === 1) safeArguments.add(argument);
      }
    }
  }

  // Resolve only loops that supply a selection. Reuse their candidates across triggers.
  function resolveLoop(loop, depth) {
    if (loop.resolved) return loop.resolved;
    const parent = loop.parent && resolveLoop(loop.parent, depth);
    const issues = new Set(parent?.issues);
    const aliases = new Map(parent?.aliases);
    const iterables = evaluateText(decode(loop.expression), new Map([...data, ...aliases]), issues, depth);
    const rows = limit(iterables.flatMap(value => limit(loopRows(value, issues) || [], issues)), issues);
    loop.names.forEach((name, index) => aliases.set(name, candidates(rows.map(row => row[index]))));
    loop.resolved = { aliases, issues };
    return loop.resolved;
  }

  function recordCall(key, call, loop, sources, locals) {
    if (!methods.has(key)) {
      const method = data.get(key);
      const functions = method?.type === 'StaticCandidates' ? method.values : [];
      methods.set(key, functions.filter(fn => fn?.type === 'StaticFunction' && fn.thisScope === data).flatMap(methodWrites));
    }
    for (const { target, index, write, effects } of methods.get(key)) {
      const alias = record(target, handlerSource(argumentAt(call, index), locals, loop), write, loop, sources, locals);
      if (typeof alias === 'symbol') addRowEffects(alias, effects);
      else if (alias?.field !== undefined) {
        for (const edit of effects) fields.get(alias.field).push({ ...edit, path: [...alias.path, ...edit.path] });
      } else fields.get(target)?.push(...effects);
    }
  }

  // A local value cannot be inferred from an identically named v-for row.
  function handlerSource(node, locals, loop) {
    node = referenceNode(node);
    let base = node;
    while (base?.type === 'MemberExpression') base = referenceNode(base.object);
    return base?.type === 'Identifier' && (locals.has(base.name) || (base !== node && loop?.bindings.has(base.name))) ? undefined : node;
  }

  function addRowEffects(alias, effects) {
    if (!effects.length) return;
    if (!rowEffects.has(alias)) rowEffects.set(alias, new Set());
    for (const effect of effects) rowEffects.get(alias).add(effect);
  }

  // A model is a write. Only a single-select with explicit literal options
  // has a closed set of values. Inputs and dynamic options stay uncertain.
  function modelValue(element, directive) {
    const unknown = { type: 'StaticUnknown', reason: '无法确定 v-model 的输入值' };
    if (element.tagName !== 'select' || directive !== 'v-model' ||
        Object.keys(element.attributes).some(key => /^(?:(?::|v-bind:)?multiple|v-bind|v-html)$/.test(key))) return unknown;
    const values = [];
    for (const child of element.children) {
      if (child.type !== 'element') continue;
      const attrs = child.attributes;
      if (child.tagName !== 'option' || Object.hasOwn(attrs, 'v-bind')) return unknown;
      const bound = attrs[':value'] ?? attrs['v-bind:value'];
      if (bound === undefined && attrs.value === undefined) return unknown;
      const value = bound === undefined ? decode(attrs.value) : parseExpression(decode(bound))?.value;
      if (!['string', 'number', 'boolean'].includes(typeof value)) return unknown;
      values.push(value);
    }
    return values.length ? candidates(values) : unknown;
  }

  let opaqueListeners = false;
  function visitHandler(handler, loop, directive, element) {
    const sources = new Set();
    let program;
    if (/^v-model(?:[.:]|$)/.test(directive)) {
      const left = referenceNode(parseExpression(handler));
      if (!left) return;
      program = { type: 'AssignmentExpression', operator: '=', left, right: modelValue(element, directive) };
    } else if (directive === 'v-on') {
      program = referenceNode(parseExpression(handler));
      // An opaque listener map can also invoke methods seen on other buttons.
      if (program?.type !== 'ObjectExpression' || program.properties.some(p => p.type === 'SpreadElement')) {
        opaqueListeners = true;
      }
    } else {
      try { program = acorn.parse(handler, { ecmaVersion: 'latest', allowReturnOutsideFunction: true }); }
      catch {
        // A malformed handler must not silently clear a known method's uncertainty.
        for (const key of handler.match(/[a-zA-Z_$][\w$]*/g) || []) {
          if (data.get(key)?.vueCalls) recordCall(key, null, loop, sources);
        }
        return;
      }
    }
    if (!program) return;
    const callLocals = new WeakMap();
    function walk(expr, locals = new Set()) {
      if (!expr?.type) return;
      if (expr.params) locals = new Set([...locals, ...expr.params.flatMap(patternNames)]);
      if (expr.type === 'BlockStatement' || expr.type === 'Program') {
        locals = new Set([...locals, ...blockNames(expr)]);
      }
      if (expr.type === 'AssignmentExpression' || expr.type === 'UpdateExpression') {
        const left = mutationTarget(expr);
        const bare = left.type === 'Identifier' && !locals.has(left.name) && !loop?.bindings.has(left.name);
        const target = bare ? left.name : isThisMember(left) ? staticMemberKey(left) : undefined;
        if (fields.has(target)) {
          if (expr.operator === '=') record(target, handlerSource(expr.right, locals, loop), null, loop, sources, locals);
          else selectionFor(target).issues.add(`无法确定内联事件中 ${target} ${expr.operator} 的结果`);
        }
      } else if (expr.type === 'CallExpression') {
        callLocals.set(expr, locals);
      }
      for (const child of Object.values(expr)) {
        if (Array.isArray(child)) child.forEach(item => walk(item, locals));
        else if (child?.type) walk(child, locals);
      }
    }
    walk(program);

    // Use the enclosing loop identities, keeping handler-local declarations isolated.
    const locals = new Map(bindings);
    for (const [name, alias] of loop?.bindings || []) locals.set(name, alias);
    const { modified, effects } = modifiedReferences(program, locals, {
      selectedArguments: sources, vueScope: data,
      onMethodCall(method, call) {
        recordCall(methodNames.get(method), call, loop, sources, callLocals.get(call));
      },
    });
    recordEffects(fields, effects);
    for (const key of modified) eventMutations.add(key);
    for (const [key, paths] of effects) {
      if (typeof key !== 'symbol' || key === DYNAMIC_THIS) continue;
      addRowEffects(key, paths);
    }
  }

  // Direct getters preserve identity. For branching getters and projections,
  // keep all possible origins, including Vue fields captured by the callback.
  function listSource(name, projections, bindings) {
    const pending = new Set([name]);
    const dependencies = new Set();
    let direct = !projections.length;
    function visit(node, locals) {
      if (!node?.type) return;
      if (isThisMember(node)) pending.add(staticMemberKey(node));
      if (locals) {
        if (node.params) locals = new Set([...locals, ...node.params.flatMap(patternNames)]);
        if (node.type === 'BlockStatement') locals = new Set([...locals, ...blockNames(node)]);
        if (node.type === 'Identifier' && !locals.has(node.name)) pending.add(bindings?.get(node.name) ?? node.name);
      }
      for (const [key, child] of Object.entries(node)) {
        if (!node.computed && (key === 'property' || key === 'key')) continue;
        if (Array.isArray(child)) child.forEach(item => visit(item, locals));
        else if (child?.type) visit(child, locals);
      }
    }
    for (const callback of projections) visit(callback, new Set());
    for (const key of pending) {
      if (fields.has(key) || typeof key === 'symbol') {
        if (direct) return { field: key };
        dependencies.add(key);
        continue;
      }
      const getter = data.get(key);
      if (getter?.type !== 'CallExpression' || getter.callee?.type !== 'StaticCandidates') continue;
      const functions = getter.callee.values;
      const body = functions[0]?.node?.body?.body;
      const result = body?.length === 1 && body[0].type === 'ReturnStatement' && body[0].argument;
      if (functions.length === 1 && isThisMember(result) && staticMemberKey(result) !== undefined) {
        pending.add(staticMemberKey(result));
      } else {
        direct = false;
        for (const fn of functions) visit(fn.node);
      }
    }
    if (dependencies.size) return { dependencies };
  }

  // Defer index resolution until all handlers have been visited. A mutable,
  // shadowed or unknown index can point to any entry, represented by null.
  function resolveIndex(key) {
    if (!key || typeof key !== 'object') return key;
    const { index } = key;
    if (selections.has(index) || eventMutations.has(index) || eventMutations.has(DYNAMIC_THIS)) return null;
    const issues = new Set();
    let values;
    try { values = evaluate(data.get(index), data, issues); }
    catch { return null; }
    if (issues.size || values.length !== 1 || !['string', 'number'].includes(typeof values[0])) return null;
    return String(values[0]);
  }

  // map(x => x.details) produces a new array, but its elements still point
  // at the original rows. Accept only a direct return rooted in the first parameter.
  function projectionPath(callback) {
    callback = referenceNode(callback);
    const param = callback?.params?.[0];
    if (param?.type !== 'Identifier') return;
    let result = callback.body;
    if (result.type === 'BlockStatement') {
      if (result.body.length !== 1 || result.body[0].type !== 'ReturnStatement') return;
      result = result.body[0].argument;
    }
    result = referenceNode(result);
    const path = [];
    while (result?.type === 'MemberExpression') {
      const key = staticMemberKey(result);
      if (key === undefined) return;
      path.unshift(String(key));
      result = referenceNode(result.object);
    }
    if (result?.type === 'Identifier' && result.name === param.name) return path;
  }

  // A child list is identified by the enclosing row and the static member path.
  // Keep the path back to data so an edit is also visible to readers of the list.
  function rowIdentity(expression, parent) {
    const shadowed = parent?.bindings || new Set();
    const origins = new Set();
    // Trace each possible result, never the condition itself. Empty fallbacks
    // contribute no rows. Keep the member path intact through nested branches.
    function trace(node, path, projections) {
      node = referenceNode(node);
      const branches = referenceBranches(node);
      if (branches) {
        for (const branch of branches) trace(branch, path, projections);
        return;
      }
      if (node?.type === 'CallExpression' && staticMemberKey(node.callee) === 'map') {
        const projection = projectionPath(node.arguments[0]);
        if (projection) trace(node.callee.object, [null, ...projection, ...path.slice(1)], projections);
        else trace(node.callee.object, path, [...projections, node.arguments[0]]);
        return;
      }
      if (node?.type === 'MemberExpression') {
        trace(node.object, [memberPathKey(node, shadowed), ...path], projections);
        return;
      }
      let base;
      if (node?.type === 'Identifier') base = parent?.bindings.get(node.name) || node.name;
      else if (node?.type === 'ThisExpression') [base, ...path] = path;
      else if (node) projections = [...projections, node];
      const origin = listSource(base, projections, parent?.bindings);
      if (origin) origins.add(rowSource(origin, path));
    }
    trace(parseExpression(decode(expression)), [null], []);
    if (origins.size === 1) return origins.values().next().value;
    const alias = Symbol('list alternatives');
    if (origins.size) rowSources.set(alias, { branches: origins });
    return alias;
  }

  function rowSource(origin, path) {
    if (origin.dependencies) {
      const alias = Symbol('uncertain list source');
      rowSources.set(alias, origin);
      return alias;
    }
    const base = origin.field;
    if (!sharedRows.has(base)) sharedRows.set(base, new Map());
    const rows = sharedRows.get(base);
    const key = JSON.stringify(path);
    if (!rows.has(key)) {
      const alias = Symbol(key);
      rows.set(key, alias);
      rowSources.set(alias, { field: base, path });
    }
    return rows.get(key);
  }

  function visit(element, loop) {
    const attrs = element.attributes;
    if (Object.hasOwn(attrs, 'v-pre')) return;
    if (attrs['v-for']) {
      const parsed = parseLoop(attrs['v-for'], new Set());
      if (!parsed) return;
      const bindings = new Map(loop?.bindings);
      const [row, ...indices] = parsed.names;
      const alias = rowIdentity(parsed.expression, loop);
      bindings.set(row, alias);
      loopBindings.set(element, { alias, target: row });
      for (const name of indices) bindings.set(name, Symbol(name));
      loop = { ...parsed, parent: loop, bindings };
    }
    for (const [name, handler] of Object.entries(attrs)) {
      if (!/^(?:@|v-on(?::|$)|v-model(?:[.:]|$))/.test(name)) continue;
      visitHandler(decode(handler), loop, name, element);
    }
    if (attrs['v-html'] || attrs['v-text']) return;
    for (const child of element.children) if (child.type === 'element') visit(child, loop);
  }
  visit(root, null);
  if (opaqueListeners) {
    for (const key of methodNames.values()) recordCall(key, null, null, new Set());
  }
  for (const [key, assignments] of methods) includeScriptCalls(key, assignments);
  // Walk edits back through selections and their source paths. A rebind is
  // not an object edit. Do not send a row's edit into unrelated alternatives
  // just because both rows can be selected into the same field.
  const pending = [];
  const propagated = new Map();
  function enqueue(key, edit, parent) {
    if (safeArguments.has(edit.argument)) return;
    if (!propagated.has(key)) propagated.set(key, new Map());
    const paths = propagated.get(key);
    // null enumerates a list, undefined marks an unknown write at this level.
    const id = JSON.stringify([!!edit.write, ...edit.path], (_, value) => value === undefined ? {} : value);
    if (paths.has(id) || paths.has('*')) return;
    // A cycle can keep extending a member path indefinitely. Propagate a
    // single unknown edit to all its remaining sources, also on path overflow.
    let ancestor = parent;
    while (ancestor && ancestor.key !== key) ancestor = ancestor.parent;
    if (ancestor || paths.size >= MAX_REFERENCE_PATHS) {
      edit = { write: true, path: [undefined] };
      paths.set('*', edit);
    } else paths.set(id, edit);
    pending.push({ key, edit, parent });
  }
  for (const [field, edits] of fields) {
    for (const edit of edits) enqueue(field, { ...edit, path: edit.path.map(resolveIndex) });
  }
  for (const entry of selections.values()) {
    for (const arg of entry.args) if (arg.path) arg.path = arg.path.map(resolveIndex);
  }
  for (const [alias, edits] of rowEffects) for (const edit of edits) enqueue(alias, edit);
  for (const source of rowSources.values()) {
    if (source.path) source.path = source.path.map(resolveIndex);
  }
  for (const current of pending) {
    const { key, edit } = current;
    if (fields.has(key)) {
      const entry = selections.get(key);
      if (!entry) continue;
      for (const alias of entry.loops.keys()) enqueue(alias, edit, current);
      for (const { field, path } of entry.args) {
        if (field !== undefined) enqueue(field, { ...edit, path: [...path, ...edit.path] }, current);
      }
      continue;
    }
    const source = rowSources.get(key);
    if (!source) continue;
    if (source.branches) {
      for (const alias of source.branches) enqueue(alias, edit, current);
    } else if (source.dependencies) {
      for (const field of source.dependencies) {
        if (fields.has(field)) selectionFor(field).issues.add(`无法确定列表项修改是否影响 ${field}`);
        enqueue(field, { write: true, path: [undefined] }, current);
      }
    } else {
      enqueue(source.field, { ...edit, path: [...source.path, ...edit.path] }, current);
    }
  }
  // A mutation can be the only event affecting a field with a known initial value.
  const affected = eventMutations.has(DYNAMIC_THIS) ? fields.keys() : eventMutations;
  for (const target of affected) {
    if (fields.has(target)) selectionFor(target).mutation ??= `事件可能修改 ${target} 引用的对象`;
  }
  for (const target of fields.keys()) {
    if (!propagated.has(target) && !selections.has(target)) continue;
    const entry = selectionFor(target);
    // Share row edits with readers only after tracing them back to their origins.
    const changes = new Map(propagated.get(target));
    for (const alias of entry.loops.keys()) {
      for (const [id, edit] of propagated.get(alias) || []) changes.set(id, edit);
    }
    const effects = [...changes.values()];
    let initial = data.get(target);
    // Resetting a popup can reveal fallback text even when it starts open.
    if (initial?.type === 'StaticUncertain') {
      let unknown = false;
      for (const write of initial.writes) {
        if (entry.writes.has(write)) continue;
        if (write.operator === '=' && isThisMember(write.left) && staticMemberKey(write.left) === target &&
            write.right.type === 'Literal' && write.right.value === null) entry.values.add(null);
        else unknown = true;
      }
      if (!unknown) initial = initial.expression;
    }
    if (!effects.length && !entry.mutation && !entry.loops.size && !entry.args.length && !entry.values.size && !entry.issues.size) continue;
    data.set(target, { type: 'StaticEvent', target, effects, initial, issues: entry.issues, mutation: entry.mutation,
      resolve: depth => resolveSelection(entry, target, depth) });
  }
  // Some rows are created by the expression itself, e.g. items || [{...}].
  // Attach their edits at the actual v-for as well as to any known data source.
  const loopEdits = new WeakMap();
  for (const [element, { alias, target }] of loopBindings) {
    const edits = propagated.get(alias);
    if (edits?.size) loopEdits.set(element, { target, effects: [...edits.values()] });
  }
  return loopEdits;
}

module.exports = { collectEventSelections, parseLoop, loopRows };
