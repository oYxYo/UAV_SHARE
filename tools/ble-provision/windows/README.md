# Windows BLE 配网 Sidecar

该程序作为 BLE Central 扫描候选机（名字 `UAV-*` **或** 广告含 Service
`fff0`），通过 FFF1 写入 Wi-Fi 配置，并从 FFF2 Notify 接收配网状态。
stdin/stdout 使用一行一条 JSON 的 NDJSON 协议。

Windows 上连接前会先 `find_device_by_address` / `discover` 拿到 `BLEDevice`，
避免 WinRT 对裸 MAC 字符串报 `device_not_found`。

## 开发运行

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
.\.venv\Scripts\python .\ble_provision_sidecar.py --scan-once
```

守护模式由 Server 自动启动，也可手动验证：

```powershell
'{"type":"scan","requestId":"scan-1","timeoutSeconds":5}' |
  .\.venv\Scripts\python .\ble_provision_sidecar.py
```

配网命令格式：

```json
{"type":"provision","requestId":"p-1","address":"BLE device address","ssid":"Factory-WiFi","password":"secret","security":"wpa2","timeoutSeconds":90}
```

stdout 只输出协议事件；诊断写入 stderr。任何输出都不会包含 Wi-Fi 密码。

## 打包

```powershell
.\.venv\Scripts\python -m pip install pyinstaller
.\.venv\Scripts\pyinstaller --onefile --name ble-provision .\ble_provision_sidecar.py
```

将 `dist\ble-provision.exe` 放到 `uav-server.exe` 同目录的
`tools\ble-provision.exe`，或通过 `BLE_SIDECAR_PATH` 指定。
