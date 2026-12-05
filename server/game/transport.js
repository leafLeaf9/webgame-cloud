import net from 'node:net';
import { EventEmitter } from 'node:events';
import { FrameDecoder, encodeFrame } from './codec.js';

export class Transport extends EventEmitter {
  socket = null;
  sequence = 0;
  closed = false;
  connected = false;
  async connect(ip, ports) {
    let last;
    for (const port of String(ports).split(',').map(Number)) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
      if (this.closed) throw new Error('连接已取消');
      try {
        await this.open(ip, port);
        this.connected = true;
        this.emit('connected', { ip, port });
        return { ip, port };
      } catch (error) {
        last = error;
        if (this.closed) throw error;
      }
    }
    throw new Error(`连接失败：${last?.message ?? '无可用端口'}`);
  }
  open(ip, port) {
    return new Promise((resolve, reject) => {
      const decoder = new FrameDecoder();
      const socket = new net.Socket();
      this.socket = socket;
      let established = false;
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 30000);
      socket.setTimeout(10000);
      socket.once('connect', () => {
        established = true;
        socket.setTimeout(0);
        resolve();
      });
      socket.on('timeout', () => socket.destroy(new Error('TCP 连接超时')));
      socket.on('error', (error) => {
        if (!established) reject(error);
        else this.emit('fault', error);
      });
      socket.on('close', () => {
        if (!established) reject(new Error('连接提前关闭'));
        else {
          this.connected = false;
          this.emit('closed');
        }
      });
      socket.on('data', (chunk) => {
        try {
          for (const frame of decoder.push(chunk)) this.emit('frame', frame);
        } catch (error) {
          this.emit('fault', error);
          socket.destroy();
        }
      });
      socket.connect(port, ip);
    });
  }
  send(command, payload) {
    if (!this.socket || this.socket.destroyed || !this.connected)
      throw new Error('游戏连接尚未建立');
    if (command >= 20 && command < 2000)
      this.sequence = this.sequence >= 2147483647 ? 1 : this.sequence + 1;
    this.socket.write(encodeFrame(command, payload, this.sequence));
  }
  close() {
    this.closed = true;
    this.connected = false;
    this.socket?.destroy();
  }
}
