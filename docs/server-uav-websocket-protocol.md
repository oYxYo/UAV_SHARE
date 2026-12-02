# Server ↔ UAV WebSocket 协议

本文档描述 **控制中心 Server** 与 **机载智能体 UAV** 之间的 WebSocket 消息。实现以 `server/index.js`、`server/features/uav/robotStateHandler.js`、`server/features/uav/uavSocketHeartbeat.js` 及 Client（如 `InspectPage`）为准。



## 连接角色

| 端 | 角色 | 说明 |
| --- | --- | --- |
| UAV | WebSocket **服务端** | 监听 `ws://{host}:{port}` |
| Server | WebSocket **客户端** | 主动连接，双向收发 |

### 身份约定（serialNumber）

- **`serialNumber`（uavKey）**：稳定硬件身份，格式 `PP-MMMM-YYMM-NNNNNN-C`。连接握手（`device_info`）与业务认机均以此为准。
- **`ip` / `port`**：当前连接端点（可变），用于建连、RTSP、SMB 等，**不作**多机过滤主键。
- Server → UAV 控制类 JSON：`data.serialNumber` **必填**；机载应校验，不一致则拒收并 `command_ack` `reason: serial_mismatch`。`data.ip` 仍可带，供日志/兼容。
- UAV → Server JSON：应带 `serialNumber`；Server 转发前端时以连接 meta 的 SN 为准补齐。点云 **二进制帧**不带 SN，仅前置 JSON 元数据带。
- 浏览器侧按 `serialNumber` 过滤遥测 / 点云订阅 / 任务状态。

所有 **JSON 控制/遥测** 均为单帧 UTF-8 文本。点云为 **两帧**：先 JSON 元数据，再二进制 PCD（`format: pcd_binary`）。

### Server 侧连接保活（WebSocket ping/pong）

Server 作为客户端连接 UAV 后，由 `server/features/uav/uavSocketHeartbeat.js` 定时 `ping`；若在 **`UAV_WS_PONG_TIMEOUT_MS`** 内未收到 `pong`，则 `terminate` 连接并向前端广播 `uav_status: failed`（与 `close` 路径一致）。

判死只看单次 ping 的 pong 等待定时器：若仍在等 `pong`，后续 ping interval **只跳过发 ping**，不会因「上一拍未回」提前断开。因此有效宽限就是 `UAV_WS_PONG_TIMEOUT_MS`（可大于 interval）。

| 环境变量 | 默认 | 说明 |
| -------- | ---- | ---- |
| `UAV_WS_PING_INTERVAL_MS` | `5000` | 发送 ping 间隔（毫秒）；若仍在等 pong 则本拍跳过 |
| `UAV_WS_PONG_TIMEOUT_MS` | `15000` | 单次 ping 后等待 pong 的超时（毫秒）；唯一断连判据 |

UAV 侧 WebSocket 实现需正确处理协议层 **pong** 响应（多数库对 `ping` 会自动回复 `pong`）。

---

## Server → UAV

### `route_file`

上传航线到库且指定目标 UAV 后下发（`broadcastRouteJsonToUavs`），或经 `POST /uav/route-file` 补发。**需要** `command_ack`（`cmdType: route_file`）。

```json
{
  "type": "route_file",
  "data": {
    "name": "cube-1_sparse_2026-05-29_125353.route.json",
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "route": {
      "scene": {
        "sceneKey": "cube-1",
        "sceneName": "cube-1.pcd",
        "pcdFileName": "cube-1.pcd"
      },
      "routeName": "sparse",
      "createdAt": "2026-05-29T04:53:53.572Z",
      "waypoints": [
        {
          "id": 1,
          "x": 8.02,
          "y": -7.55,
          "z": 1,
          "yaw": 0,
          "time": 3,
          "photo": false,
          "type": "ins",
          "vel": 1,
          "gimbal": 0
        }
      ]
    }
  },
  "taskId": "TASK_ROUTE_A1B2C3D4E5"
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `taskId` | string | Server 生成，前缀 `TASK_ROUTE_`；UAV 须在 ACK 中原样带回 |
| `data.name` | string | 上传时的原始文件名（机载落盘文件名） |
| `data.serialNumber` | string | 目标机 SN（机载须校验） |
| `data.ip` | string | 当前端点 IP（日志/兼容；认机以 SN 为准） |
| `data.route` | object | 航线 JSON 本体|

`data.route.waypoints[]` 与创建航线页 / 资源库落盘一致（`CreateRoutePage`）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | number | 航点序号 |
| `x` / `y` / `z` | number | 机载/协议坐标系位置（`z` 为高度） |
| `yaw` | number | 偏航角（度，约 `-180`–`180`；缺省可按 `0`） |
| `time` | number | 该点停留时间（秒，正数） |
| `photo` | boolean | 是否在该点拍照 |
| `type` | string | `"ins"` \| `"cro"` |
| `vel` | number | 速度（约 `0.1`–`1.5`） |
| `gimbal` | number | 云台俯仰（度；`photo` 为真时约 `-90`–`90`；不拍照时为 `0`） |


UAV 应回复 `command_ack`（`cmdType: route_file`，`taskId` 为上述 `TASK_ROUTE_*`）：落盘成功 `ok: true`；失败时 `ok: false`，`reason` 为 `invalid_route` / `route_save_failed` 等。

资源库落盘（`server/data/route-assets/manifest.json` + `server/scene/{sceneKey}/route/`）由轨迹
preview/commit 流程维护，**不**随 WebSocket 报文下发。

---

### `trajectory_file`

航线通过轨迹优化和碰撞检查、由用户确认入库后下发。第一版与 `route_file` 一样使用单帧
JSON；必须在对应 `route_file` ACK 成功后发送。需要 `command_ack`
（`cmdType: trajectory_file`）。

```json
{
  "type": "trajectory_file",
  "data": {
    "name": "cube-1_sparse_2026-05-29_125353.trajectory.json",
    "routeName": "cube-1_sparse_2026-05-29_125353.route.json",
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "trajectory": {
      "format": "tkfly_trajectory_coefficients_json",
      "version": 1,
      "polynomialDegree": 5,
      "trajectories": []
    }
  },
  "taskId": "TASK_TRAJECTORY_A1B2C3D4E5"
}
```

机载须校验 `format`、`version`、系数结构，以及 `routeName` 对应航线是否已落盘。成功
ACK 的 `reason` 为 `null`；失败原因使用 `invalid_trajectory`、
`trajectory_save_failed`、`route_not_found` 或 `route_mismatch`。`planner.json` 和
碰撞报告不下发给 UAV。Server 正式落盘的轨迹 `source` 还记录 `pcdSha256`、
`plannerSha256` 和 `toolkitPackageSha256`，用于复现本次优化输入和工具版本。

---

### `low_battery_mode`

`POST /uav/low-battery-mode`。无 ACK 超时。

```json
{
  "type": "low_battery_mode",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "mode": "return",
    "timestamp": "2026-06-01T08:00:00.000Z"
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `data.serialNumber` | 目标机 SN（机载须校验） |
| `data.mode` | `"return"` \| `"land"` |

---

### `light_intensity`

`POST /uav/light-intensity`。无 ACK 超时。

```json
{
  "type": "light_intensity",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "level": 3,
    "timestamp": "2026-06-01T08:00:00.000Z"
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `data.serialNumber` | 目标机 SN（机载须校验） |
| `data.level` | 整数 `0`–`5` |

---

### `rtk_config`

`POST /uav/rtk-config`。Server 生成 `taskId`（`TASK_RTK_CONFIG_` + 非空后缀），并等待 `command_ack`（`cmdType: rtk_config`）。`data.taskId` 原样返回顶层 `taskId`。

仅当无人机未解锁（`flight_mode=unready`）且没有任务（`mission_state=no_mission`，且 Server 侧无进行中的巡检/建图）时允许下发。机载校验 `serialNumber`，不按 `data.ip` 过滤。`data.ip` 是目标 UAV 的 IP，不是 RTK 服务地址。

`host`、`port`、`mountpoint`、`username`、`password` 必填。`tls` 选填，省略时 Server 下发 `false`。服务地址、账号和密码由用户手动填写，不提供预设候选；端口和挂载点以实际购买的服务为准。网卡及其他高级配置由机载端管理，不通过本协议下发。

配置在下次启动或重启 RTK 客户端时生效，Server 不自动重启该服务。保存成功不表示已经联网、收到差分数据或获得 RTK 固定解，UAV 不另发 result。账号和密码只保存在机载私有凭据文件，不回传、不写入飞行日志、不提交 Git。

```json
{
  "type": "rtk_config",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "192.168.31.8",
    "host": "120.253.239.161",
    "port": 8002,
    "mountpoint": "RTCM33_GRCEJ",
    "username": "example-account",
    "password": "example-password",
    "tls": false,
    "timestamp": "2026-11-16T08:00:00.000Z"
  },
  "taskId": "TASK_RTK_CONFIG_ABC12XY34Z"
}
```

| 字段 | 说明 |
| --- | --- |
| `data.serialNumber` | 目标机 SN（机载须校验） |
| `data.ip` | 目标 UAV 的 IP |
| `data.host` | RTK 服务 IP 或域名，不带协议头、端口或路径 |
| `data.port` | 服务端口，整数 `1`–`65535` |
| `data.mountpoint` | 挂载点 |
| `data.username` / `data.password` | RTK 账号与密码。密码为真实值，不发送 `******` |
| `data.tls` | `false` 不启用，`true` 启用 |

凭据完整保存后 ACK 为 `ok: true`，`reason: null`。拒绝时 `reason` 可为 `serial_mismatch`、`uav_unlocked`、`uav_mission_active`、`invalid_rtk_config`、`invalid_taskId`、`credential_save_failed`。

---

### `cmd_return`

`POST /uav/return`。Server 生成 `taskId`（`TASK_RETURN_*`），并启动 ACK 等待。

```json
{
  "type": "cmd_return",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "timestamp": "2026-06-01T08:00:00.000Z"
  },
  "taskId": "TASK_RETURN_A1B2C3D4E5"
}
```

| 字段 | 说明 |
| --- | --- |
| `data.serialNumber` | 目标机 SN（机载须校验） |

UAV 应在合理时间内回复 `command_ack`，其中 `data.cmdType` 为 `cmd_return`，`data.taskId` 与本条 `taskId` 一致。

`ok === false` 或 ACK 超时：仅记飞行日志（`cmd_ack` / `cmd_ack_timeout`），**不**将进行中的巡检/建图任务标为 failed，也不打断其执行。仅当 ACK 成功时，Server 才把当前巡检/建图任务切入 `ending` 并等待结果报文。

---

### `cmd_land`

`POST /uav/land`。Server 生成 `taskId`（`TASK_LAND_*`），并启动 ACK 等待。

```json
{
  "type": "cmd_land",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "timestamp": "2026-06-01T08:00:00.000Z"
  },
  "taskId": "TASK_LAND_F6G7H8I9J0"
}
```

| 字段 | 说明 |
| --- | --- |
| `data.serialNumber` | 目标机 SN（机载须校验） |

ACK 失败/超时语义同 `cmd_return`：仅记日志，不失败、不打断进行中的巡检/建图任务。

---

### `cmd_inspect`

`POST /uav/inspect`。`TASK_INSPECT_*` 由 Server 生成（对齐建图）。

```json
{
  "type": "cmd_inspect",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "scene_name": "cube-1",
    "route_name": "cube-1_sparse_time.route.json",
    "exec_time": "now",
    "timestamp": "2026-06-01T08:00:00.000Z"
  },
  "taskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K"
}
```

| 字段 | 说明 |
| --- | --- |
| `taskId` | Server 生成，前缀 `TASK_INSPECT_`；HTTP 响应 `data.taskId` 带回 |
| `data.serialNumber` | 目标机 SN（机载须校验） |
| `data.scene_name` | 场景名 / sceneKey（不含 `.pcd` 后缀） |
| `data.route_name` | 航线名（含场景和完整） |
| `data.exec_time` | 执行时间描述（如 `now` 或展示用时间字符串） |

UAV 应回复 `command_ack`（`cmdType: cmd_inspect`，`taskId` 为上述巡检任务 ID）。

若机载按 `route_name` **找不到航线文件**，须回复 `"reason": "route_not_found"`，并**不启动**巡检。

Server 将该巡检任务标为 **failed（终态）**；前端可弹窗询问是否补发航线并重新下发（新 `TASK_ROUTE_*` → 新 `TASK_INSPECT_*`）。

---

### `cmd_mapping`

`POST /uav/start-mapping`。`TASK_MAPPING_*` 由 Server 生成。可见光地址固定为 `rtsp://{uav_ip}:8554/video`，红外为 `rtsp://{uav_ip}:8556/video`，由 MediaMTX 各拉一路后以 WHEP 提供给浏览器，**不再**通过 WebSocket 向 UAV 申请。

```json
{
  "type": "cmd_mapping",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "map_name": "cube-1",
    "timestamp": "2026-06-01T08:00:00.000Z",
    "record": false
  },
  "taskId": "TASK_MAPPING_P6Q7R8S9T0"
}
```

| 字段 | 说明 |
| --- | --- |
| `data.serialNumber` | 目标机 SN（机载须校验） |
| `data.record` | 无人机端是否在建图时录像；`boolean`，默认 `false` |
| `data.map_name` | 建图场景 ID，与 Server `sanitizeSceneKey` 后的 `sceneKey` 相同（小写、去 `.pcd`、非法字符替换为 `_`）。机载须用此值作为 `uav_data/scenes/<map_name>/` 目录名 |

UAV 应回复 `command_ack`（`cmdType: cmd_mapping`，`taskId` 为建图任务 ID）。

---

### `cmd_end_mapping`

`POST /uav/end-mapping`。`taskId` 为当前进行中的 `TASK_MAPPING_*`（与 `start-mapping` 时一致）。

```json
{
  "type": "cmd_end_mapping",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "timestamp": "2026-06-01T08:30:00.000Z"
  },
  "taskId": "TASK_MAPPING_P6Q7R8S9T0"
}
```

| 字段 | 说明 |
| --- | --- |
| `taskId` | 必须与当前建图任务的 `TASK_MAPPING_*` 一致 |
| `data.serialNumber` | 目标机 SN（机载须校验） |

UAV 应回复 `command_ack`（`cmdType: cmd_end_mapping`，`taskId` 为建图任务 ID）。

`command_ack` 仅表示结束指令被接收/接受；建图最终成功或失败须由 `mapping_result` 上报。

---

## UAV → Server

### `device_info`

连接建立后 **立即** 上报一次设备身份。Server 用其校验登记的序列号（`uavKey`）；校验通过前不将连接标为 `success`。

```json
{
  "type": "device_info",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "timestamp": "2026-07-23T08:00:00.000Z"
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `serialNumber` | 硬件序列号，格式 `PP-MMMM-YYMM-NNNNNN-C`（校验位必填） |
| `timestamp` | UAV 侧发送时间（ISO 8601） |

校验失败（格式非法 / 与登记不一致 / 超时）时 Server 断开并广播 `uav_status: failed`（`reason` 如 `serial_mismatch` / `serial_verify_timeout`）。


### `robot_state`

周期性上报整机状态。应携带 `serialNumber`。Server 转发给前端时以连接 meta **补齐/覆盖 `serialNumber`**，并附带当前登记端点 `ip`/`port`（仅作端点信息，前端认机用 SN）。

`data.serialNumber` 亦可作为 `device_info` 的兜底（若首包丢失）。

Server 另对 `mission_state`、`loc_mode`、`flight_mode`、`in_record`、`in_mapping`、`low_battery_mode`、`light_intensity` 做 **major-only diff**，变化时写入飞行日志（`uav_state_change`）并广播 `flight_log_event`（不要求 UAV 额外报文）。


```json
{
  "type": "robot_state",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "battery": 85.5,
    "loc_mode": "Lidar，IMU",
    "flight_mode": "manual",
    "mission_state": "inspecting",
    "in_record": false,
    "in_mapping": false,
    "low_battery_mode": "return",
    "light_intensity": 3,
    "timestamp": "2026-06-01T08:00:02.000Z"
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `loc_mode` | 定位模式分三种情形：① `Unlock`；② `Lost`；③ 一个或多个定位状态 `GPS` \| `RTK` \| `IMU` \| `Lidar` \| `Vision`。多个状态同时存在时使用中文逗号 `，` 分隔，例如 `GPS`、`Lidar，IMU` |
| `flight_mode` | 飞行状态：`unready` \| `ready` \| `manual` \| `auto`。任务下发约束见下表 |
| `mission_state` | 任务态：`no_mission` \| `inspecting` \| `mapping`；Server 仅以该字段确认巡检/建图进入 `active` |
| `in_mapping` | 是否正在扫描并推送点云；这是扫描遥测，不代表建图任务已启动或正在执行 |
| `in_record` | 是否录像中 |
| `low_battery_mode` | 低电量策略 `return` \| `land` |
| `light_intensity` | 灯光挡位 `0`–`5` |

`flight_mode` 与任务下发：

| `flight_mode` | 建图任务 | 巡检任务 |
| --- | --- | --- |
| `unready` | 不可下发 | 不可下发 |
| `ready` | 可下发 | 可下发 |
| `manual` | 可下发 | 不可下发 |
| `auto` | 可下发 | 不可下发 |

前端任务下发保护：当 `loc_mode` 为 `Unlock` / `Lost` 时，禁用建图与巡检下发。按上表约束 `flight_mode`；不满足时禁用对应按钮，并在悬停时提示原因。其他 `loc_mode` 值仅用于显示，不影响任务下发。

---

### `robot_position`

```json
{
  "type": "robot_position",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "pos": [8.02, -7.55, 1.0],
    "quat": [0.0, 0.0, 0.0, 1.0],
    "vel": [3.0, 3.0, 3.0],
    "timestamp": "2026-06-01T08:00:01.000Z"
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `data.serialNumber` | 硬件序列号（应带；Server 转发时以连接 meta 覆盖/补齐） |
| `pos` | `[x, y, z]` 协议坐标 |
| `quat` | 四元数 `[x, y, z, w]` |
| `vel` | 速度向量（可选，Mock 为示例值） |

---

### `uav_alert`

UAV 主动上报的运行时 **告警**（Warning / Error）。Server 转发前端时以连接 meta **补齐/覆盖 `serialNumber`** 与当前端点 `ip`/`port`，并写入飞行日志（`flight_log_event`，`type: uav_alert`）。

- **Warning**（`level: warning`）：建议性提示，前端以黄色/橙色横幅展示。
- **Error**（`level: error`）：紧急告警，前端须 **红色闪烁** 展示。

告警按 **`serialNumber`（uavKey）** 归属，**不含 `taskId`**。告警触发与解除均通过 **`uav_alert`** 完成；任务边界与拒绝原因见 `command_ack`、`inspect_result`、`mapping_result`。

```jsonc
{
  "type": "uav_alert",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",        // string, 必填 — 硬件序列号
    "ip": "10.6.209.8",                              // string, 可带 — 机载地址（日志/兼容；Server 转发以登记端点为准）
    "level": "warning",                              // string, 必填 — warning | error
    "code": "low_battery_return_recommended",        // string, 必填 — 告警码，见下表
    "message": "低电量，建议返航",                        // string, 必填、非空 — 前端展示文案，UAV 自定（可中文/可含动态描述）；逻辑勿解析此字段
    "active": true,                                  // boolean, 必填 — true 触发/持续；false 告警解除
    "timestamp": "2026-06-01T08:05:00.000Z"       // string, 必填 — ISO 8601
  }
}
```

| 约束 | 说明 |
| --- | --- |
| 配对键 | 每条告警槽位为 `{ serialNumber, code }`；不同 `code` 互不冲突，同一 UAV 可同时存在多条告警 |
| `active: true` | 占用槽位：首次出现则展示；同 `{ serialNumber, code }` 再次为 `true` 则 **更新**（刷新 `timestamp`、`message`），不新增条目 |
| `active: false` | 释放槽位：须与触发时 **同 `serialNumber`、同 `code`**；`level` 仍必填且须与下表该 `code` 一致；`message` 必填（解除报文通常不展示，可填占位或与触发时相同） |
| 重复 `false` | 幂等：槽位已空闲时忽略 |
| 未触发即 `false` | 从未收到同 `{ serialNumber, code }` 的 `active: true` 时，忽略该 `false` |
| 条件复发 | `false` 之后再次 `active: true`（同 `{ serialNumber, code }`）→ 重新展示 |
| 持续上报 | 条件未解除期间可周期性重发 `active: true`（用于刷新 `message` 或作存活心跳） |
| 乱序报文 | 前端/Server 宜按 `timestamp` 丢弃 **早于** 该槽位已处理时刻的报文，避免旧 `true` 在 `false` 之后误点亮 |
| 丢 `false` | UAV 条件解除时应发送 `false`；前端可选兜底：超过 Y 秒未收到同 `{ serialNumber, code }` 的 `true` 则清除（Y 须大于 UAV 重发间隔） |
| 晚加入/刷新 | 仅事件流无法恢复当前活跃告警；Server 宜维护 `{ serialNumber, code } → 最后状态`，浏览器重连时重放仍 `active: true` 的条目 |
| `level` 与 `code` | 须与下表一致（如 `critical_battery` 必为 `error`）；分类、配对、日志均以 `code` 为准 |
| `message` | 必填、**非空**；**仅用于前端展示**；UAV 自定措辞与语言，不要求与下表参考文案一致；前端/Server 逻辑不得依赖 `message` 解析 |
| 展示策略 | 前端直接展示 `data.message`；**不以**固定 N 秒自动消失替代 `active: false`；`error` 须持续展示直至收到 `false` |

#### 告警码（`data.code`）

| `level` | `code` | `message`参考文案 |
| --- | --- | --- |
| `warning` | `low_battery_return_recommended` | 根据距起飞点距离估算剩余电量不足，建议返航 |
| `warning` | `obstacle_detected` | 巡检过程中检测到障碍物 |
| `warning` | `auto_return_failed` | 自动返航过程中长时间无法规划/搜到路径 |
| `warning` | `weak_communication` | 通信信号差：心跳连续丢失、RTT 过大等 |
| `error` | `hardware_comm_lost` | 机载硬件与飞控/机载电脑通信异常 |
| `error` | `position_lost` | 定位丢失，机载将主动降落 |
| `error` | `critical_battery` | 电量过低（如电压 **&lt; 18.2 V**），机载主动降落 |

| 前端展示 | `level` |
| --- | --- |
| 黄色/橙色横幅 | `warning` |
| **红色闪烁** | `error` |

---

### `command_ack`

对 Server 下发的需确认指令的应答（见下文「指令确认与超时」）。**不会**打印到 Server 控制台；会转发前端、写入飞行日志（事件类型 `cmd_ack`），并驱动任务状态机。

```json
{
  "type": "command_ack",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "cmdType": "cmd_inspect",
    "taskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K",
    "ok": true,
    "reason": null,
    "receivedAt": "2026-06-01T08:00:01.200Z"
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `data.serialNumber` | 硬件序列号（应带；Server 转发时以连接 meta 覆盖/补齐） |
| `data.cmdType` | 与收到的指令 `type` 一致，如 `route_file`、`trajectory_file`、`cmd_inspect`、`cmd_mapping`、`cmd_end_mapping`、`cmd_return`、`cmd_land`、`rtk_config` |
| `data.taskId` | 与对应指令顶层 `taskId` 一致 |
| `data.ok` | `true` 表示接受；`false` 表示拒绝 |
| `data.reason` | `ok === false` 时的原因码（见下表）；成功时为 `null`。须为稳定英文码，勿用中文自由文本 |
| `data.receivedAt` | UAV 侧收到/处理时间（ISO 8601） |

#### `command_ack.reason` 已定义码

以 Server `handleCommandAckFromUav` 与 Client `InspectPage` 为准。下列之外的 `reason` 会被原样透传/记日志，但无专门分支。

| `cmdType` | `reason` | 含义与实现行为 |
| --- | --- | --- |
| `cmd_inspect` | `route_not_found` | 机载找不到与 `route_name` 匹配的航线。Server 将巡检任务标 failed（`failure.code=route_not_found`）；Client 弹窗引导补发航线后再下发新 `TASK_INSPECT_*` |
| `route_file` | `invalid_route` | `data.route` 缺失或非法。Client 展示「航线文件无效」；Server 对 `route_file` ACK 仅清超时等待并记 `cmd_ack`，不失败巡检/建图任务 |
| `route_file` | `route_save_failed` | 机载落盘失败。Client 展示「无人机保存航线失败」；无 `reason` 时 Client 默认按此码处理 |
| `trajectory_file` | `invalid_trajectory` | 轨迹格式、版本或系数非法 |
| `trajectory_file` | `trajectory_save_failed` | 机载落盘轨迹失败 |
| `trajectory_file` | `route_not_found` | 对应 `routeName` 尚未落盘 |
| `trajectory_file` | `route_mismatch` | 轨迹文件名与 `routeName` 的 stem 不一致 |
| `cmd_inspect` | `trajectory_not_found` | 机载缺少对应轨迹文件；不启动巡检，Server 将任务标为 failed |

说明：

- `cmd_mapping` / `cmd_end_mapping`：Server/Client **未**预定义 `reason` 枚举。开始指令被拒绝时任务失败；结束指令被拒绝或超时只更新指令状态，建图任务保持 `active`。
- `cmd_return` / `cmd_land`：Server/Client **未**预定义 `reason` 枚举；`ok === false` 或超时仅记 `cmd_ack` / `cmd_ack_timeout`，**不**失败进行中的巡检/建图任务。
- `invalid_taskId`、HTTP 侧的 `route_not_found` / `invalid_route` 等属于 REST 错误码（如 `POST /uav/inspect`、`POST /uav/route-file`），**不是** `command_ack.data.reason`。

Server 转发给浏览器时会在 `data` 中补充 `port`（字符串）。

---

### `inspect_result`

巡检结束、失败或取消。**巡检任务终态以此报文为准**（`success` → `succeeded`，`failed` → `failed`，`cancelled` → `cancelled`）。

```json
{
  "type": "inspect_result",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "taskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K",
    "process": "success",
    "timestamp": "2026-06-01T08:15:00.000Z"
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `data.serialNumber` | 硬件序列号（应带；Server 转发时以连接 meta 覆盖/补齐） |
| `data.process` | `success` \| `failed` \| `cancelled`（返航/降落打断时常为 `cancelled`） |
| `data.taskId` | 对应 `cmd_inspect` 的 `TASK_INSPECT_*` |

Server 侧会：转发前端；更新统一巡检索引 `server/data/inspect-tasks/`（含结果终态）；写飞行日志 `inspect_result`；在 `server/scene/{sceneKey}/inspect-result/{taskId}/` 更新任务详情。任务进入终态（含 `failed` / 超时等）时由 taskOrchestrator 停止并合并任务级录像（若已开启）。

---

### `mapping_result`

建图终态上报（成功、失败或取消）。

```json
{
  "type": "mapping_result",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "192.168.31.8",
    "taskId": "TASK_MAPPING_MKQNOEN8OL1TGWY7YN",
    "process": "success",
    "timestamp": "2026-01-23T09:06:38.356Z"
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `data.serialNumber` | 硬件序列号（应带；Server 转发时以连接 meta 覆盖/补齐） |
| `data.ip` | 当前端点 IP（日志/兼容；认机以 SN 为准） |
| `data.taskId` | 对应建图任务 ID，需为 `TASK_MAPPING_*` |
| `data.process` | `success` \| `failed` \| `cancelled` |
| `data.timestamp` | ISO 8601 时间戳 |

Server 侧会：转发前端；写飞行日志 `mapping_result`；按 `process` 将 `mapping_task_status` 更新为 `succeeded`、`failed` 或 `cancelled`，并执行一次性收尾（含停止/合并任务级录像）。超时等其它失败路径同样在终态收口停录。未知 `process` 会使任务以 `invalid_result_process` 失败。

---

### `pointcloud_chunk_binary` + 二进制 PCD

**UAV → Server（两帧）：**

**帧 1（JSON）：**

```json
{
  "type": "pointcloud_chunk_binary",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "format": "pcd_binary",
    "pointCount": 100,
    "hasColor": true,
    "bufferSize": 1778,
    "chunkIndex": 72,
    "timestamp": "2026-06-01T08:00:03.000Z",
    "taskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K"
  }
}
```

**帧 2：** 紧接发送 PCD Binary 原始字节（`bufferSize` 字节）。

| 字段 | 说明 |
| --- | --- |
| `data.serialNumber` | 硬件序列号（应带；Server 转发元数据时以连接 meta 覆盖/补齐） |
| `data.taskId` | 建议携带 `TASK_INSPECT_*` 或 `TASK_MAPPING_*`；缺省时 Server 按当前进行中的巡检任务，再回退建图任务 ID |
| `data.chunkIndex` | 块序号，从 0 递增 |

**Server → 浏览器（转发）：** 元数据类型改为 `pointcloud_chunk_binary_metadata`（字段与 UAV 元数据一致并带 `serialNumber`/`ip`/`port`），随后仍为二进制 PCD；仅转发给已订阅该 UAV/`taskId` 的前端连接。有有效落盘目标时 Server **先转发再落盘**：任务进行中只写分块（巡检：`inspect-result/{taskId}/pointcloud-chunks/`；建图：`preview/mapping-pointcloud/` + `index.json`），任务终态再一次性合并为完整 PCD（巡检：`inspect-result/{taskId}/点云.pcd`；建图：`preview/{scene}.pcd`）。浏览器恢复未完成建图时走 `GET /uav/mapping/:taskId/snapshot` 按当前分块即时合并，不按块拉取。无有效任务时不落盘，仅转发。

---

## 指令确认与超时

| 指令 | 需要 `command_ack` | 说明 |
| --- | --- | --- |
| `route_file` | 是 | `taskId` = `TASK_ROUTE_*`；超时仅记日志，不失败巡检/建图任务 |
| `trajectory_file` | 是 | `taskId` = `TASK_TRAJECTORY_*`；超时仅记日志，不失败巡检/建图任务 |
| `cmd_inspect` | 是 | `taskId` = `TASK_INSPECT_*` |
| `cmd_mapping` | 是 | `taskId` = `TASK_MAPPING_*` |
| `cmd_end_mapping` | 是 | `taskId` = 当前建图 `TASK_MAPPING_*` |
| `cmd_return` | 是 | `taskId` = 本条 `TASK_RETURN_*`；拒绝/超时仅记日志，不失败巡检/建图 |
| `cmd_land` | 是 | `taskId` = 本条 `TASK_LAND_*`；拒绝/超时仅记日志，不失败巡检/建图 |
| `rtk_config` | 是 | `taskId` = 本条 `TASK_RTK_CONFIG_*`；成功只表示凭据已保存。拒绝/超时仅记日志，不另发 result，不失败巡检/建图 |
| `low_battery_mode` / `light_intensity` | 否 | — |

| 环境变量 | 默认 | 说明 |
| -------- | ---- | ---- |
| `COMMAND_ACK_TIMEOUT_MS` | `20000` | 自指令发出起，未收到匹配 `command_ack` 则指令进入 `timed_out` 并记 `cmd_ack_timeout`；开始指令超时会使任务失败，结束指令超时不改变主任务状态 |

ACK 匹配键：`{uavKey}::{cmdType}::{taskId}`。`cmd_return` / `cmd_land` 的 `taskId` 为当次 HTTP 生成的 `TASK_RETURN_*` / `TASK_LAND_*`，与巡检/建图任务 ID 不同；仅 ACK 成功时 Server 才将当前进行中的巡检/建图切入结束态（`ending`）。

Server 保存的指令状态统一为 `sent`、`acknowledged`、`rejected`、`timed_out`。

---

## 任务 ID 约定

| 前缀 | 用途 | 生成方 |
| --- | --- | --- |
| `TASK_INSPECT_` | 巡检 | Server（`POST /uav/inspect`） |
| `TASK_MAPPING_` | 建图 | Server（`start-mapping`） |
| `TASK_RETURN_` | 返航 | Server（`return`） |
| `TASK_LAND_` | 降落 | Server（`land`） |
| `TASK_ROUTE_` | 航线下发/补发 | Server（`POST /uav/route-file`） |
| `TASK_TRAJECTORY_` | 轨迹系数下发/补发 | Server（`POST /uav/trajectory-file`） |

---

## 典型时序

### 建图

1. Server → `cmd_mapping`（含 `data.record`）
2. UAV → `command_ack`（`cmd_mapping`）
3. UAV → `robot_state.mission_state = mapping`，任务进入 `active`
4. UAV → `pointcloud_chunk_binary` + PCD（循环；此时 `in_mapping` 可为 `true`）
5. Server → `cmd_end_mapping`（任务仍为 `active`）
6. UAV → `command_ack`（`cmd_end_mapping`），任务进入 `ending`
7. UAV → `mapping_result`（`success` \| `failed` \| `cancelled`）

> 视频流：Server 在任务开始时按 `rtsp://{uav_ip}:8554/video`（可见光）和 `rtsp://{uav_ip}:8556/video`（红外）让 MediaMTX 拉流，浏览器通过 WHEP 播放；UAV 无需上报视频地址。

### 巡检

1. Server → `route_file`（用户确认轨迹安全后；含 `TASK_ROUTE_*`）
2. UAV → `command_ack`（`route_file`）
3. Server → `trajectory_file`（含 `TASK_TRAJECTORY_*`）
4. UAV → `command_ack`（`trajectory_file`）
5. Server → `cmd_inspect`
6. UAV → `command_ack`（缺航线/轨迹时任务 failed）
7. UAV → `pointcloud_chunk_binary` + PCD（循环）
8. UAV → `inspect_result`

### 巡检航线/轨迹补发（`route_not_found` / `trajectory_not_found` 兜底）

1. UAV → `command_ack`（`cmd_inspect`，`ok: false`，缺航线或轨迹）→ 原 `TASK_INSPECT_*` **failed**
2. 前端弹窗确认后：Browser → `POST /uav/route-file`
3. Server → `route_file`（新 `TASK_ROUTE_*`）
4. UAV → `command_ack`（`route_file`，`ok: true`）
5. Browser → `POST /uav/trajectory-file`
6. Server → `trajectory_file`，UAV ACK 成功
7. Browser → `POST /uav/inspect`（Server 生成**新** `TASK_INSPECT_*`）
8. 之后同正常巡检时序

### 返航 / 降落（打断巡检或建图）

1. Server → `cmd_return` 或 `cmd_land`（各带独立 `TASK_RETURN_*` / `TASK_LAND_*`）
2. UAV → `command_ack`
3. 若 `ok === false` 或 ACK 超时：仅记日志，巡检/建图任务保持原状态继续执行
4. 若 ACK 成功且巡检进行中：任务进入 `ending`；UAV **须**上报 `inspect_result`（打断时常为 `process: cancelled`）；Server 以该报文为巡检终态，不以 `mission_state` 离开 `inspecting` 提前结案
5. 若 ACK 成功且建图进行中：任务进入 `ending`；UAV **须**上报 `mapping_result`（打断时为 `process: cancelled`）
6. 若 ACK 成功后迟迟无结果报文：等待 stop 超时（默认 `TASK_STOP_TIMEOUT_MS=10000`）后任务 failed。若先收到 `mission_state=no_mission` 仍无结果，任务先进入 `ending` 并同样等待 stop 超时；超时窗口内仍以 `mapping_result` / `inspect_result` 为权威终态

---

## 已废弃（请勿实现）

以下类型为历史协议，**当前 Server / Mock 均不再使用**：

- `robot_status`（已由 `robot_state` 替代）
- `command_response`
- `task_command` / `task_cancel` / `task_pause` / `task_resume`
- `function_result` / `person_position`

---

## 相关 HTTP 入口

| HTTP | 下发的 WebSocket 类型 / 说明 |
| --- | --- |
| `POST /uav/low-battery-mode` | `low_battery_mode` |
| `POST /uav/light-intensity` | `light_intensity` |
| `POST /uav/rtk-config` | `rtk_config`（`TASK_RTK_CONFIG_*`，需 ACK；日志不含账号密码） |
| `POST /uav/return` | `cmd_return` |
| `POST /uav/land` | `cmd_land` |
| `POST /uav/inspect` | `cmd_inspect`；持久化 `inspect-tasks`、场景目录；MediaMTX 拉 `rtsp://{ip}:8554/video` 与 `:8556/video` |
| `POST /uav/route-file` | 按资源库航线名补发 `route_file`（`TASK_ROUTE_*`，需 ACK） |
| `POST /uav/trajectory-file` | 按资源库航线名补发同 stem 的 `trajectory_file`（`TASK_TRAJECTORY_*`，需 ACK） |
| `POST /uav/start-mapping` | `cmd_mapping`（请求体可含 `record`）；MediaMTX 拉流并按任务录像 |
| `POST /uav/end-mapping` | `cmd_end_mapping` |
| `POST /library/trajectory/preview` | 建立临时作业，优化并返回碰撞报告；不正式入库、不下发 |
| `POST /library/trajectory/jobs/:jobId/commit` | 仅无碰撞且用户确认后落盘航线、轨迹、报告和 planner |
| `GET /uav/inspect-tasks` | 查询 `server/data/inspect-tasks/` 重放后的任务列表 |
| `GET /uav/inspect-tasks` | 按 UAV 查询巡检任务履历（含 `resultProcess` / `status`） |
| `GET /uav/flight-log` | 查询 `server/data/flight-log/`（含 `cmd_sent`、`cmd_ack`、`cmd_ack_timeout` 等） |

点云/视频/任务详情等资产文件在 `server/scene/`，不在 `data/inspect-*` 目录。

---

## 相关文档

- [Server ↔ 浏览器 WebSocket 协议](./server-browser-websocket-protocol.md) — 前端控制面连接、订阅与实时推送

---

## Server 侧持久化（与 WebSocket 相关）

| 目录 | 内容 |
| --- | --- |
| `server/data/inspect-tasks/` | 按 UAV 的巡检统一索引（任务履历 + `inspect_result` 终态） |
| `server/data/flight-log/` | 指令与状态事件时间线 |
| `server/data/task-videos/` | 视频任务与录制状态 |
| `server/data/route-assets/` | 资源库航线清单（`manifest.json`）；正式四件套在 `server/scene/{sceneKey}/route/`，仅 `*.route.json` 登记为资产 |
| `server/data/trajectory-jobs/` | 未确认的轨迹优化作业（route、planner、trajectory、collision report、进程日志），按 TTL 清理 |
| `server/scene/` | 场景 PCD、巡检/建图产物（`点云.pcd`、`visible.mp4`、`infrared.mp4`、`任务详情.json` 等） |

文件名均为 `ip:port` 的 base64url + `.jsonl`。
