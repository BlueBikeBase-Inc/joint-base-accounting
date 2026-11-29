import type { Bind, Statement, Store } from "../../contracts/src/index.ts";
interface Prepared {
  bind(...args: Bind[]): Prepared;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}
export interface Database {
  prepare(sql: string): Prepared;
  batch(statements: Prepared[]): Promise<unknown>;
}
export function d1(db: Database): Store {
  function prepare(s: Statement) {
    return db.prepare(s.sql).bind(...s.args);
  }
  return {
    one: <T>(s: Statement) => prepare(s).first<T>(),
    all: async <T>(s: Statement) => (await prepare(s).all<T>()).results,
    commit: async (plan) => {
      await db.batch(plan.map(prepare));
    },
  };
}
