/** 游戏协议采用大端数值；字符串长度是 UTF-8 字节数，而不是中文字数。 */
export class Reader {
  constructor(buffer) {
    this.buffer = buffer;
    this.offset = 0;
  }
  get remaining() {
    return this.buffer.length - this.offset;
  }
  take(size) {
    if (!Number.isInteger(size) || size < 0 || size > this.remaining)
      throw new Error('消息字段超出数据边界');
    const value = this.buffer.subarray(this.offset, this.offset + size);
    this.offset += size;
    return value;
  }
  u16() {
    return this.take(2).readUInt16BE();
  }
  i16() {
    return this.take(2).readInt16BE();
  }
  i32() {
    return this.take(4).readInt32BE();
  }
  u32() {
    return this.take(4).readUInt32BE();
  }
  string() {
    return this.take(this.u16()).toString('utf8');
  }
  end() {
    if (this.remaining) throw new Error(`消息还有 ${this.remaining} 字节未解析`);
  }
}

export class Writer {
  parts = [];
  i16(value) {
    const b = Buffer.alloc(2);
    b.writeInt16BE(value);
    this.parts.push(b);
    return this;
  }
  u16(value) {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(value);
    this.parts.push(b);
    return this;
  }
  i32(value) {
    const b = Buffer.alloc(4);
    b.writeInt32BE(value | 0);
    this.parts.push(b);
    return this;
  }
  u32(value) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(value >>> 0);
    this.parts.push(b);
    return this;
  }
  string(value) {
    const b = Buffer.from(String(value), 'utf8');
    if (b.length > 32767) throw new Error('字符串过长');
    this.u16(b.length);
    this.parts.push(b);
    return this;
  }
  bytes(value) {
    this.parts.push(value);
    return this;
  }
  build() {
    return Buffer.concat(this.parts);
  }
}

export function encodeFrame(command, payload = Buffer.alloc(0), sequence) {
  const numbered = command >= 20 && command < 2000;
  const size = 4 + payload.length + (numbered ? 4 : 0);
  if (size > 65535) throw new Error('消息长度超过协议上限');
  const w = new Writer().u16(size).u16(command).bytes(payload);
  if (numbered) w.i32(sequence ?? 1);
  return w.build();
}

/** TCP 可能拆包或粘包；必须累计到整条消息再解析，不能直接按 data 事件切分。 */
export class FrameDecoder {
  buffer = Buffer.alloc(0);
  push(chunk) {
    const buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    const frames = [];
    let offset = 0;
    while (offset + 2 <= buffer.length) {
      const length = buffer.readUInt16BE(offset);
      if (length < 4) throw new Error('无效的游戏消息长度');
      if (offset + length > buffer.length) break;
      frames.push({
        command: buffer.readUInt16BE(offset + 2),
        payload: buffer.subarray(offset + 4, offset + length),
      });
      offset += length;
    }
    // 只复制尾部，避免小尾包长时间引用整个大背包缓冲区。
    this.buffer = Buffer.from(buffer.subarray(offset));
    return frames;
  }
}
