# 腾讯会议 - 语音转文字服务

## 技术方案

使用 OpenAI Whisper 进行语音识别转写。

### 环境要求
- Python 3.9+
- CUDA (可选，用于 GPU 加速)

### 安装依赖

```bash
pip install -r requirements.txt
```

### 运行服务

```bash
# CPU 模式
python app.py

# GPU 模式 (需要 CUDA)
CUDA_VISIBLE_DEVICES=0 python app.py
```

### API 接口

#### 健康检查
```
GET /health
```

#### 转写音频
```
POST /transcribe
Content-Type: application/json

{
    "audio": "base64编码的音频数据",
    "format": "wav/mp3/opus",
    "language": "zh/en/auto"
}
```

#### 流式转写
```
POST /transcribe-stream
Content-Type: application/json

{
    "chunks": ["base64音频块1", "base64音频块2"],
    "language": "zh/en/auto"
}
```

### 模型选择

在 `app.py` 中修改 `whisper.load_model()` 的参数:

- `tiny` - 最快，最不准确
- `base` - 快，较好的准确率 (默认)
- `small` - 较慢，更准确
- `medium` - 慢，更准确
- `large` - 最慢，最高准确率
