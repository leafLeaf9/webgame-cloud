// 官方客户端以文存储，三位一组显示为锭、两、文。
export function money(raw) {
  const value = Number(raw);
  return [Math.floor(value / 1000000), Math.floor(value / 1000) % 1000, value % 1000]
    .map((n, i) => n ? n + '锭两文'[i] : '').join('') || '0文';
}
