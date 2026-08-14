# Flow - 语音转文字服务（可选组件）

使用 OpenAI Whisper 进行语音识别转写。**免登录开会不需要本服务**；只有走后端登录链路、开启"转录"功能时才需要。

### 环境要求
- Python 3.10+
- 首次运行会下载 Whisper 模型（base 约 140MB，请保持网络畅通）

### 安装与运行（推荐 venv，避免污染系统 Python）

```bash
cd flask-service
python3 -m venv .venv        # 仓库内已建好的话跳过
source .venv/bin/activate
pip install -r requirements.txt     # 国内可加 -i https://pypi.tuna.tsinghua.edu.cn/simple
PORT=5100 python app.py
```

> **macOS 注意**：默认 5000 端口被系统"隔空播放接收器"（AirPlay Receiver）占用，
> 务必用 `PORT=5100` 启动（前端 `FLASK_SERVICE_URL` 已指向 5100）。

GPU 加速（可选）：`CUDA_VISIBLE_DEVICES=0 python app.py`（无 CUDA 自动走 CPU；macOS 恒为 CPU）。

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
