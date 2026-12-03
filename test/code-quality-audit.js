#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { buildGraph, cyclicEdges } = require('../scripts/check-architecture');
const { auditTree } = require('../scripts/code-quality-audit');

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  const issues = auditTree(root);
  if (!issues.some(issue => issue.type === 'PARSE')) {
    for (const edge of cyclicEdges(buildGraph(root).graph)) {
      issues.push({ file: edge.split(' → ')[0], line: 1, type: 'CIRCULAR_DEP', message: edge });
    }
  }
  for (const { type, file, line, message } of issues) console.log(`[${type}] ${file}:${line} — ${message}`);
  console.log(`Code quality audit found ${issues.length} issue(s).`);
  process.exitCode = issues.length ? 1 : 0;
}
