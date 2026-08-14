"""
腾讯会议 - 语音转文字服务
使用 Whisper 进行实时语音转写
"""

import os
import sys


def _ensure_venv():
    """`python app.py` 自举：系统 Python 没装依赖时，自动切换到项目内 .venv 重 exec。
    用户不该需要记住"要用哪个 python"——入口自己兜底。"""
    try:
        import flask, flask_cors, whisper, torch  # noqa: F401
        return  # 依赖齐全（已在 .venv 或全局装好），直接跑
    except ModuleNotFoundError:
        venv_py = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.venv', 'bin', 'python')
        already = os.environ.get('FLOW_BOOTSTRAPPED') == '1'
        if already or not os.path.exists(venv_py):
            raise  # 已重入过或无 .venv 可切：抛出原始错误，别死循环
        os.environ['FLOW_BOOTSTRAPPED'] = '1'
        print(f"[bootstrap] 当前 Python 缺少依赖，切换到项目虚拟环境: {venv_py}", flush=True)
        os.execv(venv_py, [venv_py, os.path.abspath(__file__), *sys.argv[1:]])


_ensure_venv()

import base64
import json
import time
import threading
from flask import Flask, request, jsonify
from flask_cors import CORS
import whisper
import numpy as np
import torch

app = Flask(__name__)
CORS(app)

# 全局模型（单例）
model = None
model_lock = threading.Lock()

def get_model():
    global model
    if model is None:
        with model_lock:
            if model is None:
                print("Loading Whisper model...")
                model = whisper.load_model("base", device="cuda" if torch.cuda.is_available() else "cpu")
                print("Whisper model loaded!")
    return model


@app.route('/health', methods=['GET'])
def health():
    return jsonify({"status": "ok", "service": "txhy-transcription"})


@app.route('/transcribe', methods=['POST'])
def transcribe():
    """
    接收音频数据并转写为文字

    请求体:
    {
        "audio": "base64编码的音频数据",
        "format": "wav/mp3/opus",
        "language": "zh/en/auto"
    }
    """
    try:
        data = request.get_json()
        audio_base64 = data.get('audio')
        audio_format = data.get('format', 'wav')
        language = data.get('language', 'auto')

        if not audio_base64:
            return jsonify({"error": "audio data is required"}), 400

        # 解码音频
        audio_bytes = base64.b64decode(audio_base64)

        # 保存临时文件
        temp_dir = "/tmp/whisper_audio"
        os.makedirs(temp_dir, exist_ok=True)
        temp_file = os.path.join(temp_dir, f"audio_{int(time.time() * 1000)}.{audio_format}")
        with open(temp_file, 'wb') as f:
            f.write(audio_bytes)

        try:
            # 加载并转写
            whisper_model = get_model()

            # 如果是 opus 格式，需要转换
            if audio_format == 'opus':
                # Whisper 直接支持 opus，但需要指定格式
                result = whisper_model.transcribe(
                    temp_file,
                    language=None if language == 'auto' else language,
                    task="transcribe"
                )
            else:
                result = whisper_model.transcribe(
                    temp_file,
                    language=None if language == 'auto' else language,
                    task="transcribe"
                )

            return jsonify({
                "text": result["text"].strip(),
                "language": result.get("language", "unknown"),
                "segments": [
                    {
                        "start": seg["start"],
                        "end": seg["end"],
                        "text": seg["text"]
                    }
                    for seg in result.get("segments", [])
                ]
            })

        finally:
            # 清理临时文件
            if os.path.exists(temp_file):
                os.remove(temp_file)

    except Exception as e:
        print(f"Transcription error: {e}")
        return jsonify({"error": str(e)}), 500


@app.route('/transcribe-stream', methods=['POST'])
def transcribe_stream():
    """
    流式转写接口（适用于实时语音流）
    接收分片的音频数据
    """
    try:
        data = request.get_json()
        audio_chunks = data.get('chunks', [])
        language = data.get('language', 'auto')

        if not audio_chunks:
            return jsonify({"error": "audio chunks is required"}), 400

        # 合并音频块
        combined_audio = b''.join([base64.b64decode(chunk) for chunk in audio_chunks])

        # 保存临时文件
        temp_dir = "/tmp/whisper_audio"
        os.makedirs(temp_dir, exist_ok=True)
        temp_file = os.path.join(temp_dir, f"stream_{int(time.time() * 1000)}.wav")
        with open(temp_file, 'wb') as f:
            f.write(combined_audio)

        try:
            whisper_model = get_model()
            result = whisper_model.transcribe(
                temp_file,
                language=None if language == 'auto' else language,
                task="transcribe"
            )

            return jsonify({
                "text": result["text"].strip(),
                "language": result.get("language", "unknown")
            })
        finally:
            if os.path.exists(temp_file):
                os.remove(temp_file)

    except Exception as e:
        print(f"Stream transcription error: {e}")
        return jsonify({"error": str(e)}), 500


if __name__ == '__main__':
    # 默认 5100：macOS 的 AirPlay 接收器占用 5000（与 SFU 让开 7000 同理）
    port = int(os.environ.get('PORT', 5100))
    app.run(host='0.0.0.0', port=port, debug=False, threaded=True)
