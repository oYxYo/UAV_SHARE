# Server ↔ 浏览器 WebSocket 协议

本文档描述 **控制中心 Web 前端** 与 **Server** 之间的 WebSocket 消息。实现以 `server/index.js`（`wss` 段）、`client/src/ws/WsProvider.tsx` 及页面 hooks 为准。

机载 UAV 侧协议见 [Server ↔ UAV WebSocket 协议](./server-uav-websocket-protocol.md)。



## 连接角色

| 端 | 角色 | 说明 |
| --- | --- | --- |
| Server | WebSocket **服务端** | 与 HTTP API 共用 `server`（默认 `HOST:PORT`） |
| 浏览器 | WebSocket **客户端** | 单连接多路复用：JSON 控制 + 点云二进制 |

| 环境 / 配置 | 默认 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址 |
| `PORT` | `3001` | HTTP + 控制面 WebSocket |
| `VITE_WS_URL`（前端） | 未设置时见下 | 显式指定 WS 地址 |
| 开发环境 URL | `ws://localhost:3001` | Vite 在 `5173` 时自动连 `3001` |
| 生产 / 同域 | `ws(s)://{当前 host}` | 前端由后端托管静态资源时 |

**视频播放** 使用 MediaMTX WHEP（WebRTC），与控制面 WebSocket 分离：

| 配置 | 默认 | URL 形式 |
| --- | --- | --- |
| `MEDIAMTX_WEBRTC_PUBLIC_URL` | `http://localhost:8889` | `http://localhost:8889/uav_{serialNumber}/whep` |

`video_stream_response.data.URL` 为 MediaMTX WHEP 地址。可见光 RTSP 固定为 `rtsp://{uav_ip}:8554/video`，红外为 `rtsp://{uav_ip}:8556/video`。MediaMTX 各拉一路后扇出。同一 `type` 会发两条，用 `data.camera` 区分：`visible` 或 `infrared`。

### 鉴权（可选）

当 Server 配置 `AUTH_TOKEN` 时，握手须携带令牌（与 HTTP `/uav/*`、`/library/*` 一致）：

- Header：`Authorization: Bearer <token>` 或裸 token
- Query：`?token=<token>`

未配置 `AUTH_TOKEN` 时，握手不校验。当前 `WsProvider` **未**自动附带 token；若启用鉴权，需在 `getWsUrl()` 或连接逻辑中拼接 `?token=` 或设置子协议/自定义头（依部署方式而定）。

### 消息约定

- **JSON**：单帧 UTF-8，`{ "type": string, "data"?: object, ... }`。
- **点云**：先 JSON `pointcloud_chunk_binary_metadata`，再 **一条** 二进制 `ArrayBuffer`（PCD Binary）。
- 浏览器应设置 `binaryType = 'arraybuffer'`（见 `WsProvider`）。
- 控制面 **不下发** `cmd_*`；任务指令经 **HTTP API** 由 Server 转发至 UAV。

---

## 浏览器 → Server

仅以下类型由 Server 处理；其余 JSON 会被忽略（仅打 debug 日志）。

### `add_uav`

首页添加无人机：Server 写入连接状态并 **主动连接 UAV**（`connectUav`）。

```json
{
  "type": "add_uav",
  "data": {
    "id": "UAV-001",
    "ip": "10.6.209.8",
    "port": "8071"
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `data.id` | 展示用名称 |
| `data.ip` / `data.port` | 与 UAV WebSocket 服务端地址一致 |

缺字段时 Server 回复 `uav_add_error`（仅发给该连接，非广播）。

---

### `remove_uav`

首页删除无人机卡片：断开连接、取消重连、从 `uavs.json` 移除，并广播更新后的 `uav_list`。

```json
{
  "type": "remove_uav",
  "data": {
    "id": "UAV-001",
    "ip": "10.6.209.8",
    "port": "8071",
    "purgeBusinessData": false
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `data.ip` / `data.port` | 必填，定位无人机 |
| `data.purgeBusinessData` | 可选；`true` 时额外清除该机飞行日志、巡检任务索引、录像任务索引（**不删除** `scene/` 场景目录） |

| Server 回复 | 说明 |
| --- | --- |
| `uav_remove_ack` | 成功（发给请求方）；同时广播 `uav_list` 与 `uav_removed` |
| `uav_remove_error` | 失败：`reason` 为 `missing_fields` / `uav_busy` 等。有建图或巡检任务执行中时拒绝删除 |

---

### `subscribe_pointcloud`

订阅点云转发，避免多 UAV / 多任务二进制帧错配。

```json
{
  "type": "subscribe_pointcloud",
  "data": {
    "ip": "10.6.209.8",
    "port": "8071",
    "taskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K"
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `data.taskId` | 具体 `TASK_INSPECT_*` / `TASK_MAPPING_*`；省略或空则为 `*`（该 UAV 下任意任务） |

订阅键：`{ip}:{port}::{taskId|*}`。同一连接可累积多个键。

回复：`subscribe_pointcloud_ack`（`ok: true` 时 `data.key` 为订阅键）。

---

### `unsubscribe_pointcloud`

```json
{
  "type": "unsubscribe_pointcloud",
  "data": {
    "ip": "10.6.209.8",
    "port": "8071",
    "taskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K"
  }
}
```

回复：`unsubscribe_pointcloud_ack`。

---

### `clear_pointcloud_subscriptions`

清空本连接全部点云订阅。

```json
{ "type": "clear_pointcloud_subscriptions" }
```

回复：`clear_pointcloud_subscriptions_ack`（`ok: true`）。

**订阅语义：**

- 若本连接 **从未** 订阅（集合为空），为向后兼容，**默认接收所有** UAV 点云。
- 一旦调用过 `subscribe_pointcloud`，仅匹配 `ip:port::taskId` 或 `ip:port::*` 的块会收到元数据 + 二进制。

---

## Server → 浏览器

### 连接时（单播，非广播）

#### `welcome`

```json
{
  "type": "welcome",
  "message": "Connected to UAV server WebSocket"
}
```

#### `uav_list`

若磁盘存在 `uavs.json` 历史配置，连接后立即推送一次。删除无人机（`remove_uav`）成功后会 **再次广播** 全量列表；添加成功主要靠 `uav_status` 更新在线态（前端也会合并进列表）。

```json
{
  "type": "uav_list",
  "data": [
    {
      "id": "mock",
      "ip": "10.6.209.8",
      "port": "8071",
      "status": "success"
    }
  ]
}
```

| `data[].status` | 说明 |
| --- | --- |
| `success` / `failed` / `connecting` | 当前 Server→UAV 连接态 |
| `历史` | 未连上或未知时的展示文案 |

---

### 浏览器发起操作的回复（单播）

| type | 说明 |
| --- | --- |
| `uav_add_error` | `add_uav` 缺字段：`data: { id, ip, port, reason: "missing_fields" }` |
| `subscribe_pointcloud_ack` | `ok` + 可选 `error`、`data.key` |
| `unsubscribe_pointcloud_ack` | 同上 |
| `clear_pointcloud_subscriptions_ack` | `{ "ok": true }` |

---

### 广播遥测（来自 UAV，经 Server 转发）

#### `robot_state`

与 UAV 协议一致，`data` 含 Server 注入的 `ip`、`port`。

```json
{
  "type": "robot_state",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "port": "8071",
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

前端 `WsProvider` 会将 `low_battery_mode`、`light_intensity` 合并进 `localStorage`（按 `ip:port`）。

另：Server 对 major 字段 diff 后写飞行日志并广播 `flight_log_event`（`type: uav_state_change`），**不**改变本条 `robot_state` 结构。

`loc_mode` 分三种情形：① `Unlock`；② `Lost`；③ 一个或多个定位状态 `GPS` | `RTK` | `IMU` | `Lidar` | `Vision`。多个状态同时存在时使用中文逗号 `，` 分隔，例如 `GPS`、`Lidar，IMU`。

`flight_mode` 可选 `unready` \| `ready` \| `manual` \| `auto`。任务下发约束：`unready` 不可下发建图与巡检；`ready` 可下发建图与巡检；`manual` / `auto` 可下发建图、不可下发巡检。

前端任务下发保护：当 `loc_mode` 为 `Unlock` / `Lost` 时，禁用建图与巡检下发。按上表约束 `flight_mode`；不满足时禁用对应按钮，并在悬停时提示原因。其他 `loc_mode` 值仅用于显示，不影响任务下发。

---

#### `robot_position`

```json
{
  "type": "robot_position",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "port": "8071",
    "pos": [8.02, -7.55, 1.0],
    "quat": [0.0, 0.0, 0.0, 1.0],
    "vel": [3.0, 3.0, 3.0],
    "timestamp": "2026-06-01T08:00:01.000Z"
  }
}
```

---

#### `uav_status`

Server→UAV 连接状态变化时广播（成功 / 失败 / 重连中）。

```json
{
  "type": "uav_status",
  "data": {
    "id": "mock",
    "ip": "10.6.209.8",
    "port": "8071",
    "status": "success"
  }
}
```

| `data.status` | 说明 |
| --- | --- |
| `success` | WebSocket 已连上 UAV |
| `failed` | 断开或心跳超时等 |
| `connecting` | 重连中（若实现侧发出） |

---

#### `inspect_result`

UAV 巡检终态，结构与 UAV 侧一致，`data.ip` 为 Server 元数据中的地址。

```json
{
  "type": "inspect_result",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "port": "8071",
    "taskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K",
    "process": "success",
    "timestamp": "2026-06-01T08:15:00.000Z"
  }
}
```

| `data.process` | 前端常见映射 |
| --- | --- |
| `success` | 任务 `succeeded` |
| `failed` | 任务 `failed` |
| `cancelled` | 任务 `cancelled` |

---

#### `mapping_result`

UAV 建图终态；`data.process` 为 `success`、`failed` 或 `cancelled`。Server 会据此推进 `mapping_task_status` 到终态。

```json
{
  "type": "mapping_result",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "port": "8071",
    "taskId": "TASK_MAPPING_P6Q7R8S9T0",
    "process": "success",
    "timestamp": "2026-06-01T08:30:05.000Z"
  }
}
```

---

#### `video_stream_response`

Server 在巡检/建图任务开始，以及手动飞行页请求最近地址时，按固定 RTSP 让 MediaMTX 拉流后广播。可见光 path 名为 `uav_{serialNumber}`，红外为 `uav_{serialNumber}_ir`（随 SN 稳定，IP 变化时只改 RTSP source）。两条消息互不影响：红外失败只把红外标为 `failed`。`success: true` 表示已分配播放地址（客户端可立刻开始协商）；`streamStatus` 才表示源是否已出流：

- `connecting`：地址已下发，MediaMTX 仍在拉 UAV RTSP（慢启动可能持续较久，不再固定 12s 超时）
- `ready`：path 已有 `ready` 或 tracks，可认为源可用
- `failed`：MediaMTX 不可用、`ensureStreamForUav` 异常，或设置了 `VIDEO_STREAM_READY_TIMEOUT_MS` 后超时（默认不设超时）

```json
{
  "type": "video_stream_response",
  "data": {
    "ip": "10.6.209.8",
    "port": "8071",
    "taskId": "TASK_MAPPING_P6Q7R8S9T0",
    "camera": "visible",
    "success": true,
    "streamStatus": "connecting",
    "video_stream_type": "WHEP",
    "rtspUrl": "rtsp://10.6.209.8:8554/video",
    "URL": "http://localhost:8889/uav_UA-6F04-2407-000001-W/whep",
    "timestamp": "2026-06-01T08:00:01.500Z",
    "streamError": null
  }
}
```

随后会再广播同一 `type`，将 `streamStatus` 更新为 `ready` 或 `failed`。页面通过 `useVideoStream` 订阅，用浏览器原生 `<video>` 播放 `data.URL`（WHEP/WebRTC）。也可 `GET /uav/video-stream/latest` 恢复最近一次地址（HTTP，非 WS）。

---

#### `command_ack`

UAV 对需确认指令的应答，经 Server 原样扩展 `port` 后广播。

```json
{
  "type": "command_ack",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "ip": "10.6.209.8",
    "port": "8071",
    "cmdType": "cmd_inspect",
    "taskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K",
    "ok": true,
    "reason": null,
    "receivedAt": "2026-06-01T08:00:01.200Z"
  }
}
```

同时写入飞行日志（`flight_log_event`，`type: cmd_ack`）。

**航线/轨迹缺失兜底：** 当 `cmd_inspect` 因 `route_not_found` 或
`trajectory_not_found` 被拒绝时，巡检任务已 failed；巡检页按顺序调用
`POST /uav/route-file`（等待 ACK）、`POST /uav/trajectory-file`（等待 ACK），再调用
`POST /uav/inspect` 创建新任务。

任务流转仍主要依赖 `inspect_task_status` / `mapping_task_status`。

---

#### `pointcloud_chunk_binary_metadata` + 二进制 PCD

UAV 上报 `pointcloud_chunk_binary` 后，Server **先按订阅转发**，再把分块持久化；任务终态才合并完整 PCD：

**帧 1（JSON）：**

```json
{
  "type": "pointcloud_chunk_binary_metadata",
  "data": {
    "serialNumber": "UA-6F04-2407-000001-W",
    "format": "pcd_binary",
    "pointCount": 100,
    "hasColor": true,
    "bufferSize": 1778,
    "chunkIndex": 72,
    "timestamp": "2026-06-01T08:00:03.000Z",
    "taskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K",
    "ip": "10.6.209.8",
    "port": "8071"
  }
}
```

**帧 2：** `ArrayBuffer`，长度与 `bufferSize` 一致。

`usePointcloudBinaryPairs` 将元数据与下一帧二进制配对消费。建图页 / 巡检页在任务进行中应 `subscribe_pointcloud` 并限定 `taskId`。

---

### 任务状态（Server 任务状态机）

由 `emitTaskStatus` 广播；状态变更同时产生 `flight_log_event`（`task_status_changed`）。

#### `inspect_task_status`

```json
{
  "type": "inspect_task_status",
  "data": {
    "taskType": "inspect",
    "inspectTaskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K",
    "taskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K",
    "key": "10.6.209.8:8071",
    "ip": "10.6.209.8",
    "port": "8071",
    "scene_name": "cube-1",
    "route_name": "sparse",
    "exec_time": "now",
    "status": "active",
    "createdAt": "2026-06-01T08:00:00.000Z",
    "updatedAt": "2026-06-01T08:00:05.000Z",
    "finishedAt": null,
    "startCommand": {
      "cmdType": "cmd_inspect",
      "taskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K",
      "status": "acknowledged",
      "sentAt": "2026-06-01T08:00:00.000Z",
      "ackAt": "2026-06-01T08:00:01.200Z",
      "reason": null
    },
    "videoStream": {
      "streamStatus": "connecting",
      "urlIssuedAt": "2026-06-01T08:00:01.500Z",
      "readyAt": null,
      "url": "http://localhost:8889/uav_UA-6F04-2407-000001-W/whep",
      "rtspUrl": "rtsp://10.6.209.8:8554/video",
      "error": null
    },
    "infraredVideoStream": {
      "streamStatus": "connecting",
      "urlIssuedAt": "2026-06-01T08:00:01.500Z",
      "readyAt": null,
      "url": "http://localhost:8889/uav_UA-6F04-2407-000001-W_ir/whep",
      "rtspUrl": "rtsp://10.6.209.8:8556/video",
      "error": null
    },
    "endCommand": null,
    "runtime": {
      "inMapping": false,
      "missionState": "inspecting",
      "firstActiveAt": "2026-06-01T08:00:05.000Z",
      "lastActiveAt": "2026-06-01T08:00:05.000Z",
      "inactiveAt": null,
      "lastRobotStateAt": "2026-06-01T08:00:05.000Z"
    },
    "pointcloud": {
      "firstChunkAt": "2026-06-01T08:00:03.000Z",
      "lastChunkAt": "2026-06-01T08:00:10.000Z",
      "chunkCount": 12
    },
    "failure": null
  }
}
```

| `data.status`（常见） | 含义 |
| --- | --- |
| `sent` | HTTP 已下发 `cmd_inspect` |
| `acknowledged` | 收到 `command_ack` 且 `ok`，尚未进入执行态 |
| `active` | `robot_state` 表明正在巡检 |
| `ending` | 已发返航/降落等停止指令 |
| `succeeded` / `cancelled` / `failed` | 终态：正常/取消以 `inspect_result` 为准；另含 ACK 拒绝/超时、stop 超时（含 `no_mission` 后等待结果超时）等失败兜底 |

`failure` 非空时：`{ code, message, at }`。

---

#### `mapping_task_status`

结构类似，`taskType: "mapping"`，含 `mapName`、`mappingTaskId`。

| `data.status`（常见） | 含义 |
| --- | --- |
| `sent` | 已下发 `cmd_mapping` |
| `acknowledged` | `cmd_mapping` ACK 成功 |
| `active` | `robot_state.mission_state === "mapping"` |
| `ending` | `cmd_end_mapping`、返航或降落指令 ACK 成功 |
| `succeeded` | 建图正常结束 |
| `cancelled` | 建图被返航、降落等操作取消 |
| `failed` | ACK 超时、拒绝或停止失败等 |

---

### 飞行日志事件

#### `flight_log_event`

实时审计时间线；`data` 为单条事件对象（与 `GET /uav/flight-log` 行结构一致）。

```json
{
  "type": "flight_log_event",
  "data": {
    "id": "1748784000123_abc",
    "uavKey": "10.6.209.8:8071",
    "type": "cmd_sent",
    "ts": "2026-06-01T08:00:00.000Z",
    "serverReceivedAt": "2026-06-01T08:00:00.010Z",
    "taskId": "TASK_INSPECT_GFFCB2EWYPSQZSCS4K",
    "payload": {
      "cmdType": "cmd_inspect",
      "params": { "scene_name": "cube-1", "route_name": "sparse", "exec_time": "now" }
    }
  }
}
```

| `data.type` | 说明 |
| --- | --- |
| `cmd_sent` | HTTP 触发指令已发往 UAV |
| `cmd_ack` | 收到 `command_ack` |
| `cmd_ack_timeout` | 指令 ACK 超时 |
| `inspect_result` | 收到巡检结果 |
| `mapping_result` | 收到建图结果 |
| `task_status_changed` | 任务状态迁移 |
| `task_failed` | 任务失败 |
| `uav_state_change` | `robot_state` major 字段变化 |

---

## 典型时序

### 首页添加 UAV

```mermaid
sequenceDiagram
  participant B as 浏览器
  participant S as Server
  participant U as UAV

  B->>S: add_uav
  S->>U: WebSocket 连接
  S-->>B: uav_status success/failed
  S-->>B: robot_state / robot_position
```

### 巡检页（控制面 WS + HTTP）

```mermaid
sequenceDiagram
  participant B as 浏览器
  participant S as Server
  participant U as UAV

  B->>S: subscribe_pointcloud(taskId)
  B->>S: POST /uav/inspect
  S->>U: cmd_inspect
  S-->>B: video_stream_response
  U-->>S: command_ack
  Note over B: 浏览器 WHEP 连接 http://host:8889/uav_{SN}/whep
  loop 点云
    U-->>S: pointcloud_chunk_binary + PCD
    S-->>B: pointcloud_chunk_binary_metadata + PCD
  end
  U-->>S: inspect_result
  S-->>B: inspect_result
  S-->>B: inspect_task_status
```

### 建图页

与巡检类似：`POST /uav/start-mapping` 后任务为 `sent`；收到 ACK 后为 `acknowledged`；收到 `mission_state=mapping` 后为 `active`。`POST /uav/end-mapping` 仅下发结束指令，ACK 成功后才进入 `ending`；UAV 上报 `mapping_result` 后进入 `succeeded/failed/cancelled`。

---

## HTTP 与 WebSocket 分工

| 能力 | 通道 |
| --- | --- |
| 添加 UAV（仅 WS） | `add_uav` |
| 删除 UAV（仅 WS） | `remove_uav`（可选 `purgeBusinessData`） |
| 低电量 / 灯光 / 返航 / 降落 / 巡检 / 建图 / 航线补发 | HTTP `POST /uav/...`，Server 再发 UAV WS |
| 航线轨迹预览/确认 | HTTP `POST /library/trajectory/preview`、`POST /library/trajectory/jobs/:jobId/commit` |
| 轨迹补发 | HTTP `POST /uav/trajectory-file`，ACK 仍经本 WebSocket 转发 |
| 实时遥测、任务状态、点云、视频地址 | 控制面 WS |
| 视频 WHEP 播放 | MediaMTX WebRTC（默认 `:8889`） |
| 任务历史、飞行日志全量、静态资源 | HTTP GET |

| HTTP | 说明 |
| --- | --- |
| `GET /uav/inspect-tasks` | 巡检任务历史（`data/inspect-tasks`） |
| `GET /uav/inspect-tasks` | 按 UAV 查询巡检任务履历（含 `resultProcess` / `status`） |
| `GET /uav/inspect/:taskId/pcd` | 巡检归档点云（`inspect-result/<taskId>/点云.pcd`） |
| `GET /uav/inspect/:taskId/video` | 巡检归档视频。默认 `visible.mp4`；`?camera=infrared` 为 `infrared.mp4` |
| `GET /uav/inspect/:taskId/album` | 巡检相册列表（`inspect-result/<taskId>/相册/*.png`） |
| `GET /uav/inspect/:taskId/album/:fileName` | 巡检相册单张 PNG |
| `GET /uav/flight-log` | 飞行日志查询 |
| `GET /uav/video-stream/latest` | 最近视频 WHEP URL（含 `streamStatus`） |
| `GET /uav/mapping/history` | 建图任务历史 |
| `GET /uav/mapping/:taskId/index` | 建图分块索引（调试 / 飞行日志） |
| `GET /uav/mapping/:taskId/snapshot` | 未完成建图的当前点云快照（按现有分块即时合并一份 PCD） |
| `GET /uav/mapping/:taskId/chunk` | 单个建图分块（`{chunkIndex}.pcd`，不解析 index） |

---

## 前端实现索引

| 模块 | 订阅 / 发送 |
| --- | --- |
| `WsProvider` | 连接、`uav_list`、`uav_status`、`robot_state` 缓存、`add_uav`、点云订阅 API |
| `useUavTelemetry` | `robot_state`、`robot_position`、`uav_status` |
| `useUavFleetTelemetry` | `uav_list`、`uav_status` |
| `usePointcloudBinaryPairs` | `subscribe_pointcloud`、`pointcloud_chunk_binary_metadata` + binary |
| `useVideoStream` | `video_stream_response` |
| `InspectPage` | `inspect_result`、`inspect_task_status`、`command_ack`（`route_not_found` 弹窗补发） |
| `ScanMapPage` | `mapping_task_status`（状态主线） |
| `FlightLogPage` | `flight_log_event` |

---

## 相关文档

- [Server ↔ UAV WebSocket 协议](./server-uav-websocket-protocol.md)
