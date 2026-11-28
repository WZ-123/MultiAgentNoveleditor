'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('espree');

// Execute the production declarations in the existing controlled hook harnesses.
module.exports = function appStatements(names, filename = path.join(__dirname, '../../src/App.jsx'), component = 'App') {
  const source = fs.readFileSync(filename, 'utf8');
  const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true } });
  const declaration = tree.body.map(node => node.declaration || node).find(node => node.type === 'FunctionDeclaration' && node.id.name === component);
  const body = declaration.body.body;
  return names.map(name => {
    const statement = body.find(node => {
      if (node.type === 'FunctionDeclaration') return node.id.name === name;
      if (node.type === 'VariableDeclaration') return node.declarations.some(declaration => declaration.id.name === name);
      const expression = node.expression;
      if (expression?.type === 'AssignmentExpression') return source.slice(expression.left.start, expression.left.end) === name;
      return expression?.type === 'CallExpression' && expression.callee.name === 'useEffect' && expression.arguments[0]?.id?.name === name;
    });
    if (!statement) throw new Error('Missing ' + component + ' statement: ' + name);
    return source.slice(statement.start, statement.end);
  }).join('\n');
};
