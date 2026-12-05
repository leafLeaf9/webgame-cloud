import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Icons } from '../server/icons.js';

test('本地物品图标索引只映射为安全的部署包资源名', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tianshu-icons-'));
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, 'manifest.json'),
      JSON.stringify({ 110000058: 'official-icon.png' }),
    );
    const icons = new Icons(directory);
    assert.equal(icons.url('110000058'), '/assets/items/official-icon.png');
    assert.equal(icons.url('../../outside'), null);
    assert.equal(icons.url(''), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
