'use strict';

const DYNAMIC_THIS = Symbol('unresolved Vue field');
const MAX_REFERENCE_PATHS = 100;

function patternNames(pattern) {
  if (!pattern) return [];
  if (pattern.type === 'Identifier') return [pattern.name];
  if (pattern.type === 'ObjectPattern') return pattern.properties.flatMap((item) => patternNames(item.type === 'RestElement' ? item.argument : item.value));
  if (pattern.type === 'ArrayPattern') return pattern.elements.flatMap(patternNames);
  if (pattern.type === 'AssignmentPattern') return patternNames(pattern.left);
  if (pattern.type === 'RestElement') return patternNames(pattern.argument);
  return [];
}

function blockNames(block) {
  return block.body.filter(statement => statement.type === 'VariableDeclaration')
    .flatMap(statement => statement.declarations.flatMap(decl => patternNames(decl.id)));
}

// Only for identity tracking. Value evaluation still needs optional-chain boundaries.
function referenceNode(node) {
  while (node?.type === 'ParenthesizedExpression' || node?.type === 'ChainExpression') node = node.expression;
  return node;
}

function referenceBranches(node) {
  if (node?.type === 'LogicalExpression') return [node.left, node.right];
  if (node?.type === 'ConditionalExpression') return [node.consequent, node.alternate];
}

function isThisMember(expr) {
  return expr?.type === 'MemberExpression' && referenceNode(expr.object).type === 'ThisExpression';
}

// obj.name and obj['name'] have the same key. Never treat obj[key] as obj.key.
function staticMemberKey(member) {
  if (member?.type !== 'MemberExpression') return;
  if (!member.computed) return member.property.name;
  if (member.property.type === 'Literal' && ['string', 'number'].includes(typeof member.property.value)) {
    return member.property.value;
  }
}

function isObjectAssign(callee) {
  return staticMemberKey(callee) === 'assign' && callee.object.type === 'Identifier' && callee.object.name === 'Object';
}

function mutationTarget(node) {
  if (node.type === 'AssignmentExpression') return node.left;
  if (node.type === 'UpdateExpression' || (node.type === 'UnaryExpression' && node.operator === 'delete')) return node.argument;
  if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return;
  const method = staticMemberKey(node.callee);
  if (method === 'assign') return node.arguments[0];
  if (['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin'].includes(method)) return node.callee.object;
}

// Lifecycle hooks, Vue methods and inline handlers can mutate a selection through a shared reference.
function modifiedReferences(body, bindings, { selectedArguments, instances, vueScope, onMethodCall, argumentNames } = {}) {
  function reportCall(method, call) {
    if (onMethodCall) onMethodCall(method, call);
    else method.vueCalls.add(call);
  }
  const modified = new Set();
  // Keep a write to a member distinct from replacing the binding itself.
  const effects = new Map();
  function addEffect(root, effect) {
    if (!effects.has(root)) effects.set(root, []);
    effects.get(root).push(effect);
  }
  const localReplacements = new WeakSet();
  const declarations = new WeakSet();
  // Instance aliases and `this` share the same field map. External scripts have no Vue `this`.
  const instance = { root: Symbol('Vue instance'), path: [] };
  const args = { root: Symbol('method arguments'), path: [] };
  function visit(node, aliases, parent) {
    node = referenceNode(node);
    if (!node?.type) return;
    // A block shares outer bindings. Declarations create a new binding, while
    // a conditional assignment may leave either the old or the new reference.
    if (node.params || node.type === 'BlockStatement') {
      aliases = new Map(aliases);
      if (node.params && node.type !== 'ArrowFunctionExpression') aliases.delete('arguments');
      for (const param of node.params || []) bind(param, [], true);
    }
    // A standalone assignment in the declaring block replaces the local outright.
    // Assignments inside branches must keep the outer binding's alternatives.
    if (node.type === 'BlockStatement' || node.type === 'Program') {
      const locals = new Set(blockNames(node));
      for (const statement of node.body) {
        const expr = statement.expression;
        if (expr?.type !== 'AssignmentExpression') continue;
        const owner = expr.left.type === 'MemberExpression' ? referenceNode(expr.left.object) : expr.left;
        if (owner.type === 'Identifier' && locals.has(owner.name)) localReplacements.add(expr);
      }
    }
    // A fresh container owns its slots. Only reading through a slot recovers
    // the stored reference. A spread copies one level, leaving nested objects shared.
    function container(expr) {
      const array = expr.type === 'ArrayExpression';
      const slots = [];
      let offset = 0;
      for (const item of array ? expr.elements : expr.properties) {
        if (item?.type === 'SpreadElement') {
          // Snapshot the slots at copy time, retaining the references they contain.
          const refs = source(item.argument).map(ref => ref.slots ? { ...ref } : ref);
          slots.push({ refs, spread: true, offset });
          if (array) offset = undefined; // later positions depend on the spread length
          continue;
        }
        const key = array ? offset : item.computed ? item.key.value : item.key.name ?? item.key.value;
        slots.push({ key, refs: source(array ? item : item.value) });
        if (array && offset !== undefined) offset++;
      }
      return [{ root: Symbol('local container'), path: [], slots, reads: new Map() }];
    }
    function readSlot(ref, key) {
      if (ref.reads.has(key)) return ref.reads.get(key);
      const refs = [];
      // A later explicit property masks earlier copies of the same key.
      for (let i = ref.slots.length - 1; i >= 0; i--) {
        const slot = ref.slots[i];
        if (slot.spread) {
          const index = slot.offset === undefined || key === undefined ? undefined :
            slot.offset ? Number(key) - slot.offset : key;
          if (index === undefined || index >= 0 || !slot.offset) merge(refs, member(slot.refs, index));
        } else if (key === undefined || slot.key === undefined) merge(refs, slot.refs);
        else if (String(slot.key) === String(key)) {
          merge(refs, slot.refs);
          if (!slot.conditional) break;
        }
      }
      ref.reads.set(key, refs);
      return refs;
    }
    function member(refs, key) {
      return refs.flatMap(ref => {
        if (ref.slots) return readSlot(ref, key);
        if (ref === args) {
          const names = key === undefined ? argumentNames : [argumentNames[key]];
          return names.filter(name => typeof name === 'string').map(root => ({ root, path: [] }));
        }
        if (ref !== instance) return { root: ref.root, path: ref.path.concat(key) };
        if (key === undefined) return { root: DYNAMIC_THIS, path: [] };
        // A destructured Vue method keeps its instance binding, including renamed locals.
        const method = vueScope?.get(key);
        if (method?.vueCalls) return { root: method, path: [] };
        return aliases.get(`this.${key}`) || [];
      });
    }
    function source(expr) {
      expr = referenceNode(expr);
      if (expr?.type === 'Identifier') return aliases.get(expr.name) || [];
      if (expr?.type === 'ThisExpression' && !instances) return [instance];
      if (expr?.type === 'ObjectExpression' || expr?.type === 'ArrayExpression') return container(expr);
      const branches = referenceBranches(expr);
      if (branches) return merge(source(branches[0]).slice(), source(branches[1]));
      if (expr?.type === 'MemberExpression') return member(source(expr.object), staticMemberKey(expr));
      return [];
    }
    function assign(name, refs, replace) {
      if (replace || !aliases.has(name)) {
        aliases.set(name, refs.slice());
        return;
      }
      merge(aliases.get(name), refs);
    }
    function merge(binding, refs) {
      for (const ref of refs) {
        if (binding.some(prev => prev.root === ref.root && prev.path.length === ref.path.length &&
          prev.path.every((key, i) => key === ref.path[i]))) continue;
        binding.push(ref);
      }
      // Repeated conditional descents can double the paths at each branch.
      // Keep every possible root, but treat its member path as unknown on overflow.
      if (binding.length > MAX_REFERENCE_PATHS) {
        const roots = new Map(binding.map(ref => [ref.root, ref]));
        binding.length = 0;
        for (const [root, ref] of roots) {
          binding.push(ref === instance || ref === args || ref.slots ? ref : { root, path: [undefined] });
        }
      }
      return binding;
    }
    // A binding pattern selects the same reference as its equivalent member access.
    function bind(pattern, refs, replace) {
      if (!pattern) return;
      if (pattern.type === 'Identifier') {
        declarations.add(pattern);
        assign(pattern.name, refs, replace);
      } else if (pattern.type === 'AssignmentPattern') {
        bind(pattern.left, refs.length ? refs : source(pattern.right), replace);
      } else if (pattern.type === 'ObjectPattern') {
        for (const prop of pattern.properties) {
          if (prop.type === 'RestElement') bind(prop.argument, refs, replace);
          else {
            const key = prop.computed ? prop.key.value : prop.key.name ?? prop.key.value;
            bind(prop.value, member(refs, key), replace);
          }
        }
      } else if (pattern.type === 'ArrayPattern') {
        pattern.elements.forEach((item, index) => bind(item, member(refs, index), replace));
      } else if (pattern.type === 'RestElement') {
        bind(pattern.argument, refs, replace);
      } else if (isThisMember(pattern) && refs.length && !instances) {
        const key = staticMemberKey(pattern);
        if (key !== undefined) assign(`this.${key}`, refs, false);
      }
    }
    if (node.type === 'VariableDeclarator') {
      const createsInstance = instances?.get(node.id.name) === node;
      bind(node.id, createsInstance ? [instance] : source(node.init), true);
    } else if (node.type === 'AssignmentExpression' && node.operator === '=') {
      const refs = source(node.right);
      const replaces = localReplacements.has(node) && (refs.length > 0 || ['ObjectExpression', 'ArrayExpression', 'Literal'].includes(node.right.type));
      if (node.left.type === 'MemberExpression') {
        const owners = source(node.left.object);
        for (const owner of owners) {
          if (!owner.slots) continue;
          const conditional = !replaces || owners.length !== 1;
          owner.slots = owner.slots.concat({ key: staticMemberKey(node.left), refs, conditional });
          owner.reads = new Map();
        }
      }
      bind(node.left, refs, replaces);
    }
    // Resolve direct and aliased calls before classifying their arguments as
    // escaping. Template calls retain their loop scope instead of joining script calls.
    if (vueScope && node.type === 'CallExpression') {
      for (const ref of source(node.callee)) {
        if (ref.path.length) continue;
        if (ref.root?.vueCalls) reportCall(ref.root, node);
        else if (ref.root === DYNAMIC_THIS) {
          for (const method of vueScope.values()) if (method?.vueCalls) reportCall(method, null);
        }
      }
    }
    if (vueScope && parent && !declarations.has(node) &&
        (node.type === 'Identifier' || node.type === 'MemberExpression')) {
      const callee = parent.type === 'CallExpression' && referenceNode(parent.callee) === node;
      const alias = (parent.type === 'VariableDeclarator' && parent.id.type === 'Identifier') ||
        (localReplacements.has(parent) && parent.left.type === 'Identifier' && parent.operator === '=' && referenceNode(parent.right) === node);
      const property = (parent.type === 'MemberExpression' && parent.property === node && !parent.computed) ||
        (parent.type === 'Property' && parent.key === node && !parent.computed);
      if (!callee && !alias && !property) {
        for (const ref of source(node)) {
          if (!ref.path.length && ref.root?.vueCalls) reportCall(ref.root, null);
        }
      }
    }
    const target = mutationTarget(node);
    if (target && (target.type === 'MemberExpression' || node.type === 'CallExpression')) {
      // Plain this.detail assignments are handled by the event selection analysis.
      for (const original of source(node.type === 'CallExpression' ? target : target.object)) {
        if (original === instance) {
          const key = staticMemberKey(target);
          if (key === undefined || node.type === 'CallExpression') modified.add(DYNAMIC_THIS);
          else if (!isThisMember(target) && aliases.has(`this.${key}`)) modified.add(key);
        } else {
          const path = node.type === 'CallExpression' ? original.path.concat(undefined) : original.path.concat(staticMemberKey(target));
          addEffect(original.root, { path, write: true });
        }
      }
    }
    // A helper receiving the object can mutate it even when the caller only reads it.
    // Object.assign only writes to its first argument, already checked above.
    if (node.type === 'NewExpression' || (node.type === 'CallExpression' && !isObjectAssign(node.callee))) {
      for (const argument of node.arguments) {
        // The selected parameter of a known method is checked in methodWrites.
        if (selectedArguments?.has(referenceNode(argument))) continue;
        const refs = source(argument.type === 'SpreadElement' ? argument.argument : argument);
        // Helpers can also reach aliases nested inside a local container.
        const reachable = new Set(refs);
        for (const ref of reachable) {
          if (ref === args || ref.slots) {
            for (const child of member([ref], undefined)) reachable.add(child);
            continue;
          }
          if (ref === instance) continue;
          if (ref.root?.vueCalls) continue;
          addEffect(ref.root, { argument, path: ref.path });
        }
      }
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(item => visit(item, aliases, node));
      else if (child?.type) visit(child, aliases, node);
    }
  }
  const aliases = new Map();
  for (const [name, root] of bindings) aliases.set(name, [{ root, path: [] }]);
  if (argumentNames && !aliases.has('arguments')) aliases.set('arguments', [args]);
  for (const name of instances?.keys() || []) aliases.set(name, [instance]);
  visit(body, aliases);
  return { modified, effects };
}

// Unknown this[key] references may refer to any Vue field. Loop aliases are mapped by their caller.
function recordEffects(fields, effects) {
  for (const [key, paths] of effects) {
    if (key === DYNAMIC_THIS) {
      for (const field of fields.values()) field.push(...paths);
    } else if (fields.has(key)) fields.get(key).push(...paths);
  }
}

module.exports = {
  DYNAMIC_THIS, MAX_REFERENCE_PATHS, referenceNode, referenceBranches, patternNames, blockNames, isThisMember, staticMemberKey, isObjectAssign, mutationTarget,
  modifiedReferences, recordEffects,
};
