import { plainText } from './parsers.js';

/** 状态来自官方描述；先匹配“未绑定”，避免被“绑定”子串误判。 */
export function bindingState(item) {
  const text = plainText(`${item.description ?? ''}\n${item.prop ?? ''}`);
  const status = text.match(/【状态】\s*([^\n【]+)/)?.[1] ?? text;
  if (/未绑定|非绑定/.test(status)) return 'unbound';
  if (/已绑定|绑定状态|^\s*绑定\s*$/.test(status)) return 'bound';
  return 'unknown';
}

export function iconKey(image) {
  if (/^\d+$/.test(String(image ?? ''))) return String(image);
  // 与官方 getItemIcon 一致：资源路径最后一段去扩展名，对应 Item_ 类名。
  const match = String(image ?? '').match(/(?:^|\/)item\/(?:[^/]+\/)*([\w-]+)\.[\w]+$/i);
  return match?.[1] ?? null;
}
