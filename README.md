# 赛博鱼缸 · Cyber Aquarium APP (PWA v2)

安卓手机通过 BLE 直连 ESP32-S3 赛博鱼缸的控制台（Web Bluetooth + PWA，仅需 HTTPS 静态托管）。

## 功能
- **首页**：设备状态条、128×128 像素鱼缸预览（长按/点 ⤢ 全屏 2×/3×/4× 整数倍最近邻放大）、2×2 快捷卡、翻肚告警
- **控制**：灯光色块/亮度/模式、动画速度、鱼群数量 1–12、气泡/水波、喂食（二次确认）
- **传感器**：加速度/陀螺仪三轴、姿态水平仪、摇晃强度、校准抽屉、灵敏度、手势映射（10Hz 限帧刷新）
- **场景**：深海静默 / 霓虹派对 / 赛博风暴 / 喂食时间 / 夜间模式，支持收藏与自定义
- **设置**：BLE 连接、WiFi 配网（固件暂不支持运行时配网）、设备信息、OTA 版本检查、运行日志、恢复出厂

所有命令带「发送中 → 已生效 / 失败可重试」反馈（ACK id 匹配，1.5s 超时重试 1 次）；断连显示离线横幅并自动重连。

## 使用
1. 仓库 **Settings → Pages**：Source 选 `Deploy from a branch`，Branch `main` + `/ (root)` → Save。
2. 部署完成后用安卓 Chrome 打开 `https://xiaozhi-ceshi.github.io/cyber-aquarium-app/` → 「添加到主屏幕」。
3. 配合固件 v1.5（见 `firmware/`）：BLE 广播名 `CyberAquarium`，Nordic UART Service，JSON 指令。

> 预览画面为前端 Canvas 按设备状态模拟的像素动画（固件未推送真实帧流），控制后同步变化。
