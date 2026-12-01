import { readFile } from 'node:fs/promises';

// 各单位上报事实的记录表：运行中只增不改，重启后回到演练资料。
export const FACT_TABLES = ['transfers', 'inspection', 'duty_receipts', 'open_requests'];

const DEFAULT_SAMPLES = new URL('../samples/', import.meta.url);

// 读取演练资料：默认从本仓库 samples 目录取；设 SOURCE_BASE 则改从资料服务读取。
export async function loadSeed({ sourceBase = process.env.SOURCE_BASE ?? null, samplesDir = DEFAULT_SAMPLES } = {}) {
  if (sourceBase) {
    const base = sourceBase.replace(/\/+$/, '');
    const index = await (await fetch(`${base}/feeds`)).json();
    const entries = await Promise.all(
      index.map(async (name) => [name, await (await fetch(`${base}/feeds/${name}`)).json()])
    );
    return Object.fromEntries(entries);
  }
  const index = JSON.parse(await readFile(new URL('index.json', samplesDir), 'utf8'));
  const entries = await Promise.all(
    index.map(async (name) => [name, JSON.parse(await readFile(new URL(`${name}.json`, samplesDir), 'utf8'))])
  );
  return Object.fromEntries(entries);
}

// 演练资料 + 运行中追加的事实。追加只进不退，历史查询按事实时点重放。
export function createStore(seed) {
  const appended = Object.fromEntries(FACT_TABLES.map((table) => [table, []]));
  return {
    feeds() {
      const merged = { ...seed };
      for (const table of FACT_TABLES) merged[table] = [...seed[table], ...appended[table]];
      return merged;
    },
    append(table, row) {
      if (!FACT_TABLES.includes(table)) throw new Error(`未登记的记录表：${table}`);
      appended[table].push(row);
    },
  };
}
