#!/usr/bin/env node
// Checks that build/index.js will load in Nakama's JS runtime (goja):
//  - parses as an ES5 script
//  - declares a top-level `function InitModule` with 4 parameters
//  - does not use CommonJS (`exports`, `module`, `require`), which goja lacks
//  - every initializer.registerXxx(...) call is a direct statement in InitModule's body,
//    called on InitModule's 4th parameter, and passes a top-level function by name.
//    Nakama locates handlers by reading InitModule's source this way
//    (server/runtime_javascript_init.go, Nakama v3.43.0).
'use strict';

const fs = require('fs');
const acorn = require('acorn');

const FORBIDDEN_GLOBALS = ['exports', 'module', 'require'];

function walk(node, visit, parent) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parent);
  for (const key of Object.keys(node)) {
    if (key === 'loc') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) walk(child, visit, node);
    } else if (value && typeof value === 'object' && typeof value.type === 'string') {
      walk(value, visit, node);
    }
  }
}

function isRegisterCall(node) {
  return (
    node.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.property.type === 'Identifier' &&
    /^register[A-Z]/.test(node.callee.property.name)
  );
}

function checkBundle(source) {
  const errors = [];
  const registrations = [];
  let ast;
  try {
    ast = acorn.parse(source, { ecmaVersion: 5, sourceType: 'script', locations: true });
  } catch (e) {
    return { errors: ['not valid ES5: ' + e.message], registrations };
  }

  const topLevelFunctions = new Set();
  let initModule = null;
  for (const stmt of ast.body) {
    if (stmt.type === 'FunctionDeclaration') {
      topLevelFunctions.add(stmt.id.name);
      if (stmt.id.name === 'InitModule') initModule = stmt;
    }
  }

  if (!initModule) {
    errors.push('no top-level function declaration named InitModule');
  } else if (initModule.params.length !== 4) {
    errors.push('InitModule must take 4 parameters (ctx, logger, nk, initializer)');
  }

  // Names declared anywhere in the bundle (variables, functions, parameters, catch
  // bindings) are locals, not the CommonJS globals, so they are allowed.
  const declared = new Set();
  walk(ast, (node) => {
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') declared.add(node.id.name);
    if ((node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') && node.id) declared.add(node.id.name);
    if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') {
      for (const p of node.params) if (p.type === 'Identifier') declared.add(p.name);
    }
    if (node.type === 'CatchClause' && node.param && node.param.type === 'Identifier') declared.add(node.param.name);
  });

  walk(ast, (node, parent) => {
    if (node.type === 'Identifier' && FORBIDDEN_GLOBALS.indexOf(node.name) >= 0 && !declared.has(node.name)) {
      const isPropertyName = parent && parent.type === 'MemberExpression' && parent.property === node && !parent.computed;
      const isObjectKey = parent && parent.type === 'Property' && parent.key === node;
      if (!isPropertyName && !isObjectKey) {
        errors.push('uses `' + node.name + '`, which does not exist in Nakama\'s JS runtime');
      }
    }
  });

  const initBody = initModule ? initModule.body.body : [];
  const initParam = initModule && initModule.params[3] ? initModule.params[3].name : null;
  const directCalls = new Set();
  // Nakama also accepts registrations that are direct statements of a `try` block in
  // InitModule's body (server/runtime_javascript_init.go, v3.43.0).
  const candidates = [];
  for (const stmt of initBody) {
    if (stmt.type === 'TryStatement') candidates.push(...stmt.block.body);
    else candidates.push(stmt);
  }
  for (const stmt of candidates) {
    if (stmt.type === 'ExpressionStatement' && isRegisterCall(stmt.expression)) {
      directCalls.add(stmt.expression);
    }
  }

  const seenIds = new Map();
  walk(ast, (node) => {
    if (!isRegisterCall(node)) return;
    const method = node.callee.property.name;
    const where = method + ' at line ' + node.loc.start.line;
    if (!directCalls.has(node)) {
      errors.push(where + ': must be a direct statement in InitModule\'s body');
      return;
    }
    if (node.callee.object.type !== 'Identifier' || node.callee.object.name !== initParam) {
      errors.push(where + ': must be called on InitModule\'s 4th parameter');
    }
    // registerRpc(id, fn): the handler is the 2nd argument. Other register* hooks take
    // the handler as their only non-string argument.
    const handlers =
      method === 'registerRpc'
        ? node.arguments.slice(1, 2)
        : node.arguments.filter((a) => !(a.type === 'Literal' && typeof a.value === 'string'));
    if (handlers.length === 0) {
      errors.push(where + ': no handler passed');
    }
    for (const h of handlers) {
      if (h.type !== 'Identifier' || !topLevelFunctions.has(h.name)) {
        errors.push(where + ': handler must be a top-level function passed by name');
      }
    }
    if (method === 'registerRpc') {
      const id = node.arguments[0];
      if (!id || id.type !== 'Literal' || typeof id.value !== 'string') {
        errors.push(where + ': RPC id must be a string literal');
      } else {
        if (id.value !== id.value.toLowerCase()) {
          errors.push(where + ': RPC id "' + id.value + '" must be lowercase (Nakama lowercases ids)');
        }
        if (seenIds.has(id.value)) {
          errors.push(where + ': RPC id "' + id.value + '" registered twice');
        }
        seenIds.set(id.value, true);
        registrations.push({ method, id: id.value, handler: handlers[0] && handlers[0].name });
      }
    } else {
      registrations.push({ method, handler: handlers[0] && handlers[0].name });
    }
  });

  return { errors, registrations };
}

module.exports = { checkBundle };

if (require.main === module) {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: check-bundle.js <bundle.js>');
    process.exit(2);
  }
  const result = checkBundle(fs.readFileSync(file, 'utf8'));
  if (result.errors.length) {
    console.error('Bundle check failed for ' + file + ':');
    for (const e of result.errors) console.error('  - ' + e);
    process.exit(1);
  }
  const ids = result.registrations.map((r) => r.id || r.method).join(', ');
  console.log('Bundle check passed: ' + file + ' (' + result.registrations.length + ' registrations: ' + ids + ')');
}
