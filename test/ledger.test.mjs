import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadSeed } from '../service/feeds.mjs';
import {
  buildCore,
  buildLedger,
  checkConfirmation,
  validateReceipt,
  validateTransfer,
} from '../service/ledger.mjs';

const feeds = await loadSeed();
// 演练资料中最近的事实是 R2（2026-12-08T10:12+08:00）。
const AT = '2026-12-08T10:12:00+08:00';

test('保管人只在接手方确认后改变，未收货的移交保留为意向', () => {
  const core = buildCore(feeds, AT);
  assert.equal(core.custody.get('E2'), 'A'); // F1 已收货
  assert.equal(core.custody.get('E1'), 'A'); // F2 只是意向
  assert.equal(core.openTransfer.get('E1').to, 'C');
  assert.equal(core.openTransfer.get('E1').state, 'expected');
  assert.equal(core.openTransfer.has('E2'), false);
});

test('器材处置：公众使用待补配，超过有效期只能去检查站', () => {
  const core = buildCore(feeds, AT);
  assert.deepEqual(
    [core.disposition.get('E1').state, core.disposition.get('E1').reason],
    ['replenish', 'reported_used']
  );
  assert.deepEqual(
    [core.disposition.get('E3').state, core.disposition.get('E3').reason],
    ['inspection_station', 'check_expired']
  );
  assert.equal(core.disposition.get('E5').state, 'inspection_station'); // 09:35 起过期
  assert.equal(core.disposition.get('E2').state, 'serviceable');
});

test('点位配置与挂牌状态：A 待复岗确认，B 挂牌，D 暂停且有缺口', () => {
  const ledger = buildLedger(feeds, AT);
  const a = ledger.stations.get('A');
  assert.equal(a.config.find((c) => c.model === 'BOX-A').usable.join(','), 'E2');
  assert.equal(a.gaps.length, 0);
  assert.equal(a.status, 'reopen_pending'); // 复岗申请还需另一份确认
  assert.equal(a.listed, false);

  const b = ledger.stations.get('B');
  assert.equal(b.status, 'listed');
  assert.equal(b.provides_coverage, true);

  const d = ledger.stations.get('D');
  assert.equal(d.status, 'suspended');
  assert.deepEqual(d.gaps.map((g) => [g.model, g.missing]), [['BOX-A', 1]]);
  assert.equal(d.provides_coverage, false);
});

test('替点核准：两处缺口同时报到 B，按报告先后只能承担一个原服务区', () => {
  const ledger = buildLedger(feeds, AT);
  assert.equal(ledger.covers.length, 2);
  const south = ledger.covers.find((c) => c.area === 'GateSouth'); // D 09:35 先报
  const west = ledger.covers.find((c) => c.area === 'GateWest'); // A 10:12 后报
  assert.equal(south.granted, true);
  assert.equal(south.alternative, 'B');
  assert.equal(south.alternative_owner, 'Unit9'); // 实际当班人员
  assert.equal(south.watch_until, '2026-12-08T12:00:00+08:00'); // 解除替点值守时间
  assert.equal(south.capacity, 1);
  assert.equal(south.demanded, 2);
  assert.equal(west.granted, false); // 运力不足，不能同时承诺
});

test('训练申领：备件到位后双用件可放出，但公众使用过须先补配', () => {
  const ledger = buildLedger(feeds, AT);
  const [request] = ledger.requests;
  assert.equal(request.id, 'P1');
  assert.equal(request.state, 'intention');
  assert.deepEqual(request.assigned, ['E1']);
  assert.ok(request.blockers.includes('asset_replenish'));
  assert.ok(request.blockers.includes('not_dispatched'));
  const e1 = request.options.find((o) => o.asset === 'E1');
  assert.equal(e1.releasable, true); // A 已收到相容备件 E2
  const e3 = request.options.find((o) => o.asset === 'E3');
  assert.equal(e3.covers_window, false); // E3 检查有效期不覆盖申领时段
  assert.equal(ledger.loans.length, 1);
  assert.equal(ledger.loans[0].handoff, 'F2');
});

test('按事实时点重放：新查到的账面事实不倒填历史', () => {
  // 09:30 时 E2 还在路上、E1 尚未报使用、E5 尚未过期，各站都在保障。
  const early = buildLedger(feeds, '2026-12-08T09:30:00+08:00');
  assert.equal(early.core.custody.get('E2'), 'B');
  for (const id of ['A', 'B', 'D']) {
    assert.equal(early.stations.get(id).listed, true, id);
  }
  assert.equal(early.covers.length, 0);

  // 09:50 时 E1 已报使用而备件未到，A 出现缺口；D 已于 09:35 暂停。
  // 两处缺口同时报到 B，运力只有一个原服务区：无回执时间的缺口按最早处理。
  const mid = buildLedger(feeds, '2026-12-08T09:50:00+08:00');
  assert.equal(mid.stations.get('A').status, 'gap');
  assert.equal(mid.covers.length, 2);
  assert.equal(mid.covers.find((c) => c.area === 'GateWest').granted, true);
  assert.equal(mid.covers.find((c) => c.area === 'GateSouth').granted, false);
});

test('移交校验：意向唯一，收货只认在途意向，同序列号不分给两边', () => {
  // 已有 F2 意向的 E1 不能再承诺给别的站。
  const again = validateTransfer(feeds, {
    handoff: 'F9', asset: 'E1', from: 'A', to: 'D', state: 'expected',
    fact_at: '2026-12-08T10:20:00+08:00',
  });
  assert.equal(again.ok, false);
  assert.equal(again.status, 409);

  // 没有意向先承诺一件是允许的；但同一件不能再承诺给第二家。
  const first = { handoff: 'F7', asset: 'E2', from: 'A', to: 'D', state: 'expected', fact_at: '2026-12-08T10:20:00+08:00' };
  assert.equal(validateTransfer(feeds, first).ok, true);
  const feeds2 = { ...feeds, transfers: [...feeds.transfers, { id: 'H7', ...first }] };
  const second = validateTransfer(feeds2, {
    handoff: 'F8', asset: 'E2', from: 'A', to: 'C', state: 'expected',
    fact_at: '2026-12-08T10:21:00+08:00',
  });
  assert.equal(second.ok, false);

  // 收货要对应在途意向；已完成的移交不能凭同序列号再收一次。
  assert.equal(validateTransfer(feeds, {
    handoff: 'F2', asset: 'E1', from: 'A', to: 'C', state: 'received',
    fact_at: '2026-12-08T10:30:00+08:00',
  }).ok, true);
  assert.equal(validateTransfer(feeds, {
    handoff: 'F9', asset: 'E1', from: 'A', to: 'C', state: 'received',
    fact_at: '2026-12-08T10:30:00+08:00',
  }).ok, false);
  assert.equal(validateTransfer(feeds, {
    handoff: 'F1', asset: 'E2', from: 'B', to: 'A', state: 'received',
    fact_at: '2026-12-08T10:30:00+08:00',
  }).ok, false);
});

test('移交校验：站用件不借训练侧，待补配不能发出，备件未到位不能移出原件', () => {
  // 站用件 E6 不能借给训练点 C。
  assert.equal(validateTransfer(feeds, {
    handoff: 'F8', asset: 'E6', from: 'B', to: 'C', state: 'dispatched',
    fact_at: '2026-12-08T10:30:00+08:00',
  }).ok, false);

  // E1 报过公众使用，补配前不能发出。
  assert.equal(validateTransfer(feeds, {
    handoff: 'F2', asset: 'E1', from: 'A', to: 'C', state: 'dispatched',
    fact_at: '2026-12-08T10:30:00+08:00',
  }).ok, false);

  // 09:30 时备件 E2 还在路上，移出 E1 会让 A 的当班配置不达标。
  const noSpare = validateTransfer(feeds, {
    handoff: 'F2', asset: 'E1', from: 'A', to: 'C', state: 'dispatched',
    fact_at: '2026-12-08T09:30:00+08:00',
  });
  assert.equal(noSpare.ok, false);
  assert.match(noSpare.error, /备件/);

  // 补配结论上报、备件已收货后，E1 可以发出。
  const restocked = {
    ...feeds,
    inspection: [...feeds.inspection, {
      id: 'I9', asset: 'E1', station: 'A', condition: 'ok',
      inspected_at: '2026-12-08T10:20:00+08:00',
    }],
  };
  assert.equal(validateTransfer(restocked, {
    handoff: 'F2', asset: 'E1', from: 'A', to: 'C', state: 'dispatched',
    fact_at: '2026-12-08T10:30:00+08:00',
  }).ok, true);
});

test('回执校验：复岗确认针对实际可用配置和自己的班次', () => {
  const confirm = {
    station: 'A', roster: 'D1', equipment: 'E2,E4',
    service_note: 'reopen_confirmed', fact_at: '2026-12-08T10:30:00+08:00',
  };
  assert.equal(validateReceipt(feeds, confirm).ok, true);
  assert.equal(checkConfirmation(feeds, confirm).ok, true);

  // 配置不足：少报了 PACK-R。
  assert.equal(validateReceipt(feeds, { ...confirm, equipment: 'E2' }).ok, false);
  // 班次不是本站的。
  assert.equal(validateReceipt(feeds, { ...confirm, roster: 'D2' }).ok, false);
  // 不在班次时段内。
  assert.equal(validateReceipt(feeds, { ...confirm, fact_at: '2026-12-08T16:00:00+08:00' }).ok, false);
  // B 在挂牌中，没有待复岗的暂停。
  assert.equal(validateReceipt(feeds, {
    station: 'B', roster: 'D2', equipment: 'E6',
    service_note: 'reopen_confirmed', fact_at: '2026-12-08T10:30:00+08:00',
  }).ok, false);
  // 取消原服务承诺是合法申报。
  assert.equal(validateReceipt(feeds, {
    station: 'D', roster: 'D3', equipment: 'E5',
    service_note: 'commitment_cancelled', fact_at: '2026-12-08T11:00:00+08:00',
  }).ok, true);
});

test('待清洁但检测有效的件可退回库中，退件不销站点尚缺的能力', () => {
  const drill = {
    stations: [
      { id: 'P', kind: 'public', covered_area: 'AreaP', owner: 'U1' },
      { id: 'W', kind: 'warehouse', covered_area: null, owner: 'U2' },
    ],
    assets: [
      { id: 'X1', model: 'BOX-A', purpose: 'public', home: 'P', check_until: '2026-12-08T18:00:00+08:00' },
    ],
    requirements: [{ id: 'Q1', station: 'P', model: 'BOX-A', min_count: 1 }],
    cover_alternatives: [],
    transfers: [
      { id: 'H1', handoff: 'F1', asset: 'X1', from: 'P', to: 'W', state: 'dispatched', fact_at: '2026-12-08T10:00:00+08:00' },
      { id: 'H2', handoff: 'F1', asset: 'X1', from: 'P', to: 'W', state: 'received', fact_at: '2026-12-08T10:30:00+08:00' },
    ],
    inspection: [
      { id: 'I1', asset: 'X1', station: 'P', condition: 'held_for_cleaning', inspected_at: '2026-12-08T09:50:00+08:00' },
    ],
    coverage_roster: [
      { id: 'D1', station: 'P', owner: 'U1', extra_areas: 0, from: '2026-12-08T08:00:00+08:00', to: '2026-12-08T16:00:00+08:00' },
    ],
    open_requests: [],
    duty_receipts: [],
  };

  // 退回库中前：待清洁不计入当班配置，缺口已经存在。
  const before = buildLedger(drill, '2026-12-08T09:55:00+08:00');
  assert.equal(before.core.disposition.get('X1').state, 'return_to_warehouse');
  assert.equal(before.stations.get('P').gaps[0].missing, 1);

  // 退回库中后：保管人变了，但缺口不会被退件销掉。
  const after = buildLedger(drill, '2026-12-08T11:00:00+08:00');
  assert.equal(after.core.custody.get('X1'), 'W');
  assert.equal(after.stations.get('P').gaps[0].missing, 1);

  // 同序列号已归库后，不能凭同一移交再收一次。
  assert.equal(validateTransfer(drill, {
    handoff: 'F1', asset: 'X1', from: 'P', to: 'W', state: 'received',
    fact_at: '2026-12-08T11:00:00+08:00',
  }).ok, false);
});
