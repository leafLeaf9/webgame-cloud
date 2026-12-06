import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApplication } from '../server/index.js';

test('网页同源接口：CSRF、跨站、Host校验和凭据不回显', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tianshu-http-'));
  const instance = createApplication({
    dataDirectory: directory,
    registry: { catalog: async () => [{ code: 'n27', name: '测试大区' }] },
  });
  const server = instance.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const boot = await (await fetch(base + '/api/bootstrap')).json();
    assert.ok(boot.csrf);
    assert.equal(boot.state.state, 'disconnected');
    assert.equal(
      (
        await fetch(base + '/api/disconnect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(base + '/api/disconnect', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': boot.csrf,
            Origin: 'http://untrusted.example',
          },
          body: '{}',
        })
      ).status,
      403,
    );
    // fetch 会自行归一化 Host；用原始 HTTP 客户端验证重绑定防护。
    const hostStatus = await new Promise((resolve, reject) => {
      http
        .get(base + '/api/state', { headers: { Host: 'untrusted.example' } }, (response) => {
          response.resume();
          resolve(response.statusCode);
        })
        .on('error', reject);
    });
    assert.equal(hostStatus, 403);
    assert.equal(
      (
        await fetch(base + '/api/disconnect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': boot.csrf },
          body: '{}',
        })
      ).status,
      200,
    );
    const state = await (await fetch(base + '/api/state')).text();
    assert.equal(/password|token/i.test(state), false);
    const page = await fetch(base + '/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('cache-control'), /no-store/);
    assert.equal(page.headers.get('pragma'), 'no-cache');
  } finally {
    instance.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
