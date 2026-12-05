# 开源复用与许可

- MeetingCopilot：`https://github.com/JWM0203/MeetingCopilot`，参考上游提交 `a756ec22b288913a821a4b0a34d332b3da4d2176`，Apache-2.0。`app/audio/capture.js`、`app/audio/pcm-worklet.js`、`app/asr.cjs` 改编自采集与阿里云实时识别代码；增加时间轴、尾帧刷新、异步写盘确认、任务状态、句 ID 与字词时间戳。完整许可证见 `third_party/MeetingCopilot-LICENSE`。
- Meet2Notes：`https://github.com/estebanstifli/Meet2Notes`，commit `5a9fb849338888fbfe7c3a897dc2d7f375f92a3d`，MIT，Copyright (c) 2026 Meet2Notes contributors。`app/diarize.py` 的 Sherpa 配置及 `tools/setup_models.py` 的模型选择和下载流程改编自 `adapters/diarization/sherpa_onnx.py`；采用独立常驻进程与 JSON-lines 通信。完整许可证见 `third_party/Meet2Notes-LICENSE`。
- Sherpa-ONNX：`https://github.com/k2-fsa/sherpa-onnx`，Apache-2.0，通过 Python 包使用其现成分段、声纹和聚类实现，不自行实现识别算法。
- UI 布局参考 Meetily 的分栏与 Meet2Notes 的会议导航；本项目没有复制它们的商标和图片，UI 原型代码在本项目中编写。
- 模型权重分别来自 Sherpa-ONNX 官方 release 中的 pyannote segmentation 3.0 与 3D-Speaker 中文 ERes2Net；权重许可与应用代码许可独立，分发前应保留各模型的来源和适用许可。下载地址及下载文件 SHA-256 写在 `models/diarization/download-manifest.json`，模型不提交 Git。

未直接采用整套 Meet2Notes/Tauri：本项目使用 Electron 采集与 Fun-ASR 双向流式配置，整套上游的转写调度与界面后端耦合会增加替换成本。本版复用其成熟音频／识别模块，补充必要的会议持久化、时间轴对齐和总结编排。

悬浮录音设计参考（仅交互参考，未复制第三方代码）：
- https://github.com/ai-generated-001/meetingRecorder （Windows 可拖拽字幕浮层）
- https://github.com/halinskiy/Corder （录音 HUD / waveform）
原生窗口交互直接复用已使用的 Electron BrowserWindow 和 app-region：
https://www.electronjs.org/docs/latest/tutorial/custom-window-interactions
