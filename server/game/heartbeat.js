import { Reader, Writer } from './codec.js';

/** 与官方客户端相同的 RC4；仅用于协议内的首次心跳种子，不用于保存密码。 */
export function rc4(input, key) {
  const s = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  let i = 0;
  j = 0;
  return Buffer.from(
    [...input].map((value) => {
      i = (i + 1) & 255;
      j = (j + s[i]) & 255;
      [s[i], s[j]] = [s[j], s[i]];
      return value ^ s[(s[i] + s[j]) & 255];
    }),
  );
}

export function nextAuth(value) {
  const x = (value + 931209513) >>> 0;
  return ((x >>> 3) | ((x & 7) << 29)) >>> 0;
}

export function replyHeartbeat(buffer, previousAuth) {
  const r = new Reader(buffer);
  const id = r.i32();
  const high = r.u32();
  const low = r.u32();
  const rate = r.i32();
  const flag = r.i16();
  const seed = r.string();
  const serverTime = r.string();
  r.end();
  let auth = previousAuth;
  if (flag === 0) {
    if (!/^(?:[\da-f]{2})+$/i.test(seed)) throw new Error('心跳种子编码异常');
    const decoded = rc4(
      Buffer.from(seed, 'hex'),
      Buffer.from('The.tianshu.game.need.your.support'),
    ).toString();
    if (!/^-?\d+$/.test(decoded)) throw new Error('心跳种子解密失败');
    auth = Number(decoded) >>> 0;
  }
  auth = nextAuth(auth);
  return {
    auth,
    id,
    rate,
    serverTime,
    payload: new Writer().i32(id).u32(high).u32(low).u32(auth).build(),
  };
}
