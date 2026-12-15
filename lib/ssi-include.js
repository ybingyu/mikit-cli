'use strict';

const path = require('node:path');

function createSSIIncludePattern() {
  return /<!--#\s*include\s+(virtual|file)="([^"]+)"\s*-->/g;
}

function resolveSSIIncludePath(type, includePath, baseDir, rootDir) {
  const isRootRelative = /^[/\\]/.test(includePath);
  const normalizedPath = includePath.replace(/^[/\\]+/, '');

  return type === 'virtual' && isRootRelative
    ? path.join(rootDir, normalizedPath)
    : path.resolve(baseDir, includePath);
}

module.exports = { createSSIIncludePattern, resolveSSIIncludePath };
