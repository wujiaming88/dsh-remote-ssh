import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';

// The one rule of the port forwards form that is not its looks: how the target a person writes is read.
// It is taken from the real source, which is parsed whole; nothing of the page is imitated here.
const source = readFileSync(new URL('../src/client/forwards.js', import.meta.url), 'utf8');
const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
const declaration = ast.body.find(node => node.type === 'ExportNamedDeclaration' && node.declaration?.id?.name === 'parseTarget');
assert.ok(declaration, 'parseTarget is exported by the module');
const parseTarget = new Function('return ' + source.slice(declaration.declaration.start, declaration.declaration.end))();

test('A target is read as host:port, the port being what follows the last colon', () => {
  assert.deepEqual(parseTarget('127.0.0.1:80'), { host: '127.0.0.1', port: 80 });
  assert.deepEqual(parseTarget('  localhost:8080 '), { host: 'localhost', port: 8080 }, 'what surrounds it is not part of it');
  assert.deepEqual(parseTarget('10.37.91.120:22'), { host: '10.37.91.120', port: 22 });
  assert.deepEqual(parseTarget('[::1]:3000'), { host: '::1', port: 3000 }, 'an address of IPv6 is read without its brackets');
});

test('What is not an address gives nothing, so that the form says what it must look like instead of asking the Host', () => {
  for (const text of ['', '   ', 'localhost', '127.0.0.1:', ':80', '127.0.0.1:0', '127.0.0.1:65536', '127.0.0.1:70000', '127.0.0.1:http', 'a b:80', '127.0.0.1:80:90', '::1:3000']) {
    assert.equal(parseTarget(text), null, JSON.stringify(text));
  }
  assert.equal(parseTarget(undefined), null, 'a field that was never filled in');
});
