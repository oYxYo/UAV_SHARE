# MediaMTX（Windows）

媒体网关：单路拉 UAV RTSP，扇出 WebRTC（WHEP）与任务录像。

## 文件

- `mediamtx.exe`：官方 Windows 二进制（不进 git）
- `mediamtx.uav.yml`：本仓库使用的配置（API `:9997`，WebRTC `:8889`，调试 RTSP `:8555`）

将官方 zip 中的 `mediamtx.exe` 放到本目录。打包发布时拷到：

```text
uav-server.exe
tools/
  mediamtx/
    mediamtx.exe
    mediamtx.uav.yml
```

## 端口

| 服务 | 地址 | 说明 |
| --- | --- | --- |
| Control API / metrics | `127.0.0.1:9997` / `:9998` | 仅本机，由 Node 调用 |
| WebRTC / WHEP | `:8889` | 浏览器播放 `http://host:8889/<path>/whep` |
| ICE UDP | `:8189` | WebRTC 主机候选 |
| RTSP 出口 | `:8555` | VLC 调试。UAV 可见光是 `:8554`，红外是 `:8556`，都在飞机上 |

## 手动启动

```powershell
.\mediamtx.exe .\mediamtx.uav.yml
```

正常情况下由 Node Server 在启动时拉起，退出时停止。可用 `MEDIAMTX_ENABLED=0` 关闭。
