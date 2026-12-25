/**
 * Node SQLite 版 D1 兼容层：把 Cloudflare D1Database 的 prepare/bind/all/first/run/batch 语义映射到 node:sqlite。
 *
 * 约束：业务代码仍按 D1 API 使用 `env.DB`，Worker 部署路径完全不受影响；
 * 本地 SQLite 开启 WAL 与 busy_timeout，支持多进程并发读写同一个数据库文件。
 */
import { DatabaseSync, type StatementSync } from 'node:sqlite';

/** node:sqlite 允许的绑定值（为避免引入 DOM/Workers 冲突类型，这里只列实际会用到的联合） */
type SqliteBindValue = null | number | bigint | string | Uint8Array;

export interface SqliteD1Meta {
  duration: number;
  size_after: number;
  rows_read: number;
  rows_written: number;
  last_row_id: number;
  changed_db: boolean;
  changes: number;
}

export interface SqliteD1Result<T = Record<string, unknown>> {
  success: true;
  results: T[];
  meta: SqliteD1Meta;
}

/** 返回 SELECT / WITH / PRAGMA / EXPLAIN 或带 RETURNING 的语句结果行；其余按写语句执行 */
function returnsRows(sql: string): boolean {
  if (/^\s*(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(sql)) return true;
  return /\bRETURNING\b/i.test(sql);
}

/** node:sqlite 默认返回 null 原型对象，转成普通对象避免与 D1 行为产生细微差异 */
function toPlainRow(row: Record<string, unknown>): Record<string, unknown> {
  return { ...row };
}

function toBindValue(value: unknown): SqliteBindValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
    return value;
  }
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return String(value);
}

function makeMeta(changes: number, lastRowId: number, durationMs: number): SqliteD1Meta {
  return {
    duration: durationMs,
    size_after: 0,
    rows_read: 0,
    rows_written: changes,
    last_row_id: lastRowId,
    changed_db: changes > 0,
    changes,
  };
}

/** 一条已绑定参数的 SQL 语句，生命周期与 D1PreparedStatement 对齐 */
export class SqliteD1PreparedStatement<T = Record<string, unknown>> {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    private readonly bindings: SqliteBindValue[] = [],
  ) {}

  /** 返回绑定了新参数的副本，原对象保持不变（与 D1 语义一致） */
  bind(...values: unknown[]): SqliteD1PreparedStatement<T> {
    return new SqliteD1PreparedStatement<T>(this.db, this.sql, values.map(toBindValue));
  }

  private compile(): StatementSync {
    return this.db.prepare(this.sql);
  }

  async first<R = T>(colName?: string): Promise<R | null> {
    const row = this.compile().get(...this.bindings) as Record<string, unknown> | undefined;
    if (!row) return null;
    const plain = toPlainRow(row);
    if (colName) return (plain[colName] ?? null) as R | null;
    return plain as R;
  }

  async all<R = T>(): Promise<SqliteD1Result<R>> {
    const started = performance.now();
    const rows = this.compile().all(...this.bindings).map((row) =>
      toPlainRow(row as Record<string, unknown>),
    );
    return {
      success: true,
      results: rows as unknown as R[],
      meta: makeMeta(0, 0, performance.now() - started),
    };
  }

  async run<R = Record<string, unknown>>(): Promise<SqliteD1Result<R>> {
    const started = performance.now();
    // PRAGMA 语句通过 run() 调用时需要读取结果行才能真正执行（如 PRAGMA optimize）
    if (/^\s*PRAGMA\b/i.test(this.sql)) {
      this.compile().all(...this.bindings);
      return { success: true, results: [], meta: makeMeta(0, 0, performance.now() - started) };
    }
    const result = this.compile().run(...this.bindings);
    const changes = Number(result.changes ?? 0);
    const lastRowId = Number(result.lastInsertRowid ?? 0);
    return {
      success: true,
      results: [],
      meta: makeMeta(changes, lastRowId, performance.now() - started),
    };
  }

  async raw<R = unknown[]>(options?: { columnNames?: boolean }): Promise<R[]> {
    const rows = this.compile().all(...this.bindings) as Record<string, unknown>[];
    if (options?.columnNames) {
      const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
      return [columns, ...rows.map((row) => columns.map((name) => row[name]))] as unknown as R[];
    }
    return rows.map((row) => Object.values(row)) as unknown as R[];
  }

  /** 供 batch 使用：同步执行并返回 D1Result，避免事务中穿插 await */
  executeForBatchSync(): SqliteD1Result<unknown> {
    const started = performance.now();
    if (returnsRows(this.sql)) {
      const rows = this.compile().all(...this.bindings).map((row) =>
        toPlainRow(row as Record<string, unknown>),
      );
      return { success: true, results: rows, meta: makeMeta(0, 0, performance.now() - started) };
    }
    const result = this.compile().run(...this.bindings);
    const changes = Number(result.changes ?? 0);
    return {
      success: true,
      results: [],
      meta: makeMeta(changes, Number(result.lastInsertRowid ?? 0), performance.now() - started),
    };
  }
}

/**
 * D1Database 的本地 SQLite 实现。
 * 使用单连接同步执行，所有调用包成 Promise 以匹配 D1 异步签名；
 * batch 用 BEGIN IMMEDIATE 保证原子性，与 D1 batch 的事务语义一致。
 */
export class SqliteD1Database {
  readonly path: string;
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(filePath: string) {
    this.path = filePath;
    this.db = new DatabaseSync(filePath);
    // WAL 允许读写并发；busy_timeout 让多进程/多连接在写锁竞争时等待而非直接报错
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA foreign_keys = ON');
  }

  prepare(sql: string): SqliteD1PreparedStatement {
    return new SqliteD1PreparedStatement(this.db, sql);
  }

  async batch(statements: SqliteD1PreparedStatement[]): Promise<SqliteD1Result<unknown>[]> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const results = statements.map((statement) => statement.executeForBatchSync());
      this.db.exec('COMMIT');
      return results;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // 已自动回滚时忽略
      }
      throw err;
    }
  }

  async exec(query: string): Promise<{ count: number; duration: number }> {
    const started = performance.now();
    this.db.exec(query);
    return { count: 1, duration: performance.now() - started };
  }

  /** 当前连接是否可用；供健康检查/单测使用 */
  ping(): boolean {
    if (this.closed) return false;
    const row = this.db.prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined;
    return row?.ok === 1;
  }

  /** 关闭连接；仅在进程优雅退出时调用 */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
