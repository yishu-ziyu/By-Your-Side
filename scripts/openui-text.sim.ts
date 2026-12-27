import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';

test('富回答的 Plural 能显示单数、自定义复数和本地化小数', async () => {
  const bundle = buildSync({
    entryPoints: ['extension/src/vendor/openui/lib/functions/text.ts'],
    bundle: true, write: false, format: 'esm',
    alias: { '@openuidev/react-lang': resolve('shared/vendor/openui-lang-core/index.mjs') },
  });
  const { Plural } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.contents).toString('base64'));
  assert.equal(Plural.fn({ n: 1, word: 'guest' }), '1 guest');
  assert.equal(Plural.fn({ n: 3, word: 'person', plural: 'people' }), '3 people');
  assert.equal(Plural.fn({ n: 2.456, word: 'day' }), (2.456).toLocaleString(navigator.language, { maximumFractionDigits: 2 }) + ' days');
});
