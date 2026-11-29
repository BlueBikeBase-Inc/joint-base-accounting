import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { adapt } from "./support.mjs";
import { execute } from "../packages/workflows/src/index.ts";
const { file, actor, op, target, body, key, barrier } = workerData;
const raw = new DatabaseSync(file);
raw.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000");
const state = new Int32Array(barrier),
  db = adapt(raw),
  commit = db.commit;
db.commit = async (plan) => {
  if (plan.some((s) => s.sql.startsWith("INSERT INTO idempotency"))) {
    Atomics.add(state, 0, 1);
    Atomics.notify(state, 0);
    while (Atomics.load(state, 0) < 2) {
      if (Atomics.wait(state, 0, 1, 5000) === "timed-out")
        throw Error("barrier timeout");
    }
  }
  return commit(plan);
};
try {
  parentPort.postMessage({
    result: await execute(db, actor, op, target, body, key, "race"),
  });
} catch (e) {
  parentPort.postMessage({ error: e.message });
} finally {
  raw.close();
}
