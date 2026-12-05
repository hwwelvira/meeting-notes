# 服务配置

在软件设置界面填写凭据，不要把密钥写进源码、截图或提交记录。

## 阿里云实时语音识别

- 模型：fun-asr-realtime。
- 北京 WebSocket 地址：wss://dashscope.aliyuncs.com/api-ws/v1/inference。
- 使用百炼普通按量计费 API Key；Key、模型权限和服务地域必须匹配。

## 可选会后分人

- 模型：fun-asr，复用实时识别的 Key。
- 北京 HTTP 根地址：https://dashscope.aliyuncs.com/api/v1。
- 新加坡 HTTP 根地址：https://dashscope-intl.aliyuncs.com/api/v1。
- 支持业务空间专属域名；必须与 Key 的地域一致。
- 开启后会将完整混合录音上传到服务端，单独产生识别用量。
- 临时上传仅适用于开发验证；生产环境应接入稳定对象存储。

## AI 总结

填写 HTTPS API 根地址、模型名和自己的 API Key。接口应支持 /chat/completions。
确认转写将发送至配置的总结服务，文本内容本身也属于会议数据。

官方资料：
- https://help.aliyun.com/zh/model-studio/get-api-key
- https://help.aliyun.com/zh/model-studio/fun-asr-client-events
- https://help.aliyun.com/zh/model-studio/fun-asr-recorded-speech-recognition-http-api
- https://help.aliyun.com/zh/model-studio/get-temporary-file-url
- https://help.aliyun.com/zh/model-studio/model-pricing
