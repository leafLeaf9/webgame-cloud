import test from 'node:test';
import assert from 'node:assert/strict';
import { FrameDecoder, Reader, Writer, encodeFrame } from '../server/game/codec.js';
import { parseInventory, parseRoles, parseLines } from '../server/game/parsers.js';
import { parseCatalog, parseConfig } from '../server/game/registry.js';
import { rc4, replyHeartbeat, nextAuth } from '../server/game/heartbeat.js';
import { inventoryBytes, sampleItem, roleBytes } from './helpers.js';

test('中文字符串按 UTF-8 字节长度，拒绝截断字段', () => {
  const b = new Writer().string('测试').build();
  assert.equal(b.readUInt16BE(), 6);
  assert.equal(new Reader(b).string(), '测试');
  assert.throws(() => new Reader(b.subarray(0, 5)).string(), /边界/);
});
test('TCP 随机分段、粘包与消息尾序号保持一致', () => {
  const one = encodeFrame(0, new Writer().string('sample').string('placeholder').build());
  const two = encodeFrame(29, new Writer().i16(1).i16(35).i16(110).i16(0).i16(3).build(), 7);
  for (let size = 1; size < 20; size++) {
    const decoder = new FrameDecoder();
    const combined = Buffer.concat([one, two]);
    const frames = [];
    for (let i = 0; i < combined.length; i += size)
      frames.push(...decoder.push(combined.subarray(i, i + size)));
    assert.deepEqual(
      frames.map((f) => f.command),
      [0, 29],
    );
    assert.equal(frames[1].payload.readInt32BE(10), 7);
    assert.equal(decoder.buffer.length, 0);
  }
});
test('压缩背包保留实际位置、未解锁格子与物品属性', () => {
  const result = parseInventory(
    inventoryBytes([sampleItem({ index: 35 }), sampleItem({ index: 36, count: 501 })]),
  );
  assert.equal(result.bags[0].unlocked, 72);
  assert.deepEqual(
    result.items.map((i) => i.index),
    [35, 36],
  );
  assert.equal(result.items[1].count, 501);
  assert.throws(() => parseInventory(inventoryBytes().subarray(0, 10)), /边界/);
});
test('角色列表完整解码且等级排序可定位最高角色', () => {
  const roles = parseRoles(roleBytes());
  assert.equal(roles.length, 2);
  assert.equal([...roles].sort((a, b) => b.level - a.level)[0].id, 12);
});
test('线路按 ID 合并重复的推荐条目', () => {
  const w = new Writer().i32(2);
  for (const state of [4, 0])
    w.string('5271').string('测试一线').string('127.0.0.1').string('7804').i32(state);
  const lines = parseLines(w.build());
  assert.equal(lines.length, 1);
  assert.equal(lines[0].state, 0);
});
test('官方 UTF-16 区服目录容忍无等号行，配置解析登录地址', () => {
  const catalog = parseCatalog(
    Buffer.from(
      '\uFEFF[index]\r\ncatalog=x\r\n[5270]\r\nname=N27 -- 测试\r\nconfig=http://n27.t.imop.com/config_client.xml\r\ntitle\r\n',
      'utf16le',
    ),
  );
  assert.equal(catalog[0].code, 'n27');
  assert.equal(
    parseConfig(
      Buffer.from(
        '<config><server_ip>127.0.0.1</server_ip><server_port>7800,7801</server_port></config>',
      ),
    ).ports,
    '7800,7801',
  );
});
test('心跳使用 RC4 首次种子与 32 位循环变换，后续种子不重置', () => {
  assert.equal(
    rc4(Buffer.from('Plaintext'), Buffer.from('Key')).toString('hex'),
    'bbf316e8d940af0ad3',
  );
  const encrypted = rc4(
    Buffer.from('1234567890'),
    Buffer.from('The.tianshu.game.need.your.support'),
  ).toString('hex');
  const b = new Writer()
    .i32(0)
    .u32(1)
    .u32(2)
    .i32(0)
    .i16(0)
    .string(encrypted)
    .string('12:00')
    .build();
  const first = replyHeartbeat(b, 0);
  assert.equal(first.auth, nextAuth(1234567890));
  const next = replyHeartbeat(
    new Writer().i32(1).u32(1).u32(3).i32(0).i16(1).string('ignored').string('').build(),
    first.auth,
  );
  assert.equal(next.auth, nextAuth(first.auth));
  assert.equal(new Reader(next.payload).i32(), 1);
});
