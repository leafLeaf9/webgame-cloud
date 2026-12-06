import test from 'node:test';
import assert from 'node:assert/strict';
import { bindingState, iconKey } from '../server/game/item-display.js';
import { planMail } from '../server/game/mail.js';
import { sampleItem } from './helpers.js';

test('绑定状态直接按服务器 HTML 的中文状态字样判断，未绑定优先', () => {
  assert.equal(
    bindingState({ description: '【状态】 <font>已绑定</font>\n【描述】药品' }),
    'bound',
  );
  assert.equal(bindingState({ description: '【状态】 未绑定\n【描述】已绑定后可使用' }), 'unbound');
  assert.equal(bindingState({ prop: '该物品已绑定' }), 'bound');
  assert.equal(bindingState({ description: '该物品绑定后可使用' }), 'unknown');
  assert.equal(bindingState({ description: '商品' }), 'unknown');
  const bound = sampleItem({ description: '【状态】 已绑定\n【描述】商品' });
  assert.throws(() => planMail([bound], [{ name: bound.name, quantity: 1 }]), /不足/);
  const unbound = sampleItem({ prop: '未绑定', description: '【状态】 未绑定' });
  assert.equal(planMail([unbound], [{ name: unbound.name, quantity: 1 }])[0].count, 1);
  assert.equal(
      planMail(
        [sampleItem({ description: '', prop: '商品' })],
        [{ name: '测试药草', quantity: 1 }],
      )[0].count,
    1,
  );
});

test('图标路径仅转换官方 item 资源键', () => {
  assert.equal(iconKey('resource/icon/item/011010001.jpg'), '011010001');
  assert.equal(iconKey('item/011010002.png'), '011010002');
  assert.equal(iconKey('111000157'), '111000157');
  assert.equal(iconKey('../../etc/passwd'), null);
  assert.equal(iconKey(''), null);
});
