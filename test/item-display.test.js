import test from 'node:test';
import assert from 'node:assert/strict';
import { iconKey } from '../server/game/item-display.js';

test('图标路径仅转换官方 item 资源键', () => {
  assert.equal(iconKey('resource/icon/item/011010001.jpg'), '011010001');
  assert.equal(iconKey('item/011010002.png'), '011010002');
  assert.equal(iconKey('111000157'), '111000157');
  assert.equal(iconKey('../../etc/passwd'), null);
  assert.equal(iconKey(''), null);
});
