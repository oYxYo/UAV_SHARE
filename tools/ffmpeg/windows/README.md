# ffmpeg（Windows）

任务录像停录时，用这份私有 `ffmpeg.exe` 把 MediaMTX 的 MPEG-TS 分片转成 MP4。不写入系统 PATH，也不替换机器上已有的 ffmpeg。

`ffmpeg.exe` 不进 git。打包前由 `scripts/fetch-ffmpeg.js` 下载 BtbN 的 Windows x64 GPL 静态构建。

- 开发与 Electron：`tools/ffmpeg/windows/ffmpeg.exe`
- `uav-server.exe`：与 exe 同级的 `tools/ffmpeg/ffmpeg.exe`
