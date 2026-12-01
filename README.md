# 急救点位的器材借用和服务恢复

## 本地资料服务

资料使用模拟编号、组织和时点，供合作方在本机联调。它们记录各方分别报告的事实。准备 Node.js 22.23.4 与 npm 后，可直接运行：

```sh
npm ci --offline
npm test
npm run sources
```

默认在本机 8040 端口读取演练资料，环境变量 `PORT` 可更改监听端口。
`GET /feeds` 返回资料名称清单，`GET /feeds/资料名` 返回对应原始记录的 JSON 数组。所有资料也可直接从 `samples` 读取。
测试检查资料与读取接口、来源记录之间的关联和原始记录内容。

## 资料约定

stations 的 kind 是 public 或 training，covered_area 可以为空。assets 的 purpose 取 training、public 或 dual，check_until 指检查有效截止。requirements 给出点位挂牌配置，cover_alternatives 的 area 可以由替代点覆盖。transfers 用 handoff 和逐件 asset 识别，状态 received 由接收人发出。inspection 的 condition 是抽象检查结论，不包含操作步骤。coverage_roster 由当值单位给出值班及可代服务区数量，不含本区。open_requests 给出承办方对器材时段的请求，数量由同规格器材共同履行。
原始资料的空值以 JSON null 表示，编号按各表的来源解释。除另有说明外，带时区的时间戳按实际时点比较。

- `stations` 包含 `id`、`kind`、`covered_area`、`owner`。
- `assets` 包含 `id`、`model`、`purpose`、`home`、`check_until`。
- `requirements` 包含 `id`、`station`、`model`、`min_count`。
- `cover_alternatives` 包含 `id`、`station`、`alternative`、`area`。
- `transfers` 包含 `id`、`handoff`、`asset`、`from`、`to`、`state`、`fact_at`。
- `inspection` 包含 `id`、`asset`、`station`、`condition`、`inspected_at`。
- `coverage_roster` 包含 `id`、`station`、`owner`、`extra_areas`、`from`、`to`。
- `open_requests` 包含 `id`、`station`、`model`、`count`、`from`、`to`。

`duty_receipts` 当值单位的现场业务回执。service_note 描述暂停或复岗的申报，配置用逗号分隔器材编号。任一记录都对应指定班次。
- `duty_receipts` 包含 `id`、`station`、`roster`、`equipment`、`service_note`、`fact_at`。

## 业务服务

`service/` 把点位、仓库和承办方的借还手续接进一个 Node.js 服务，交班时能从同一处查哪一站仍能提供保障。运行：

```sh
npm run service
```

默认监听本机 8050 端口（`PORT` 可改），默认读取 `samples`；设 `SOURCE_BASE=http://127.0.0.1:8040` 可改从资料服务取数。追加的事实只增不改，重启后回到演练资料。

查询都接受 `at` 参数（带时区需 URL 编码，如 `at=2026-12-08T10:30:00%2B08:00`），缺省取已收到事实的最近时点；所有结果按该时点重放事实，后查到的账面事实不会倒填历史。

- `GET /handover` 交班总览：各站是否仍能提供保障、缺口、替点值守与解除时间、在途意向、待复岗确认。
- `GET /views/public` 公众：当前开放的点和可代服务区，不含器材序列号。
- `GET /views/organizer` 开放日承办人：只查训练场的领借安排（申领履行、借出与退回在途）。
- `GET /views/duty/shortfalls` 校务值班：从一条缺件查到同型号每件的实物去向、待补处置与可恢复条件。
- `GET /views/duty/history?station=` 校务值班：点位实际使用记录。
- `GET /records/{表名}` 已收到的全部事实；`POST /records/{transfers|inspection|duty_receipts|open_requests}` 追加一条事实，编号可缺省自动生成。

手续规则（违反时拒绝，409 并说明）：

- 一箱多件的移交按序列件记账，只有接手方确认（received）才改变实际保管人；新件在路上或未确认收货时已有借用只保留意向，不能让其他站同时承诺这件；缺件已另外补过的，同序列号不能分给两边。
- 点位只有拿到同型号相容、检查有效期覆盖当班的备件，才可从当班配置移出可双用的原件；站用件不借给训练侧；待补配或只能去检查站的件不能发出。
- 检查结论只按各单位上报记录：used 待补配；held_for_cleaning 且检测仍有效可从活动侧退回库中，但退件不销站点尚缺的能力；超过有效期或当班检测异常只能去检查站。
- 恢复对公众挂牌须有当值方复岗确认（reopen_confirmed），确认针对实际可用配置和自己的班次；取消原服务承诺（commitment_cancelled）的回执给出何时能解除替点值守。
- 替点要真在服务且本身挂牌；两处缺口同时报到时按报告先后核准它能承担几个原服务区（extra_areas），并给出实际当班单位。
