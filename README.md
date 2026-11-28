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
