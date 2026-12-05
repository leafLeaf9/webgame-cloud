/** 将官方图标库转换为 PNG；只解析位图和符号表，不执行任何 SWF 脚本。 */
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { inflateSync, deflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';

const source = process.argv[2];
if (!source)
  throw new Error(
    '用法：node scripts/import-icons.js <包含 ItemIcon0.swf / ItemIcon1.swf 的目录> [输出目录]',
  );
const output = path.resolve(process.argv[3] || 'data/icons');
await mkdir(output, { recursive: true });

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const value of bytes) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([size, name, data, crc]);
}
function png(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++)
    rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function bitmap(code, data, tables) {
  if ([6, 21, 35].includes(code)) {
    const offset = code === 35 ? data.readUInt32LE(2) : data.length - 2;
    let bytes = data.subarray(code === 35 ? 6 : 2, code === 35 ? 6 + offset : data.length);
    if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return bytes;
    if (code === 6 && bytes.subarray(0, 2).toString('hex') !== 'ffd8')
      bytes = Buffer.concat([tables, bytes]);
    // 旧 Flash JPEG 可能在数据开头或表连接处插入 EOI/SOI 分界。
    bytes = Buffer.from(bytes.toString('hex').replaceAll('ffd9ffd8', ''), 'hex');
    const image = jpeg.decode(bytes, {
      useTArray: true,
      maxResolutionInMP: 1,
      maxMemoryUsageInMB: 32,
    });
    const rgba = Buffer.from(image.data);
    if (code === 35) {
      const alpha = inflateSync(data.subarray(6 + offset), {
        maxOutputLength: image.width * image.height,
      });
      if (alpha.length !== image.width * image.height) throw new Error('JPEG 透明通道长度异常');
      for (let i = 0; i < alpha.length; i++) rgba[i * 4 + 3] = alpha[i];
    }
    return png(image.width, image.height, rgba);
  }
  const format = data[2];
  const width = data.readUInt16LE(3);
  const height = data.readUInt16LE(5);
  if (!width || !height || width * height > 1000000) throw new Error('图标尺寸异常');
  const paletteSize = format === 3 ? data[7] + 1 : 0;
  const raw = inflateSync(data.subarray(format === 3 ? 8 : 7), { maxOutputLength: 5000000 });
  const rgba = Buffer.alloc(width * height * 4);
  const alpha = code === 36;
  if (![3, 5].includes(format)) throw new Error(`暂不支持的位图格式 ${format}`);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const to = (y * width + x) * 4;
      let r, g, b, a;
      if (format === 3) {
        const stride = Math.ceil(width / 4) * 4;
        const channels = alpha ? 4 : 3;
        const at = raw[paletteSize * channels + y * stride + x] * channels;
        [r, g, b] = raw.subarray(at, at + 3);
        a = alpha ? raw[at + 3] : 255;
      } else {
        const at = (y * width + x) * 4;
        a = alpha ? raw[at] : 255;
        r = raw[at + 1];
        g = raw[at + 2];
        b = raw[at + 3];
      }
      // Lossless2 是预乘透明色，PNG 需要恢复为独立 RGB 通道。
      rgba[to] = a ? Math.min(255, Math.round((r * 255) / a)) : 0;
      rgba[to + 1] = a ? Math.min(255, Math.round((g * 255) / a)) : 0;
      rgba[to + 2] = a ? Math.min(255, Math.round((b * 255) / a)) : 0;
      rgba[to + 3] = a;
    }
  return png(width, height, rgba);
}

const manifest = {};
let exported = 0;
for (const name of ['ItemIcon0.swf', 'ItemIcon1.swf']) {
  let bytes = await readFile(path.join(source, name));
  if (bytes.subarray(0, 3).toString() === 'CWS')
    bytes = Buffer.concat([
      bytes.subarray(0, 8),
      inflateSync(bytes.subarray(8), { maxOutputLength: 32 * 1024 * 1024 }),
    ]);
  if (
    !['FWS', 'CWS'].includes(bytes.subarray(0, 3).toString()) ||
    bytes.length !== bytes.readUInt32LE(4)
  )
    throw new Error('无效的 SWF 图标库');
  let at = 8 + Math.ceil((5 + (bytes[8] >> 3) * 4) / 8) + 4;
  const images = new Map();
  const symbols = [];
  let tables = Buffer.alloc(0);
  while (at + 2 <= bytes.length) {
    const header = bytes.readUInt16LE(at);
    at += 2;
    const code = header >> 6;
    let length = header & 63;
    if (length === 63) {
      length = bytes.readUInt32LE(at);
      at += 4;
    }
    if (at + length > bytes.length) throw new Error('SWF 标签越界');
    const data = bytes.subarray(at, at + length);
    at += length;
    if (code === 8) tables = data;
    if ([6, 20, 21, 35, 36].includes(code)) images.set(data.readUInt16LE(), { code, data });
    if (code === 76) {
      let p = 2;
      for (let i = 0; i < data.readUInt16LE(); i++) {
        const id = data.readUInt16LE(p);
        p += 2;
        const end = data.indexOf(0, p);
        if (end < 0) throw new Error('符号名没有结束标记');
        symbols.push({ id, name: data.subarray(p, end).toString() });
        p = end + 1;
      }
    }
  }
  for (const symbol of symbols) {
    const key = symbol.name.match(/^Item_([\w-]+)$/)?.[1];
    const image = images.get(symbol.id);
    if (!key || !image) continue;
    const filename = `${name.slice(0, -4)}-${key}.png`;
    await writeFile(path.join(output, filename), bitmap(image.code, image.data, tables));
    // 第二图库只补充第一图库没有的键，与官方两级查找顺序一致。
    manifest[key] ??= filename;
    exported++;
  }
}
await writeFile(path.join(output, 'manifest.tmp'), JSON.stringify(manifest));
await rename(path.join(output, 'manifest.tmp'), path.join(output, 'manifest.json'));
console.log(`已转换 ${exported} 个官方图标，索引 ${Object.keys(manifest).length} 项：${output}`);
