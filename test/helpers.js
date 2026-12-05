import { Writer } from '../server/game/codec.js';
import { deflateSync } from 'node:zlib';

export const sampleItem = (values = {}) => ({
  bagId: 1,
  index: 0,
  count: 12,
  type: 98,
  name: '测试药草',
  description: '<font>【状态】 未绑定</font><br>用于测试',
  image: '',
  imageDescription: '',
  prop: '商品',
  price: 1,
  repairPrice: 0,
  templateId: 101,
  instanceId: 'test-instance-1',
  precious: 0,
  linkName: '',
  protected: 0,
  expCurrent: 0,
  expMax: 0,
  ...values,
});
export function itemBytes(item, compact = false) {
  const i = sampleItem(item);
  const w = new Writer()
    .i16(i.bagId)
    .i16(i.index)
    .i16(i.count)
    .i16(i.type)
    .string(i.name)
    .string(i.description)
    .string(i.image)
    .string(i.imageDescription)
    .string(i.prop)
    .i32(i.price)
    .i32(i.repairPrice)
    .i32(i.templateId)
    .string(i.instanceId)
    .i16(i.precious);
  if (!compact) w.string(i.linkName).i16(i.protected);
  return w.i32(i.expCurrent).i32(i.expMax).build();
}
export function inventoryBytes(items = [sampleItem()], compact = false) {
  const raw = new Writer().u16(1).i16(1).i16(216).i16(72).u16(items.length);
  for (const item of items) raw.bytes(itemBytes(item, compact));
  const block = deflateSync(raw.build());
  return new Writer().u16(block.length).bytes(block).build();
}
export function roleBytes() {
  const w = new Writer().u16(2);
  for (const [id, name, level] of [
    [11, '测试角色甲', 20],
    [12, '测试角色乙', 100],
  ]) {
    w.i32(id)
      .string(name)
      .string('男')
      .string('侠客')
      .i32(level)
      .string('')
      .string('')
      .string('')
      .string('');
    for (let i = 0; i < 12; i++) w.i32(100);
    w.string('').i16(0);
  }
  return w.build();
}
