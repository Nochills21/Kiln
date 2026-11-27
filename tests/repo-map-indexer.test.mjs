import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  REPO_MAP_LANGUAGES,
  RepoMapIndexer,
  createRepoMapIndexer,
} from '../src/core/context/repo-map.mjs';

const TMP = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-repo-map-'));

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function project(files) {
  const dir = fs.mkdtempSync(path.join(TMP, 'p-'));
  for (const [relative, body] of Object.entries(files)) {
    const absolute = path.join(dir, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, body);
  }
  return dir;
}

function fixture() {
  return project({
    'src/types.ts':
      'export interface User { id: string }\nexport type Role = "admin" | "member";\nexport const roles = ["admin", "member"];\n',
    'src/components/Button.tsx':
      "import { User } from '../types';\nexport function Button({ user }: { user: User }) {\n  return <button>{user.id}</button>;\n}\nexport const Label = (props: { text: string }) => <span>{props.text}</span>;\n",
    'src/pages/Home.tsx':
      "import { Button } from '../components/Button';\nexport default function Home() {\n  return <Button user={{ id: '1' }} />;\n}\n",
    'src/legacy.js':
      "const helper = require('./helper');\nexport default class Store {}\nexport const value = () => helper();\nmodule.exports = { Store, value };\n",
    'src/helper.js': 'export function helper() { return 1; }\n',
    'src/models.py':
      "import os, sys\nfrom .types import User\nclass Repository:\n    pass\ndef load_user(user_id: int) -> str:\n    return str(user_id)\nMAX_USERS = 10\n",
    'src/styles.css': "@import './base.css';\n.card { color: red; }\n",
    'src/base.css': '.base { color: blue; }\n',
    '.gitignore': 'dist/\n*.gen.ts\n!keep.gen.ts\n',
    'dist/bundle.js': 'export const ignored = 1;\n',
    'src/generated.gen.ts': 'export const generated = 1;\n',
    'src/keep.gen.ts': 'export const kept = 1;\n',
    'node_modules/pkg/index.js': 'export const nope = 1;\n',
    '.kiln/cache.js': 'export const cache = 1;\n',
    'package-lock.json': '{}',
    'bun.lockb': 'binary',
  });
}

test('AST indexer extracts symbols and resolves the import graph', async () => {
  const dir = fixture();
  const indexer = new RepoMapIndexer(dir);
  assert.equal(indexer instanceof RepoMapIndexer, true);
  assert.equal(await indexer.index(), indexer, 'index is chainable');

  assert.deepEqual(indexer.paths, [
    'src/base.css',
    'src/components/Button.tsx',
    'src/helper.js',
    'src/keep.gen.ts',
    'src/legacy.js',
    'src/models.py',
    'src/pages/Home.tsx',
    'src/styles.css',
    'src/types.ts',
  ]);
  assert.equal(indexer.size, 9);
  assert.equal(indexer.has('node_modules/pkg/index.js'), false);
  assert.equal(indexer.has('dist/bundle.js'), false);
  assert.equal(indexer.has('src/generated.gen.ts'), false);
  assert.equal(indexer.has('src/keep.gen.ts'), true, 'a negated .gitignore rule is honored');

  const types = indexer.get('src/types.ts');
  assert.equal(types.contentHash.length, 64);
  assert.match(types.contentHash, /^[a-f0-9]{64}$/);
  assert.ok(types.mtimeMs > 0);
  assert.deepEqual(
    types.exports.map((entry) => [entry.kind, entry.name]),
    [
      ['interface', 'User'],
      ['type', 'Role'],
      ['const', 'roles'],
    ],
  );
  assert.match(types.exports[0].signature, /export interface User/);
  assert.equal(types.exports[0].line, 1);

  const button = indexer.get('src/components/Button.tsx');
  assert.deepEqual(
    button.exports.map((entry) => [entry.kind, entry.name]),
    [
      ['component', 'Button'],
      ['component', 'Label'],
    ],
  );
  assert.match(button.exports[0].signature, /export function Button/);
  assert.deepEqual(button.imports, [
    { source: '../types', resolvedPath: 'src/types.ts', specifiers: ['User'] },
  ]);

  const home = indexer.get('src/pages/Home.tsx');
  assert.equal(home.exports[0].kind, 'route');
  assert.deepEqual(home.imports[0], {
    source: '../components/Button',
    resolvedPath: 'src/components/Button.tsx',
    specifiers: ['Button'],
  });

  const legacy = indexer.get('src/legacy.js');
  assert.ok(legacy.imports.some((entry) => entry.source === './helper' && entry.resolvedPath === 'src/helper.js'));
  assert.ok(legacy.exports.some((entry) => entry.name === 'Store'));
  assert.ok(legacy.exports.some((entry) => entry.name === 'value'));

  const python = indexer.get('src/models.py');
  assert.deepEqual(
    python.exports.map((entry) => entry.name),
    ['Repository', 'load_user', 'MAX_USERS'],
  );
  assert.ok(python.imports.some((entry) => entry.source === 'os'));
  assert.deepEqual(
    python.imports.find((entry) => entry.source === '.types'),
    { source: '.types', resolvedPath: 'src/types.ts', specifiers: ['User'] },
  );

  const css = indexer.get('src/styles.css');
  assert.deepEqual(css.imports, [
    { source: './base.css', resolvedPath: 'src/base.css', specifiers: [] },
  ]);

  assert.deepEqual(indexer.dependencies('src/pages/Home.tsx'), ['src/components/Button.tsx']);
  assert.deepEqual(indexer.dependents('src/types.ts'), [
    'src/components/Button.tsx',
    'src/models.py',
  ]);
  assert.equal(indexer.findSymbol('Button')[0].path, 'src/components/Button.tsx');
  assert.equal(indexer.findSymbol('Missing').length, 0);
});

test('incremental refresh re-parses only changed paths', async () => {
  const dir = project({
    'src/a.ts': 'export const a = 1;\n',
    'src/b.ts': 'export const b = 1;\n',
  });
  const indexer = new RepoMapIndexer(dir);
  await indexer.index();
  const first = indexer.get('src/a.ts');
  assert.equal(first.exports[0].name, 'a');

  const second = await indexer.index();
  assert.equal(second, indexer);
  assert.equal(indexer.stats.parsed, 0);
  assert.equal(indexer.stats.reused, 2);

  fs.writeFileSync(path.join(dir, 'src/a.ts'), 'export const a = 2;\nexport function added() {}\n');
  const future = new Date(Date.now() + 2_000);
  fs.utimesSync(path.join(dir, 'src/a.ts'), future, future);
  await indexer.refresh(['src/a.ts']);
  assert.equal(indexer.stats.reused, 2, 'refresh does not rewrite the last full-scan stats');
  assert.equal(indexer.get('src/a.ts').exports.length, 2);
  assert.equal(indexer.get('src/b.ts').exports[0].name, 'b');

  await indexer.indexFile('src/c.ts');
  fs.writeFileSync(path.join(dir, 'src/c.ts'), 'export const c = 1;\n');
  const added = await indexer.indexFile('src/c.ts');
  assert.equal(added.exports[0].name, 'c');
  assert.equal(indexer.has('src/c.ts'), true);

  assert.equal(indexer.remove('src/b.ts'), true);
  assert.equal(indexer.has('src/b.ts'), false);
  assert.equal(indexer.remove('src/b.ts'), false);
});

test('render, snapshots, symbol lookup and budgets stay compact', async () => {
  const dir = fixture({});
  const indexer = createRepoMapIndexer(dir);
  await indexer.build();
  const text = indexer.render({ maxChars: 4_000 });
  assert.match(text, /repo-map: 9 files/);
  assert.match(text, /src\/components\/Button\.tsx/);
  assert.match(text, /export function Button/);
  assert.match(text, /-> src\/types\.ts/);

  const tiny = indexer.render({ maxChars: 80 });
  assert.match(tiny, /more files omitted for budget/);

  const one = indexer.skeleton('src/types.ts');
  assert.match(one, /src\/types\.ts/);
  assert.match(one, /export interface User/);
  assert.equal(indexer.skeleton('src/none.ts'), '');

  const selected = indexer.toPrompt({ paths: ['src/types.ts', 'src/helper.js'] });
  assert.match(selected, /src\/types\.ts/);
  assert.match(selected, /src\/helper\.js/);
  assert.doesNotMatch(selected, /src\/components\/Button\.tsx/);

  const snapshot = indexer.snapshot();
  assert.equal(snapshot.root, path.resolve(dir));
  assert.equal(snapshot.files.length, 9);
  assert.equal(snapshot.stats.files, 9);
  assert.ok(Array.isArray(snapshot.errors));
  assert.deepEqual(REPO_MAP_LANGUAGES, ['typescript', 'tsx', 'javascript', 'python', 'css']);

  const mapped = indexer.renderMap({ maxChars: 4_000 });
  assert.equal(typeof mapped.text, 'string');
  assert.ok(mapped.used > 0);
  assert.ok(mapped.shown > 0);
});

test('options and empty workspaces are handled without throwing', async () => {
  const dir = project({
    'src/a.ts': 'export const a = 1;\n',
    'src/b.ts': 'export const b = 1;\n',
    'skip/c.ts': 'export const c = 1;\n',
  });
  const indexer = new RepoMapIndexer({
    root: dir,
    maxFiles: 2,
    ignore: [/^skip\//],
    useGitignore: false,
  });
  await indexer.index();
  assert.equal(indexer.size, 2);
  assert.ok(indexer.paths.every((entry) => !entry.startsWith('skip/')));

  const empty = new RepoMapIndexer(project({}));
  await empty.index();
  assert.equal(empty.size, 0);
  assert.match(empty.render(), /repo-map: 0 files/);
  assert.equal(empty.snapshot().stats.errors, 0);
});
