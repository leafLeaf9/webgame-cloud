/** 官方说明是 HTML；先判断“未绑定”，避免其中的“已绑定”子串造成误判。 */
export function bindingState(item) {
  const text = `${item.description ?? ''}\n${item.prop ?? ''}`;
  if (text.includes('未绑定')) return 'unbound';
  if (text.includes('已绑定')) return 'bound';
  return 'unknown';
}

export function iconKey(image) {
  if (/^\d+$/.test(String(image ?? ''))) return String(image);
  // 与官方 getItemIcon 一致：资源路径最后一段去扩展名，对应 Item_ 类名。
  const match = String(image ?? '').match(/(?:^|\/)item\/(?:[^/]+\/)*([\w-]+)\.[\w]+$/i);
  return match?.[1] ?? null;
}
