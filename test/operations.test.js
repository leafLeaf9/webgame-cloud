import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { unzipSync, strFromU8 } from 'fflate';
import { Store } from '../server/store.js';
import { Settings } from '../server/settings.js';
import { parseRecipients, BatchService } from '../server/game/batch.js';
import { GuildService, parseGuild } from '../server/game/guild.js';
import { GameSession } from '../server/game/session.js';
import { Reader, Writer } from '../server/game/codec.js';
import { inventoryBytes, itemBytes, sampleItem } from './helpers.js';
import { MailService } from '../server/game/mail.js';

function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'tianshu-operations-'));
  const store = new Store(directory); const settings = new Settings(store, directory);
  return { directory, store, settings, close: () => { store.close(); rmSync(directory, { recursive: true, force: true }); } };
}
test('接龙解析保留角色原名，去重且忽略标题说明', () => {
  assert.deepEqual(parseRecipients('#接龙\n活动说明\n1.老吹吖\n2、Dvand__排山-n37\n3．老吹吖'), { recipients: ['老吹吖', 'Dvand__排山-n37'], duplicates: 1 });
  assert.deepEqual(parseRecipients('甲\n乙').recipients, ['甲', '乙']);
  assert.throws(() => parseRecipients(''), /角色名/);
});
test('账号加密持久化、编辑删除，列表无密码；预设可管理；重启不重发批量', () => {
  const x = setup();
  try {
    const input = { username: 'sample', password: 'secret-test-567', protectionPassword: 'secondary-test', serverCode: 'n27', lineNumber: 2 };
    const [account] = x.settings.saveAccount(input);
    assert.equal(JSON.stringify(account).includes(input.password), false);
    assert.equal(x.settings.account(account.id).password, input.password);
    const stored = x.store.db.prepare("SELECT value FROM settings WHERE id='accounts'").get().value;
    assert.equal(stored.includes(input.password), false);
    assert.equal(readFileSync(join(x.directory, 'accounts.key')).length, 32);
    x.settings.saveAccount({ ...input, id: account.id, password: 'changed' });
    assert.equal(new Settings(x.store, x.directory).account(account.id).password, 'changed');
    assert.equal(x.settings.deleteAccount(account.id).length, 0);
    x.settings.savePreset({ name: '新活动', items: [{ name: '材料', quantity: 3 }] });
    const preset = x.settings.presets().at(-1);
    x.settings.savePreset({ ...preset, name: '修改活动' });
    assert.equal(x.settings.presets().at(-1).name, '修改活动');
    x.settings.deletePreset(preset.id);
    assert.equal(x.settings.presets().length, 2);
    x.settings.set('batch', { running: true, entries: [{ name: '测试', status: 'sending' }] });
    const recovered = new Settings(x.store, x.directory).get('batch');
    assert.equal(recovered.status, 'interrupted'); assert.equal(recovered.running, false);
  } finally { x.close(); }
});

test('旧账号库自动补入游历万家材料预设，不覆盖已有预设', () => {
  const x = setup();
  try {
    x.settings.set('presets', [{ id: 'custom', name: '用户自定义', items: [{ name: '自定义物品', quantity: 7 }] }]);
    const migrated = new Settings(x.store, x.directory).presets();
    assert.deepEqual(migrated.find(p => p.id === 'custom').items, [{ name: '自定义物品', quantity: 7 }]);
    assert.deepEqual(migrated.find(p => p.id === 'travel-wanjia').items, [
      { name: '铁锭(五等)', quantity: 100 },
      { name: '雪莲花(五等)', quantity: 750 },
      { name: '野猫变身卡', quantity: 2 },
      { name: '寒铁矿石(三等)', quantity: 10 },
      { name: '何首乌(五等)', quantity: 2100 },
    ]);
  } finally { x.close(); }
});
test('同一实例空说明增量保留官方详情，不传递给新实例', () => {
  const s = new GameSession({ registry: {} }); s.startProtection = () => {};
  try {
    s.handle(178, inventoryBytes([sampleItem({ description: '【状态】已绑定' })]));
    s.handle(223, inventoryBytes([sampleItem({ description: '', prop: '' })], true));
    assert.equal(s.snapshot().items[0].description, '【状态】已绑定');
    s.handle(36, itemBytes(sampleItem({ description: '', prop: '' })));
    assert.equal(s.snapshot().items[0].description, '【状态】已绑定');
    s.handle(223, inventoryBytes([sampleItem({ instanceId: 'new', description: '', prop: '' })], true));
    assert.equal(s.snapshot().items[0].description, '');
  } finally { s.dispose(); }
});
function guildPacket(count = 2) {
  const w = new Writer().i32(1).string('测试帮会').i32(10).i32(600).i32(1).i32(1).string('').string('').string('').i16(count);
  for (let n = 0; n < count; n++) w.i32(n + 1).string(n ? '=危险公式文本' : '测试成员').string('侠客').i32(160).i32(n ? 0 : 1).string(n ? '离线' : '惊天动地二线').i32(3).string('精英').string('时间').string('备注').string('官员备注').i32(123456 + n).i32(1).string('青龙堂').string('昨日');
  w.bytes(Buffer.alloc(52));
  const compressed = deflateSync(w.build());
  return new Writer().u16(compressed.length).bytes(compressed).build();
}
test('完整帮会解析、请求至少一秒间隔、XLSX保留贡献和所有成员', async () => {
  const s = new GameSession({ registry: {} }); s.state = 'online';
  const service = new GuildService(s); const requests = [];
  s.send = (command, writer) => {
    assert.equal(command, 46); assert.equal(new Reader(writer.build()).i32(), 141);
    requests.push(Date.now()); queueMicrotask(() => s.handle(2007, guildPacket()));
  };
  try {
    assert.equal(parseGuild(guildPacket()).members[0].contribution, 123456);
    assert.throws(() => parseGuild(guildPacket(1)), /不完整/);
    await service.refresh(); await service.refresh();
    assert.ok(requests[1] - requests[0] >= 1000);
    const files = unzipSync(await service.workbook());
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
    assert.equal((sheet.match(/<row /g) ?? []).length, 3);
    assert.ok(sheet.includes('<c r="G2"><v>123456</v></c>'));
    assert.ok(sheet.includes('<c r="B3" t="inlineStr"><is><t xml:space="preserve">=危险公式文本</t>'));
  } finally { s.dispose(); }
});
test('强制登录字段与已有会话快捷线路分支', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const force of [false, true]) {
    const s = new GameSession({ registry: {} });
    s.state = 'lines'; s.forceLogin = force; s.operation = 0; s.token = 'test';
    s.lines = [{ id: '9002', name: '二线', ip: '127.0.0.1', ports: '7800' }];
    s.transportFactory = () => ({ on() {}, async connect() {}, close() {}, send(cmd, payload) { const r = new Reader(payload); assert.equal(cmd, 6); assert.equal(r.string(), 'test'); assert.equal(r.i32(), Number(force)); } });
    try {
      const connecting = s.chooseLine('9002');
      t.mock.timers.tick(2000);
      await connecting;
    } finally { s.dispose(); }
  }
  const s = new GameSession({ registry: {} }); let line;
  s.chooseLine = async id => { line = id; };
  try {
    s.handle(202, new Writer().string('shortcut-token').string('9002').string('二线').string('127.0.0.1').string('7800').i32(0).build());
    assert.equal(line, '9002');
  } finally { s.dispose(); }
});
test('批量预先核对总料，材料不足零请求，成功串行及未知结果即停', async () => {
  for (const uncertain of [false, true]) {
    const x = setup(); const s = new GameSession({ registry: {} });
    s.state = 'online'; s.inventoryAt = Date.now(); s.protection = { status: 'unlocked' };
    s.items.set('1:0', sampleItem({ name: '雪莲花(五等)', count: 9999 }));
    const realMail = new MailService(s, x.store);
    const batch = new BatchService(s, realMail, x.settings);
    try {
      assert.throws(() => batch.start({ text: '1.甲\n2.乙', eventId: 'wanjia', interval: 0 }), /不足/);
      s.items.set('1:0', sampleItem({ count: 100 }));
      const [preset] = x.settings.savePreset({ id: 'wanjia', name: '测试活动', items: [{ name: '测试药草', quantity: 2 }] });
      const calls = [];
      batch.mail.start = input => {
        calls.push(Date.now());
        const order = { id: 'mock', status: uncertain ? 'uncertain' : 'success', detail: '合成测试' };
        order.completion = new Promise(resolve => setTimeout(resolve, 10)); return order;
      };
      batch.start({ text: '甲\n乙', eventId: preset.id, interval: 30 });
      assert.throws(() => realMail.validate({}), /批量/);
      while (batch.state.running) await new Promise(r => setTimeout(r, 10));
      assert.equal(calls.length, uncertain ? 1 : 2);
      if (!uncertain) assert.ok(calls[1] - calls[0] >= 30);
      assert.equal(batch.state.status, uncertain ? 'failed' : 'success');
    } finally { s.dispose(); x.close(); }
  }
});
