import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import { makeServiceServer } from '../service/serve.mjs';

async function startService() {
  const server = await makeServiceServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    async close() {
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    },
  };
}

async function get(base, path) {
  const reply = await fetch(`${base}${path}`);
  return { status: reply.status, body: await reply.json() };
}

async function post(base, path, body) {
  const reply = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: reply.status, body: await reply.json() };
}

test('角色视图与交班总览', async () => {
  const svc = await startService();
  try {
    // 公众：当前开放的点和可代服务区，不含器材序列号。
    const pub = await get(svc.base, '/views/public');
    assert.equal(pub.status, 200);
    assert.deepEqual(pub.body.open_points.map((p) => p.id), ['B']);
    assert.deepEqual(pub.body.substitute_areas, [{
      area: 'GateSouth', by: 'B', owner: 'Unit9', until: '2026-12-08T12:00:00+08:00',
    }]);
    assert.deepEqual(pub.body.unavailable_areas, [{ area: 'GateWest', reason: 'alternative_capacity_exceeded' }]);
    assert.ok(!JSON.stringify(pub.body).includes('"E1"'));

    // 承办人：只查训练场领借安排，看不到公众点缺口。
    const org = await get(svc.base, '/views/organizer');
    assert.equal(org.status, 200);
    assert.equal(org.body.requests[0].id, 'P1');
    assert.equal(org.body.requests[0].state, 'intention');
    assert.deepEqual(org.body.requests[0].assigned, ['E1']);
    assert.equal(org.body.loans.length, 1);
    assert.ok(!('shortfalls' in org.body) && !('gaps' in org.body));

    // 校务值班：从一条缺件查到实物去向、待补处置与可恢复条件。
    const duty = await get(svc.base, '/views/duty/shortfalls');
    assert.equal(duty.status, 200);
    assert.equal(duty.body.shortfalls.length, 1);
    const gap = duty.body.shortfalls[0];
    assert.equal(gap.station, 'D');
    assert.equal(gap.model, 'BOX-A');
    assert.equal(gap.missing, 1);
    assert.equal(gap.trace.length, 5); // 同型号每件的实物去向
    assert.equal(gap.trace.find((t) => t.id === 'E5').disposition, 'inspection_station');
    assert.equal(gap.trace.find((t) => t.id === 'E1').committed.to, 'C');
    assert.ok(gap.pending.some((p) => p.asset === 'E1' && p.disposition === 'replenish'));
    assert.deepEqual(gap.recovery.needed, { model: 'BOX-A', count: 1 });
    assert.equal(gap.recovery.confirm.service_note, 'reopen_confirmed');
    assert.equal(gap.recovery.confirm.roster, 'D3');
    assert.equal(gap.recovery.covers[0].watch_until, '2026-12-08T12:00:00+08:00');

    // 交班总览：同一处查哪一站仍能提供保障。
    const handover = await get(svc.base, '/handover');
    assert.equal(handover.status, 200);
    const byId = Object.fromEntries(handover.body.stations.map((s) => [s.id, s]));
    assert.equal(byId.B.provides_coverage, true);
    assert.equal(byId.A.provides_coverage, false);
    assert.equal(byId.A.status, 'reopen_pending');
    assert.equal(byId.D.status, 'suspended');
    assert.equal(byId.C.provides_coverage, false);
    assert.equal(handover.body.covers.length, 2);
    assert.deepEqual(handover.body.pending_confirmations, [{ id: 'A', since: '2026-12-08T10:12:00+08:00' }]);
    assert.equal(handover.body.in_transit.length, 1);

    // 点位实际使用记录。
    const history = await get(svc.base, '/views/duty/history?station=A');
    assert.equal(history.status, 200);
    assert.ok(history.body.events.some((e) => e.kind === 'receipt' && e.record.id === 'R2'));
    assert.ok(history.body.events.some((e) => e.kind === 'inspection' && e.record.id === 'I1'));
    assert.ok(history.body.events.some((e) => e.kind === 'transfer' && e.record.id === 'H3'));
    assert.equal((await get(svc.base, '/views/duty/history?station=Z')).status, 404);

    // 已收到的事实可回查；未知路径与方法的响应。
    assert.equal((await get(svc.base, '/records/transfers')).body.length, 3);
    assert.equal((await get(svc.base, '/nope')).status, 404);
    assert.equal((await post(svc.base, '/views/public', {})).status, 405);
    assert.equal((await get(svc.base, '/views/public?at=abc')).status, 400);
  } finally {
    await svc.close();
  }
});

test('借还手续追加与校验', async () => {
  const svc = await startService();
  try {
    // 同一序列号不能同时承诺给两边。
    const first = await post(svc.base, '/records/transfers', {
      handoff: 'F7', asset: 'E2', from: 'A', to: 'D', state: 'expected',
      fact_at: '2026-12-08T10:20:00+08:00',
    });
    assert.equal(first.status, 201);
    const conflict = await post(svc.base, '/records/transfers', {
      handoff: 'F8', asset: 'E2', from: 'A', to: 'C', state: 'expected',
      fact_at: '2026-12-08T10:21:00+08:00',
    });
    assert.equal(conflict.status, 409);

    // 补配结论上报后器材恢复可用；结论按各单位上报原样记录。
    const restock = await post(svc.base, '/records/inspection', {
      asset: 'E1', station: 'A', condition: 'ok', inspected_at: '2026-12-08T10:25:00+08:00',
    });
    assert.equal(restock.status, 201);
    assert.equal(restock.body.effects.disposition.state, 'serviceable');

    // 校验按事实时点：补配之前的发出仍然不允许。
    const tooEarly = await post(svc.base, '/records/transfers', {
      handoff: 'F2', asset: 'E1', from: 'A', to: 'C', state: 'dispatched',
      fact_at: '2026-12-08T10:15:00+08:00',
    });
    assert.equal(tooEarly.status, 409);

    // 备件已到位、器材已补配：发出与收货，保管人随之改变。
    const dispatched = await post(svc.base, '/records/transfers', {
      handoff: 'F2', asset: 'E1', from: 'A', to: 'C', state: 'dispatched',
      fact_at: '2026-12-08T10:30:00+08:00',
    });
    assert.equal(dispatched.status, 201);
    assert.equal(dispatched.body.effects.custody.holder, 'A'); // 在途不改保管人
    const wrongTo = await post(svc.base, '/records/transfers', {
      handoff: 'F2', asset: 'E1', from: 'A', to: 'D', state: 'received',
      fact_at: '2026-12-08T10:40:00+08:00',
    });
    assert.equal(wrongTo.status, 409);
    const received = await post(svc.base, '/records/transfers', {
      handoff: 'F2', asset: 'E1', from: 'A', to: 'C', state: 'received',
      fact_at: '2026-12-08T10:45:00+08:00',
    });
    assert.equal(received.status, 201);
    assert.equal(received.body.effects.custody.holder, 'C');

    // 训练件借还只认移交事实：申领随即履行。
    const org = await get(svc.base, '/views/organizer');
    assert.equal(org.body.requests[0].state, 'fulfilled');
    assert.equal(org.body.loans.length, 0);

    // 公众点恢复挂牌需要另一份确认：针对实际可用配置和自己的班次。
    const badConfirm = await post(svc.base, '/records/duty_receipts', {
      station: 'A', roster: 'D1', equipment: 'E2',
      service_note: 'reopen_confirmed', fact_at: '2026-12-08T10:50:00+08:00',
    });
    assert.equal(badConfirm.status, 409);
    const confirm = await post(svc.base, '/records/duty_receipts', {
      station: 'A', roster: 'D1', equipment: 'E2,E4',
      service_note: 'reopen_confirmed', fact_at: '2026-12-08T11:00:00+08:00',
    });
    assert.equal(confirm.status, 201);
    assert.equal(confirm.body.effects.listed, true);
    const again = await post(svc.base, '/records/duty_receipts', {
      station: 'A', roster: 'D1', equipment: 'E2,E4',
      service_note: 'reopen_confirmed', fact_at: '2026-12-08T11:05:00+08:00',
    });
    assert.equal(again.status, 409); // 没有待复岗的暂停

    // A 复岗后公众视图更新，替点只剩 GateSouth 一处需求。
    const pub = await get(svc.base, '/views/public');
    assert.deepEqual(pub.body.open_points.map((p) => p.id).sort(), ['A', 'B']);
    assert.deepEqual(pub.body.substitute_areas.map((a) => a.area), ['GateSouth']);
    assert.equal(pub.body.unavailable_areas.length, 0);

    // 取消原服务承诺：回执里给出何时能解除替点值守。
    const cancel = await post(svc.base, '/records/duty_receipts', {
      station: 'D', roster: 'D3', equipment: 'E5',
      service_note: 'commitment_cancelled', fact_at: '2026-12-08T11:30:00+08:00',
    });
    assert.equal(cancel.status, 201);
    assert.equal(cancel.body.effects.station_status, 'commitment_cancelled');
    const cover = cancel.body.effects.covers.find((c) => c.area === 'GateSouth');
    assert.equal(cover.watch_until, '2026-12-08T12:00:00+08:00');
    assert.equal(cover.alternative_owner, 'Unit9');

    // 使用记录保留，历史查询不被后来的账面事实倒填。
    const history = await get(svc.base, '/views/duty/history?station=D');
    const notes = history.body.events.filter((e) => e.kind === 'receipt').map((e) => e.record.service_note);
    assert.deepEqual(notes, ['suspended', 'commitment_cancelled']);
    const early = await get(svc.base, `/handover?at=${encodeURIComponent('2026-12-08T09:30:00+08:00')}`);
    const byId = Object.fromEntries(early.body.stations.map((s) => [s.id, s]));
    assert.equal(byId.A.listed, true);
    assert.equal(byId.D.listed, true);
    assert.equal(early.body.covers.length, 0);

    // 追加的事实进入记录表，编号自动生成。
    const records = await get(svc.base, '/records/transfers');
    assert.equal(records.body.length, 3 + 3);
    assert.ok(records.body.every((r) => typeof r.id === 'string'));
  } finally {
    await svc.close();
  }
});
