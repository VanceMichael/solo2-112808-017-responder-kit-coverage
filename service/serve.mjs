import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

import { createStore, loadSeed, FACT_TABLES } from './feeds.mjs';
import {
  buildLedger,
  handoverView,
  historyView,
  organizerView,
  publicView,
  shortfallsView,
  validateInspection,
  validateReceipt,
  validateRequest,
  validateTransfer,
} from './ledger.mjs';

const VALIDATORS = {
  transfers: validateTransfer,
  inspection: validateInspection,
  duty_receipts: validateReceipt,
  open_requests: validateRequest,
};
const ID_PREFIX = { transfers: 'H', inspection: 'I', duty_receipts: 'R', open_requests: 'P' };

const ROUTES = [
  'GET /handover?at= 交班总览：哪一站仍能提供保障、替点值守与解除时间、在途意向、待复岗确认',
  'GET /views/public?at= 公众：当前开放的点和可代服务区',
  'GET /views/organizer?at= 开放日承办人：训练场领借安排',
  'GET /views/duty/shortfalls?at= 校务值班：缺件的实物去向、待补处置与可恢复条件',
  'GET /views/duty/history?station=&at= 校务值班：点位实际使用记录',
  'GET /records/{表名} 已收到的全部事实（演练资料 + 追加）',
  'POST /records/{transfers|inspection|duty_receipts|open_requests} 追加一条事实',
];

function defaultAt(feeds) {
  let max = 0;
  for (const r of feeds.transfers) max = Math.max(max, Date.parse(r.fact_at));
  for (const r of feeds.inspection) max = Math.max(max, Date.parse(r.inspected_at));
  for (const r of feeds.duty_receipts) max = Math.max(max, Date.parse(r.fact_at));
  return max > 0 ? new Date(max).toISOString() : new Date().toISOString();
}

function nextId(feeds, table) {
  const prefix = ID_PREFIX[table];
  let max = 0;
  for (const row of feeds[table]) {
    const match = /^([A-Za-z]+)(\d+)$/.exec(row.id);
    if (match && match[1] === prefix) max = Math.max(max, Number(match[2]));
  }
  return `${prefix}${max + 1}`;
}

// 追加成功后的即时回执：保管人变化、器材处置、点位状态与替点解除值守时间等。
function effectsFor(feeds, table, row) {
  const at = row.fact_at ?? row.inspected_at ?? row.from;
  const ledger = buildLedger(feeds, at);
  if (table === 'transfers') {
    return { custody: { asset: row.asset, holder: ledger.core.custody.get(row.asset) } };
  }
  if (table === 'inspection') {
    const d = ledger.core.disposition.get(row.asset);
    return { disposition: { asset: row.asset, state: d.state, reason: d.reason } };
  }
  if (table === 'duty_receipts') {
    const s = ledger.stations.get(row.station);
    return {
      station_status: s.status,
      listed: s.listed,
      covers: ledger.covers.filter((c) => c.station === row.station || c.alternative === row.station),
    };
  }
  if (table === 'open_requests') {
    return { request: ledger.requests.find((r) => r.id === row.id) ?? null };
  }
  return {};
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error('请求体过大'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

export async function makeServiceServer(options = {}) {
  const seed = await loadSeed(options);
  const store = createStore(seed);

  const send = (response, status, body) => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
  };

  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      const path = url.pathname;
      const feeds = store.feeds();
      const atParam = url.searchParams.get('at');
      if (atParam !== null && Number.isNaN(Date.parse(atParam))) {
        send(response, 400, { error: 'at 时点无法解析' });
        return;
      }
      const at = atParam ?? defaultAt(feeds);

      if (request.method === 'GET') {
        if (path === '/') return send(response, 200, { routes: ROUTES });
        if (path === '/handover') return send(response, 200, handoverView(buildLedger(feeds, at)));
        if (path === '/views/public') return send(response, 200, publicView(buildLedger(feeds, at)));
        if (path === '/views/organizer') return send(response, 200, organizerView(buildLedger(feeds, at)));
        if (path === '/views/duty/shortfalls') return send(response, 200, shortfallsView(buildLedger(feeds, at)));
        if (path === '/views/duty/history') {
          const station = url.searchParams.get('station');
          if (!station) return send(response, 400, { error: '缺少 station 参数' });
          const view = historyView(buildLedger(feeds, at), station);
          if (view === null) return send(response, 404, { error: '未登记的点位' });
          return send(response, 200, view);
        }
        if (path === '/records') return send(response, 200, FACT_TABLES);
        if (path.startsWith('/records/')) {
          const table = path.slice('/records/'.length);
          if (!FACT_TABLES.includes(table)) return send(response, 404, { error: '未登记的记录表' });
          return send(response, 200, feeds[table]);
        }
        return send(response, 404, { error: '未登记的路径' });
      }

      if (request.method === 'POST') {
        if (!path.startsWith('/records/')) {
          return send(response, 405, { error: '查询路径只接受读取，手续请追加到 /records/{表名}' });
        }
        const table = path.slice('/records/'.length);
        const validate = VALIDATORS[table];
        if (!validate) return send(response, 404, { error: '未登记的记录表' });
        let body;
        try {
          body = JSON.parse(await readBody(request));
        } catch {
          return send(response, 400, { error: '请求体不是有效 JSON' });
        }
        const row = { ...body, id: body.id ?? nextId(feeds, table) };
        const verdict = validate(feeds, row);
        if (!verdict.ok) return send(response, verdict.status, { error: verdict.error });
        store.append(table, row);
        return send(response, 201, { recorded: row, effects: effectsFor(store.feeds(), table, row) });
      }

      return send(response, 405, { error: '只接受 GET/POST' });
    } catch (error) {
      return send(response, 500, { error: String(error?.message ?? error) });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8050);
  const server = await makeServiceServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`借还手续与保障查询服务 http://127.0.0.1:${server.address().port}/handover`);
  });
}
