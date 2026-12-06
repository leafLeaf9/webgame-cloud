export function iconKey(image) {
  if (/^\d+$/.test(String(image ?? ''))) return String(image);
  // 与官方 getItemIcon 一致：资源路径最后一段去扩展名，对应 Item_ 类名。
  const match = String(image ?? '').match(/(?:^|\/)item\/(?:[^/]+\/)*([\w-]+)\.[\w]+$/i);
  return match?.[1] ?? null;
}
