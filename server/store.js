import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** SQLite 保存任务与本机配置；账号库由 Settings 加密，token 与原始网络包不落盘。 */
export class Store {
  constructor(directory) {
    mkdirSync(directory, { recursive: true });
    this.db = new DatabaseSync(join(directory, 'tianshu.db'));
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS mail_orders (
        id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        status TEXT NOT NULL, payload TEXT NOT NULL, detail TEXT NOT NULL
      );`);
    // 进程中断时无法证明邮件是否提交成功，保留待核对状态，绝不自动重放。
    this.db
      .prepare(
        "UPDATE mail_orders SET status='uncertain', detail='程序重启前任务未结束，请先核对发件结果' WHERE status IN ('preparing','sending')",
      )
      .run();
  }
  save(order) {
    this.db
      .prepare(
        `INSERT INTO mail_orders VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,status=excluded.status,payload=excluded.payload,detail=excluded.detail`,
      )
      .run(
        order.id,
        order.createdAt,
        order.updatedAt,
        order.status,
        JSON.stringify(order.payload),
        order.detail,
      );
  }
  list() {
    return this.db
      .prepare('SELECT * FROM mail_orders ORDER BY created_at DESC LIMIT 100')
      .all()
      .map((row) => ({
        id: row.id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        status: row.status,
        payload: JSON.parse(row.payload),
        detail: row.detail,
      }));
  }
  unresolved() {
    return (
      this.db
        .prepare(
          "SELECT COUNT(*) AS n FROM mail_orders WHERE status IN ('uncertain','preparing','sending')",
        )
        .get().n > 0
    );
  }
  close() {
    this.db.close();
  }
}
