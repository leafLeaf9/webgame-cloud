import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/store.js';

test('程序重启后未完成任务标记待核对，已成功任务不变', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tianshu-store-'));
  let store;
  try {
    store = new Store(directory);
    for (const status of ['preparing', 'sending', 'success']) {
      store.save({
        id: status,
        createdAt: '2026-12-05T00:00:00Z',
        updatedAt: '2026-12-05T00:00:00Z',
        status,
        payload: { recipient: '测试' },
        detail: '测试任务',
      });
    }
    store.close();
    store = new Store(directory);
    const orders = new Map(store.list().map((order) => [order.id, order.status]));
    assert.equal(orders.get('preparing'), 'uncertain');
    assert.equal(orders.get('sending'), 'uncertain');
    assert.equal(orders.get('success'), 'success');
    assert.equal(store.unresolved(), true);
  } finally {
    store?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
