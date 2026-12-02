# TKFly UAV Trajectory Toolkit

`uav_trajectory_toolkit` 是一个不依赖 ROS 的 C++17 轨迹离线优化与碰撞检测工具，
用于部署在 Windows 或 Linux 后端服务中。后端输入前端保存的航线 JSON、对应场景的
PCD 点云和规划参数，工具会生成：

1. 可供无人机直接加载的五次多项式轨迹系数 JSON；
2. 可供后端判断和前端可视化的碰撞检测报告 JSON；
3. 一条适合程序解析的执行状态 JSON。

工具不会启动 HTTP、WebSocket 或 ROS 服务。推荐后端使用子进程调用
`uav_trajectory_cli`；需要嵌入 C++ 服务时，也可以直接链接静态库
`tkfly_trajectory`。

## 1. 功能范围

一次调用按以下顺序执行：

1. 读取并校验航线 JSON；
2. 根据拍照点规则拆分逻辑轨迹；
3. 读取 PCD 点云；
4. 按 `VoxelWidth` 建立体素地图，并按 `DilateRadius` 膨胀障碍物；
5. 为每条逻辑轨迹生成安全走廊；
6. 使用 GCOPTER 优化五次多项式轨迹；
7. 按配置时间间隔采样每一个多项式并检查碰撞；
8. 输出轨迹系数文件和碰撞报告。

当前工具具备以下边界：

- 不需要 ROS、catkin、PCL、roscore 或预生成轨迹文件；
- 航线坐标和 PCD 坐标必须处于同一坐标系，工具不会执行 TF 变换；
- 只检查输入 PCD 表示的静态障碍物，不检查实时动态障碍物；
- `yaw` 只做合法性校验，不参与位置轨迹优化；
- `time`、`gimbal` 和 `type` 不参与轨迹优化；
- `photo` 会影响航线分段，`vel` 会影响对应逻辑轨迹的速度上限；
- 碰撞检测是离散采样检测，不是连续空间的数学安全证明。

## 2. 目录结构

```text
uav_trajectory_toolkit/
|-- CMakeLists.txt
|-- CMakePresets.json
|-- vcpkg.json
|-- config/
|   `-- planner.json                 默认规划参数示例
|-- examples/
|   |-- request.json                 CLI 请求文件示例
|   `-- node-service.mjs             Node.js Promise 封装示例
|-- include/tkfly/
|   `-- trajectory_toolkit.hpp       C++ 公共接口
|-- schema/
|   `-- collision_report.schema.json 碰撞报告 JSON Schema
|-- scripts/
|   |-- build_windows.ps1            Windows 动态依赖开发构建及测试脚本
|   |-- package_windows.ps1          Windows 静态单 EXE 发布脚本
|   `-- deploy_to_uav_server.ps1     复制发布包到 Server 运行目录
|-- src/
|   |-- main.cpp                     CLI 入口
|   `-- trajectory_toolkit.cpp       规划和碰撞检测实现
|-- tests/
|   `-- report_schema_test.cpp
`-- third_party/                     随工具分发的规划和体素地图代码
```

## 3. 快速调用

准备好以下三个输入文件：

- `scene.route.json`：航点文件；
- `scene.pcd`：与航点使用相同坐标系的场景点云；
- `planner.json`：与机载规划器一致的规划参数。

创建请求文件：

```json
{
  "routeFile": "data/scene.route.json",
  "pointcloudFile": "data/scene.pcd",
  "plannerConfigFile": "config/planner.json",
  "trajectoryOutput": "output/scene.trajectory.json",
  "collisionReportOutput": "output/scene.collision_report.json",
  "collisionSamplePeriodSec": 0.02,
  "maxCollisionSamples": 1000000,
  "includeCollisionSamples": true
}
```

执行：

```powershell
uav_trajectory_cli.exe --request request.json
```

进程将日志写入 `stderr`，并在 `stdout` 中只写一行紧凑状态 JSON：

```json
{"ok":true,"collisionFree":false,"trajectoryCount":6,"collisionIntervalCount":14,"trajectoryOutput":"D:/jobs/42/output/scene.trajectory.json","collisionReportOutput":"D:/jobs/42/output/scene.collision_report.json"}
```

后端必须以 `ok` 判断工具是否执行成功，再以 `collisionFree` 判断轨迹是否通过碰撞
检查。检测到碰撞不代表程序执行失败，因此碰撞时 `ok` 仍然是 `true`，进程退出码
仍然是 `0`。

## 4. Windows 编译

### 4.1 环境要求

- Windows 10/11 x64；
- Visual Studio 2022，并安装 **Desktop development with C++**；
- CMake 3.20 或更高版本；
- Git；
- vcpkg。

安装并初始化 vcpkg：

```powershell
git clone https://github.com/microsoft/vcpkg C:\dev\vcpkg
C:\dev\vcpkg\bootstrap-vcpkg.bat
$env:VCPKG_ROOT = "C:\dev\vcpkg"
```

编译：

```powershell
cd uav_trajectory_toolkit
cmake --preset windows-vcpkg
cmake --build --preset windows-vcpkg
```

也可以运行项目提供的脚本，脚本会同时执行测试：

```powershell
.\scripts\build_windows.ps1
```

默认可执行文件位置：

```text
build/windows-x64/Release/uav_trajectory_cli.exe
```

测试命令：

```powershell
ctest --test-dir build/windows-x64 -C Release --output-on-failure
```

### 4.2 推荐的单 EXE 发布包

普通 `windows-vcpkg` 预设适合开发，但它使用 vcpkg 默认的动态链接 triplet，不能把
构建目录中的一个 EXE 单独当作发布包。服务器随包部署时，使用静态发布脚本：

```powershell
.\scripts\package_windows.ps1
```

脚本使用 `x64-windows-static` 构建 Release、运行测试和启动冒烟测试，随后生成：

```text
dist/
|-- uav-trajectory-windows-x64.zip
`-- windows-x64/
    |-- uav-trajectory.exe
    |-- planner.json
    |-- package.json
    `-- THIRD_PARTY_NOTICES.md
```

其中只有 `uav-trajectory.exe` 是程序文件；`planner.json` 特意保留为外部配置，必须与
机载规划参数同步更新。`package.json` 记录 EXE 的 SHA-256 和构建所用 vcpkg commit，
用于发布追踪。

部署到 `uav-server.exe` 所在目录时可运行：

```powershell
.\scripts\deploy_to_uav_server.ps1 -ServerRuntimeDirectory D:\path\to\uav-server
```

部署后的布局为：

```text
uav-server/
|-- uav-server.exe
`-- tools/
    `-- uav-trajectory/
        |-- uav-trajectory.exe
        |-- planner.json
        |-- package.json
        `-- THIRD_PARTY_NOTICES.md
```

开发环境可从仓库中的工具目录定位，打包后的 Server 则从
`runtimeDir/tools/uav-trajectory/` 定位；也建议提供 `UAV_TRAJECTORY_PATH` 和
`UAV_TRAJECTORY_CONFIG` 环境变量作为覆盖入口。

### 4.3 Windows 部署注意事项

普通 `windows-vcpkg` 开发构建部署时至少需要：

- `uav_trajectory_cli.exe`；
- vcpkg/CMake 构建生成并由程序依赖的运行时 DLL；
- `config/planner.json`，或者后端管理的等价参数文件；
- Microsoft Visual C++ Redistributable 运行库。

静态发布脚本生成的包不需要上述 vcpkg 运行时 DLL 和 Visual C++ Redistributable；
运行时只需 `uav-trajectory.exe` 和实际采用的 `planner.json`。授权声明与
`package.json` 不参与程序运行，但正式发布时应一并保留。

`tkfly_trajectory` 是静态库目标，但默认 `x64-windows` triplet 不保证最终 CLI 是完全
无 DLL 依赖的单文件程序。不要直接复制普通开发构建的 EXE；发布使用上一节的
`package_windows.ps1`。正式交付前仍应在干净机器或 Windows Sandbox 中运行一次真实
请求，以验证目标 Windows 版本、CPU 和输入数据。

## 5. Linux 编译

系统需要 Eigen3、nlohmann-json 和 OMPL 的开发包。依赖安装完成后运行：

```bash
cmake --preset linux-release
cmake --build --preset linux-release
ctest --test-dir build/linux-release --output-on-failure
```

默认可执行文件位置：

```text
build/linux-release/uav_trajectory_cli
```

## 6. CLI 调用契约

### 6.1 请求文件模式

推荐后端使用请求文件模式：

```text
uav_trajectory_cli --request <request.json>
```

请求字段如下：

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|---|---:|---:|---:|---|
| `routeFile` | string | 是 | 无 | 航线 JSON 路径 |
| `pointcloudFile` | string | 是 | 无 | PCD 点云路径 |
| `plannerConfigFile` | string | 是 | 无 | 规划参数 JSON 路径 |
| `trajectoryOutput` | string | 否 | 航线同目录下自动生成 | 轨迹系数输出路径 |
| `collisionReportOutput` | string | 否 | 航线同目录下自动生成 | 碰撞报告输出路径 |
| `collisionSamplePeriodSec` | number | 否 | `0.02` | 碰撞采样周期，单位秒，必须大于 0 |
| `maxCollisionSamples` | integer | 否 | `1000000` | 本次任务允许检查的最大采样点总数，必须大于 0 |
| `includeCollisionSamples` | boolean | 否 | `true` | 是否在报告中保存碰撞采样点 |

以下路径字段同时兼容 snake_case：

```text
route_file
pointcloud_file
planner_config_file
trajectory_output
collision_report_output
collision_sample_period_sec
```

建议新后端统一使用 camelCase。`maxCollisionSamples` 和
`includeCollisionSamples` 当前只接受 camelCase。

### 6.2 路径解析规则

请求文件模式下：

- 请求文件首先转换为绝对路径；
- 请求内的相对路径相对于请求文件所在目录解析；
- 绝对路径保持不变；
- 输出目录不存在时会自动创建；
- 输出文件先写入同名 `.tmp` 文件，再重命名到最终路径。

例如：

```text
D:\jobs\TASK_001\request.json
D:\jobs\TASK_001\input\route.json
```

`request.json` 中可以写：

```json
{"routeFile":"input/route.json"}
```

未填写输出路径时，工具根据航线文件名生成：

```text
scene.route.json -> scene.trajectory.json
scene.route.json -> scene.collision_report.json
route.json       -> route.trajectory.json
route.json       -> route.collision_report.json
```

生产环境建议始终明确设置两个输出路径，避免写入只读航线目录或覆盖已有文件。

### 6.3 直接参数模式

调试时也可以不用请求文件：

```powershell
uav_trajectory_cli.exe `
  --route data\scene.route.json `
  --pcd data\scene.pcd `
  --config config\planner.json `
  --trajectory-out output\scene.trajectory.json `
  --report-out output\scene.collision_report.json `
  --sample-period 0.02 `
  --max-samples 1000000
```

不需要在碰撞报告中包含逐点数据时增加：

```text
--no-collision-samples
```

直接参数模式中的相对路径相对于进程当前工作目录解析，而不是相对于某一个输入文件。
后端服务更适合使用请求文件模式。

### 6.4 stdout 与 stderr

- `stdout`：正常调用只包含一行 JSON 状态，不要把普通日志混入此流；
- `stderr`：进度、诊断和错误上下文，可写入后端日志；
- 后端应使用进程 API 分别捕获两个流，不要通过 shell 拼接命令；
- 成功后再读取 `trajectoryOutput` 和 `collisionReportOutput` 指向的文件。

成功状态：

```json
{
  "ok": true,
  "collisionFree": true,
  "trajectoryCount": 4,
  "collisionIntervalCount": 0,
  "trajectoryOutput": "D:/jobs/TASK_001/output/route.trajectory.json",
  "collisionReportOutput": "D:/jobs/TASK_001/output/route.collision_report.json"
}
```

失败状态：

```json
{
  "ok": false,
  "error": "cannot open PCD file: D:/jobs/TASK_001/input/scene.pcd"
}
```

### 6.5 退出码

| 退出码 | 含义 | 是否生成有效输出文件 |
|---:|---|---|
| `0` | 执行成功；可能安全，也可能检测到碰撞 | 是 |
| `2` | CLI 参数或请求 JSON 解析失败 | 否 |
| `3` | 输入读取、参数校验、轨迹优化或碰撞扫描失败 | 否 |
| `4` | 输出目录创建或 JSON 文件写入失败 | 不保证 |

进程被操作系统终止、超时或崩溃时可能出现其他退出码。后端判断顺序建议为：

1. 检查进程是否正常退出；
2. 解析 `stdout` JSON；
3. 检查 `status.ok`；
4. 检查两个输出文件是否存在；
5. 最后使用 `status.collisionFree` 或报告中的 `collisionFree`。

## 7. 航线 JSON 输入

### 7.1 支持的外层结构

工具兼容三种航线 JSON 外层结构。

直接保存的航线：

```json
{
  "routeName": "route01",
  "waypoints": []
}
```

带 `route` 包装：

```json
{
  "route": {
    "routeName": "route01",
    "waypoints": []
  }
}
```

完整 WebSocket `route_file` 消息：

```json
{
  "type": "route_file",
  "data": {
    "name": "scene_route01.route.json",
    "route": {
      "routeName": "route01",
      "waypoints": []
    }
  },
  "taskId": "TASK_ROUTE_001"
}
```

### 7.2 航点字段

航线至少需要两个航点：

```json
{
  "waypoints": [
    {
      "id": 1,
      "x": 0.0,
      "y": 0.0,
      "z": 1.0,
      "yaw": 0.0,
      "vel": 0.6,
      "photo": false,
      "time": 0.0,
      "gimbal": 0.0,
      "type": "ins"
    },
    {
      "id": 2,
      "x": 2.0,
      "y": 1.0,
      "z": 1.2,
      "yaw": 90.0,
      "vel": 0.4,
      "photo": true,
      "time": 3.0,
      "gimbal": -45.0,
      "type": "ins"
    }
  ]
}
```

| 字段 | 类型 | 必填 | 参与优化 | 说明 |
|---|---:|---:|---:|---|
| `x` | number | 是 | 是 | X 坐标，单位米 |
| `y` | number | 是 | 是 | Y 坐标，单位米 |
| `z` | number | 是 | 是 | Z 坐标，单位米 |
| `id` | integer | 否 | 用于追踪 | 缺省时按 1、2、3 自动编号 |
| `vel` | number | 否 | 是 | 从该点出发的航段速度限制；缺省为 0 |
| `photo` | boolean | 否 | 是 | 缺省为 `false`；决定逻辑轨迹分段 |
| `yaw` | number | 否 | 仅校验 | 单位度，必须在 `[-180, 180]`，不参与位置优化 |
| `time` | number | 否 | 否 | 本工具不生成停留动作 |
| `gimbal` | number | 否 | 否 | 本工具不控制云台 |
| `type` | string | 否 | 否 | 当前不参与轨迹优化 |

坐标和速度必须是有限数值。工具不会根据 `scene.pcdFileName` 自动查找点云，后端必须
通过 `pointcloudFile` 明确传入实际 PCD 文件。

### 7.3 拍照点分段规则

每一对相邻航点构成一条输入航段。分段规则为：

- 如果某条航段的终点 `photo=true`，该航段独立优化成一条逻辑轨迹；
- 连续终点均为 `photo=false` 的航段合并成一条长逻辑轨迹；
- 相邻逻辑轨迹会共享边界航点，因此 `sourceWaypointIds` 可能出现重叠；
- 合并轨迹使用其所有出发航点 `vel` 中最小的正数作为速度上限；
- 没有正数 `vel` 时使用规划配置中的 `MaxVelMag`。

例如：

```text
航点：1(false) -> 2(false) -> 3(true) -> 4(true) -> 5(false)

逻辑轨迹 1：1 -> 2
逻辑轨迹 2：2 -> 3，终点拍照
逻辑轨迹 3：3 -> 4，终点拍照
逻辑轨迹 4：4 -> 5
```

这里的“轨迹”是输出文件中的 `trajectories[]`；每条逻辑轨迹内部还可能包含多个
五次多项式 `polynomials[]`。

## 8. PCD 输入要求

支持 PCD v0.7 的以下模式：

- `DATA ascii`；
- 未压缩的 `DATA binary`。

要求：

- PCD 头必须包含 `FIELDS`、`SIZE`、`TYPE` 和 `DATA`；
- 必须存在 `x`、`y`、`z` 字段，字段顺序不限；
- `COUNT` 缺省时按每个字段 `1` 处理；
- `POINTS` 缺省或为 0 时使用 `WIDTH * HEIGHT`；
- 非有限 XYZ 点会被忽略；
- 所有有效点都会写入体素地图，然后进行障碍膨胀。

不支持：

- `DATA binary_compressed`；
- 不包含 XYZ 的 PCD；
- 点数量为 0 的 PCD；
- PLY、LAS、LAZ 等其他点云格式。

PCD 和航线必须使用完全相同的原点、方向和长度单位。如果一个使用地图坐标，另一个
使用机体或里程计坐标，即使文件都能读取，碰撞报告也没有意义。

## 9. 规划参数

规划配置可以直接以参数对象为根节点，也可以放在 `uav_pla_con` 下：

```json
{
  "uav_pla_con": {
    "VoxelWidth": 0.1,
    "DilateRadius": 0.2
  }
}
```

当前所有下列字段都必须存在：

| 字段 | 典型单位 | 作用 |
|---|---|---|
| `VoxelWidth` | m | 体素边长；越小越精细，但内存和计算量越大 |
| `DilateRadius` | m | 障碍膨胀半径 |
| `MapBound` | m | `[xmin,xmax,ymin,ymax,zmin,zmax]` |
| `RuninDis` | m | 安全走廊生成使用的延伸距离 |
| `SafeBoxSize` | m | 航点附近安全盒尺寸 |
| `MaxVelMag` | m/s | 无有效航点 `vel` 时的默认最大速度 |
| `MaxBdrMag` | rad/s | 最大机体角速度约束 |
| `MaxTiltAngle` | rad | 最大倾角约束 |
| `MinThrust` | 与机载配置一致 | GCOPTER 推力下界 |
| `MaxThrust` | 与机载配置一致 | GCOPTER 推力上界 |
| `VehicleMass` | kg | 飞行器质量 |
| `GravAcc` | m/s^2 | 重力加速度 |
| `HorizDrag` | 模型参数 | 水平阻力参数 |
| `VertDrag` | 模型参数 | 垂直阻力参数 |
| `ParasDrag` | 模型参数 | 寄生阻力参数 |
| `SpeedEps` | 模型参数 | 速度数值稳定项 |
| `WeightT` | 权重 | 轨迹时间代价权重 |
| `ChiVec` | 权重数组 | 五类约束的惩罚权重，至少 5 个值 |
| `SmoothingEps` | 优化参数 | 平滑惩罚参数 |
| `IntegralIntervs` | 个数 | 每段约束积分区间数，必须大于 0 |
| `RelCostTol` | 比例 | 优化器相对代价收敛阈值 |

`MapBound` 每个最大值必须大于对应最小值。体素总数量必须能被当前实现接受；过大的
地图范围配合过小的 `VoxelWidth` 会造成配置失败或大量内存消耗。

最重要的规则是：后端的 `config/planner.json` 必须与机载
`src/uav_plan/config/uav_pla_con.yaml` 保持同步，尤其是：

```text
MapBound, VoxelWidth, DilateRadius,
MaxVelMag, MaxBdrMag, MaxTiltAngle, MinThrust, MaxThrust,
VehicleMass, GravAcc, HorizDrag, VertDrag, ParasDrag, SpeedEps,
WeightT, ChiVec, SmoothingEps, IntegralIntervs, RelCostTol,
RuninDis, SafeBoxSize
```

参数不一致时，Windows 后端生成的轨迹可能与机载重新规划的结果不同。

## 10. 轨迹系数输出

轨迹文件的固定标识为：

```json
{
  "format": "tkfly_trajectory_coefficients_json",
  "version": 1,
  "polynomialDegree": 5,
  "coefficientOrder": ["t5", "t4", "t3", "t2", "t1", "t0"]
}
```

完整结构示例：

```json
{
  "format": "tkfly_trajectory_coefficients_json",
  "version": 1,
  "polynomialDegree": 5,
  "coefficientOrder": ["t5", "t4", "t3", "t2", "t1", "t0"],
  "segmentation": "photo_endpoint_leg_independent_v1",
  "generatedAt": "2026-08-19T04:30:00Z",
  "source": {
    "routeFile": "D:/jobs/TASK_001/input/route.json",
    "pointcloudFile": "D:/data/scenes/scene01/scene01.pcd",
    "plannerConfigFile": "D:/service/config/planner.json"
  },
  "plannerConfig": {},
  "totalDuration": 8.42,
  "trajectories": [
    {
      "trajectoryIndex": 0,
      "trajectoryNumber": 1,
      "sourceWaypointIds": [1, 2, 3],
      "endpointWaypointId": 3,
      "endpointPhoto": false,
      "totalDuration": 8.42,
      "polynomials": [
        {
          "polynomialIndex": 0,
          "polynomialNumber": 1,
          "trajectoryTimeStart": 0.0,
          "trajectoryTimeEnd": 2.15,
          "duration": 2.15,
          "coefficients": [
            [0.001, -0.01, 0.03, 0.0, 0.0, 0.0],
            [0.002, -0.02, 0.04, 0.0, 0.0, 0.0],
            [0.000, 0.000, 0.00, 0.0, 0.0, 1.0]
          ]
        }
      ]
    }
  ]
}
```

`coefficients` 是一个 `3 x 6` 数组，三行依次对应 X、Y、Z。每一行顺序固定为：

```text
[c5, c4, c3, c2, c1, c0]
```

在该多项式局部时间 `t` 上的位置为：

```text
p(t) = c5*t^5 + c4*t^4 + c3*t^3 + c2*t^2 + c1*t + c0
0 <= t <= duration
```

JavaScript 推荐使用 Horner 形式计算，减少重复乘法：

```js
function evaluateAxis(c, t) {
  return ((((c[0] * t + c[1]) * t + c[2]) * t + c[3]) * t + c[4]) * t + c[5];
}

function evaluatePosition(polynomial, localTime) {
  const t = Math.max(0, Math.min(localTime, polynomial.duration));
  return polynomial.coefficients.map((axis) => evaluateAxis(axis, t));
}
```

索引约定：

- `trajectoryIndex`、`polynomialIndex` 从 0 开始，供程序使用；
- `trajectoryNumber`、`polynomialNumber` 从 1 开始，供 UI 展示；
- `trajectoryTimeStart/End` 是多项式在所属逻辑轨迹中的时间范围；
- 多项式自身的局部时间始终从 `0` 开始；
- `totalDuration` 不包含航点停留和拍照耗时。

## 11. 碰撞报告输出

碰撞报告固定标识：

```json
{
  "format": "tkfly_trajectory_collision_report",
  "version": 1
}
```

后端可使用
`schema/collision_report.schema.json` 对版本 1 报告进行 JSON Schema 校验。

报告顶层结构：

```json
{
  "format": "tkfly_trajectory_collision_report",
  "version": 1,
  "generatedAt": "2026-08-19T04:30:01Z",
  "collisionFree": false,
  "source": {
    "routeFile": "...",
    "pointcloudFile": "...",
    "plannerConfigFile": "..."
  },
  "sampling": {
    "periodSec": 0.02,
    "boundaryRefinementIterations": 24,
    "samplesIncluded": true
  },
  "map": {
    "voxelWidth": 0.1,
    "dilateRadius": 0.2,
    "bounds": [-10, 100, -50, 50, -1, 10],
    "finitePointCount": 245811
  },
  "summary": {
    "trajectoryCount": 4,
    "polynomialCount": 19,
    "totalDuration": 31.25,
    "checkedSampleCount": 1582,
    "collisionSampleCount": 28,
    "collisionIntervalCount": 2
  },
  "indexing": {
    "zeroBasedFields": ["trajectoryIndex", "polynomialIndex"],
    "oneBasedFields": ["trajectoryNumber", "polynomialNumber"]
  },
  "collisionIntervals": []
}
```

### 11.1 碰撞状态

采样点有四种内部状态，其中后三种都判定为碰撞：

| `voxelState` | 含义 | 是否碰撞 |
|---|---|---:|
| `unoccupied` | 位于地图内，且体素为空 | 否 |
| `occupied` | 命中原始 PCD 占据体素 | 是 |
| `dilated` | 命中障碍膨胀后的安全边界 | 是 |
| `outside_map` | 超出 `MapBound` | 是 |

`collisionIntervals[].voxelStates` 只会包含实际碰撞状态，不会包含
`unoccupied`。

### 11.2 碰撞区间

一个碰撞区间示例：

```json
{
  "trajectoryIndex": 3,
  "trajectoryNumber": 4,
  "polynomialIndex": 2,
  "polynomialNumber": 3,
  "sourceWaypointIds": [4, 5, 6, 7, 8, 9],
  "missionTime": {"start": 12.58, "end": 12.93},
  "trajectoryTime": {"start": 4.10, "end": 4.45},
  "polynomialTime": {"start": 0.0, "end": 0.35},
  "startPosition": [6.80, 1.06, 1.06],
  "endPosition": [7.08, 1.07, 1.05],
  "bounds": {
    "min": [6.80, 1.06, 1.05],
    "max": [7.08, 1.07, 1.06]
  },
  "collisionSampleCount": 19,
  "voxelStates": ["dilated"],
  "samples": [
    {
      "missionTime": 12.58,
      "trajectoryTime": 4.10,
      "polynomialTime": 0.0,
      "position": [6.80, 1.06, 1.06],
      "voxelState": "dilated"
    }
  ]
}
```

时间字段的含义：

- `polynomialTime`：相对于当前多项式起点；
- `trajectoryTime`：相对于当前逻辑轨迹起点；
- `missionTime`：从第一条逻辑轨迹开始累计；
- 所有时间单位均为秒。

每个区间只属于一个确定的 `trajectoryIndex + polynomialIndex`。如果碰撞跨越多项式
边界，报告会拆成两个区间；同一个多项式内如果中间恢复安全，之后再次碰撞，也会生成
多个区间。

采样时间不是简单地丢弃尾数。对每个多项式，工具使用
`ceil(duration / periodSec)` 等分整个时长，因此实际采样间隔不会大于请求的周期。
检测到安全/碰撞切换后，会在相邻采样时间之间执行 24 次二分查询，以细化报告中的
起止时间和位置。

`maxCollisionSamples` 是整次任务所有逻辑轨迹和多项式共享的总上限，不是单个多项式
上限。航线很长或者采样周期很小时，需要相应调大；同时应评估执行时间和内存占用。

### 11.3 前端可视化建议

后端可以直接向前端发送：

- `trajectoryIndex`、`polynomialIndex`：定位完整轨迹中的具体多项式；
- `polynomialTime.start/end`：在系数文件中重新采样该区间；
- `startPosition/endPosition`：绘制区间端点；
- `bounds`：聚焦相机或绘制包围框；
- `voxelStates`：区分原始障碍、膨胀区和越界；
- `samples[].position`：绘制红色碰撞折线。

推荐展示流程：

1. 使用轨迹系数绘制完整轨迹；
2. 使用 `collisionIntervals` 标红对应区间；
3. 使用 `sourceWaypointIds` 高亮相关原始航点；
4. 点击碰撞项时，根据 `bounds` 调整相机；
5. UI 文案使用从 1 开始的 `trajectoryNumber` 和 `polynomialNumber`。

如果前端可以利用系数按时间重新采样，建议请求：

```json
{"includeCollisionSamples": false}
```

此时每个区间仍保留时间范围、端点和包围盒，但 `samples` 字段会被直接省略，可以显著
减小 HTTP/WebSocket 返回体积。

## 12. Node.js 后端接入

### 12.1 推荐的进程调用方式

必须使用 `execFile`、`spawn` 或其他参数数组 API，不要拼接 shell 命令。下面是一个
包含退出码、超时和输出文件读取的示例：

```js
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function parseStatus(stdout, fallback) {
  const text = stdout?.trim();
  if (!text) return { ok: false, error: fallback };
  try {
    return JSON.parse(text);
  } catch {
    return { ok: false, error: `invalid CLI stdout: ${text}` };
  }
}

export async function optimizeAndCheck({ executable, requestFile }) {
  let stdout = "";
  let stderr = "";

  try {
    ({ stdout, stderr } = await execFileAsync(
      executable,
      ["--request", requestFile],
      {
        windowsHide: true,
        timeout: 120_000,
        maxBuffer: 8 * 1024 * 1024,
      },
    ));
  } catch (processError) {
    const status = parseStatus(
      processError.stdout,
      processError.stderr || processError.message,
    );
    const error = new Error(status.error || "trajectory process failed");
    error.exitCode = processError.code;
    error.stderr = processError.stderr;
    throw error;
  }

  const status = parseStatus(stdout, stderr || "empty CLI response");
  if (!status.ok) throw new Error(status.error || "trajectory process failed");

  const [trajectory, collisionReport] = await Promise.all([
    readFile(status.trajectoryOutput, "utf8").then(JSON.parse),
    readFile(status.collisionReportOutput, "utf8").then(JSON.parse),
  ]);

  return {
    ok: true,
    collisionFree: collisionReport.collisionFree,
    status,
    trajectory,
    collisionReport,
  };
}
```

仓库中的 `examples/node-service.mjs` 提供了更精简的 Promise 封装版本。

### 12.2 建议的后端任务目录

每次请求使用独立目录，避免并发覆盖：

```text
trajectory-jobs/
`-- TASK_ROUTE_A1B2C3/
    |-- request.json
    |-- input/
    |   `-- route.route.json
    |-- output/
    |   |-- route.trajectory.json
    |   `-- route.collision_report.json
    `-- process.log
```

大型场景 PCD 不需要为每个任务复制。可以由后端按 `sceneId` 在只读场景目录中查找，
再把绝对路径写入请求文件：

```text
scene-data/<sceneId>/<sceneId>.pcd
```

### 12.3 建议的 HTTP 处理流程

本工具没有内置 HTTP API。后端可按以下流程包装：

1. 校验用户身份、场景权限和航线 JSON 大小；
2. 根据服务端场景记录查找 PCD，不能信任客户端提供的 PCD 路径；
3. 创建唯一任务目录；
4. 将航线写入任务目录；
5. 由服务端生成 `request.json`；
6. 将任务放入限制并发数的工作队列；
7. 使用子进程执行 CLI，并设置超时；
8. 解析状态 JSON；
9. 校验碰撞报告的 `format` 和 `version`；
10. 保存轨迹文件，向前端返回碰撞摘要和可视化数据。

建议把“工具执行成功”和“轨迹安全”作为两个不同状态：

```json
{
  "process": "success",
  "collisionFree": false,
  "trajectoryAccepted": false,
  "collisionIntervals": []
}
```

不要因为 CLI 返回退出码 `0` 就直接把轨迹标记为可用。

### 12.4 生产环境安全要求

后端必须实施以下限制：

- 所有输入和输出路径必须经过规范化，并限制在配置的数据根目录内；
- 不允许客户端直接指定任意本机路径；
- 使用 `execFile`/`spawn` 参数数组，禁止通过 shell 执行拼接字符串；
- 限制航线 JSON 和 PCD 文件大小；
- 限制 `collisionSamplePeriodSec` 的最小值，防止产生过多采样；
- 限制 `maxCollisionSamples` 的最大值；
- 每个任务设置墙钟超时，并在超时后终止子进程；
- 使用工作队列限制同时运行的优化器数量；
- 为每个任务使用不同输出目录；
- 定期清理失败任务的 `.tmp` 文件和过期任务目录；
- 将 `stderr`、退出码和请求 ID 一起记录，便于定位问题。

GCOPTER 优化和体素地图构建都是 CPU/内存密集型工作，不应直接无限并发地运行在
HTTP 请求线程中。

## 13. C++ 静态库接入

希望直接嵌入 C++ 后端时，可以链接 CMake 目标 `tkfly_trajectory`，公共头文件为：

```cpp
#include <tkfly/trajectory_toolkit.hpp>
```

基本调用示例：

```cpp
#include <filesystem>
#include <iostream>
#include <string>

#include <tkfly/trajectory_toolkit.hpp>

int main() {
  namespace trajectory = tkfly::trajectory;

  trajectory::CompileOptions options;
  options.route_file = "data/scene.route.json";
  options.pointcloud_file = "data/scene.pcd";
  options.planner_config_file = "config/planner.json";
  options.collision_sample_period_sec = 0.02;
  options.max_collision_samples = 1000000;
  options.include_collision_samples = false;

  trajectory::CompileResult result;
  std::string error;
  if (!trajectory::CompileAndCheck(options, &result, &error)) {
    std::cerr << error << '\n';
    return 1;
  }

  const auto coefficients = trajectory::BuildTrajectoryJson(options, result);
  const auto report = trajectory::BuildCollisionReportJson(options, result);

  if (!trajectory::WriteJsonFile("output/scene.trajectory.json",
                                 coefficients, &error) ||
      !trajectory::WriteJsonFile("output/scene.collision_report.json",
                                 report, &error)) {
    std::cerr << error << '\n';
    return 1;
  }

  return result.collision_free() ? 0 : 10;
}
```

注意最后的退出码 `10` 只是示例服务自己的策略；工具 CLI 对检测到碰撞仍返回 `0`。

## 14. 常见错误

### `route, pointcloud and planner config paths are required`

请求缺少三个必需输入路径之一，或者字段名拼写错误。

### `route JSON must contain a 'waypoints' array`

航线外层结构不属于支持的三种格式，或者 `waypoints` 不是数组。

### `route needs at least two waypoints`

轨迹至少需要起点和终点。

### `yaw must be within [-180, 180] degrees`

航点 yaw 超出约定范围。当前 yaw 虽不参与位置优化，但仍执行协议合法性检查。

### `unsupported PCD DATA mode 'binary_compressed'`

当前工具不支持压缩 PCD。需要在数据生产阶段输出 `ascii` 或未压缩 `binary`。

### `PCD must contain x, y and z fields`

点云字段不完整，或者文件不是标准 PCD。

### `configured voxel map dimensions are invalid or too large`

`MapBound` 范围过大、`VoxelWidth` 过小，或者边界本身无效。

### `safe corridor generation failed`

航点、地图边界或障碍环境无法生成有效安全走廊。检查航点是否位于地图内、起终点是否
落在障碍中，以及 `DilateRadius`、`RuninDis`、`SafeBoxSize` 是否合理。

### `trajectory N optimization failed`

第 `N` 条逻辑轨迹优化失败，其中 `N` 从 0 开始。后面的错误文本会进一步说明是
GCOPTER 设置、优化还是端点校验失败。

### `collision scan exceeds max_collision_samples`

整条任务需要的采样数超过请求上限。可以增大 `maxCollisionSamples`，提高采样周期，
或者拆分航线。不要在没有资源限制的情况下无限增大上限。

### `collisionFree: false`

这不是程序错误。读取 `collisionIntervals`，根据轨迹、多项式和时间范围展示碰撞位置，
然后要求用户修改航线或规划参数。

### `cannot finalize output`

通常是输出目录权限、同名文件被其他程序占用、跨文件系统重命名或磁盘空间问题。

## 15. 版本兼容

后端读取输出文件时必须同时检查 `format` 和 `version`：

```js
if (
  report.format !== "tkfly_trajectory_collision_report" ||
  report.version !== 1
) {
  throw new Error("unsupported collision report version");
}
```

读取轨迹文件也应执行同样检查：

```js
if (
  trajectory.format !== "tkfly_trajectory_coefficients_json" ||
  trajectory.version !== 1
) {
  throw new Error("unsupported trajectory format version");
}
```

未来增加可选字段时，同一版本可能保留向后兼容扩展。后端不应因为出现未知字段而拒绝
整个报告；当字段语义或系数格式发生不兼容变化时，工具会提升 `version`。

## 16. 许可与第三方代码

工具使用 Eigen3、nlohmann-json、OMPL，以及目录内附带的 GCOPTER/体素地图相关代码。
部署和再分发前请阅读 `THIRD_PARTY_NOTICES.md`，并按各依赖许可证保留必要声明。
