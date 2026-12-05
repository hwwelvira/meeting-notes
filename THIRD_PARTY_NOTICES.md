# 第三方代码与设计参考

## 改编的代码

- [MeetingCopilot](https://github.com/JWM0203/MeetingCopilot)，参考提交 `a756ec22b288913a821a4b0a34d332b3da4d2176`，Apache-2.0。
  `app/audio/capture.js`、`app/audio/pcm-worklet.js`、`app/asr.cjs` 改编自其音频采集与阿里云实时识别代码；修改包括时间轴、尾帧刷新、异步写盘确认、任务状态、句 ID 与字词时间戳。相关文件保留改编说明，完整许可证见 [MeetingCopilot-LICENSE](third_party/MeetingCopilot-LICENSE)。

## 软件依赖

应用使用 Electron、ws，开发测试使用 Playwright。依赖版本见 `package.json` 与 `package-lock.json`；各依赖及其传递依赖的许可证以安装包内的 LICENSE / NOTICE 为准，分发安装包时应保留相应许可文件。本文件不是所有传递依赖的完整清单。

## 界面与交互参考

以下仅为设计参考，未复制其产品组件代码、商标或图片：

- [Meetily](https://github.com/Zackriya-Solutions/meetily)：分栏布局。
- [Meet2Notes](https://github.com/estebanstifli/Meet2Notes)：会议导航与人物管理界面。
- [meetingRecorder](https://github.com/ai-generated-001/meetingRecorder)：Windows 可拖拽字幕浮层。
- [Corder](https://github.com/halinskiy/Corder)：录音浮窗与波形展示。

窗口功能基于 Electron BrowserWindow，参考 [Electron 窗口交互文档](https://www.electronjs.org/docs/latest/tutorial/custom-window-interactions)。

## 语音服务

实时转写调用 `fun-asr-realtime`，会后分人调用云端 `fun-asr`。本项目不分发模型权重，不再包含或调用旧的本地说话人模型及其 Python 实验模块。云端 API 的使用与计费遵循服务提供方的条款。

本文件说明第三方来源，不为项目自有代码另行授予开源许可证。历史提交中的旧模块及许可声明保留在 Git 历史中。
