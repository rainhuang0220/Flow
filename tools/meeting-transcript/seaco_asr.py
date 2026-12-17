"""Optional offline FunASR path. Reuse Flow's single-source/clock validation."""

import os
from types import SimpleNamespace

from memory_asr import MemoryASR


class SeacoASR(MemoryASR):
    engine = "FunASR · SeACo（实验）"

    def recognize(self, pcm):
        os.environ.update(HF_HUB_OFFLINE="1", MODELSCOPE_OFFLINE="1", OMP_NUM_THREADS="3")
        import numpy as np

        if self.model is None:
            from funasr import AutoModel

            self.model = AutoModel(
                model=str(self.path / "seaco"),
                vad_model=str(self.path / "fsmn-vad"),
                punc_model=str(self.path / "ct-punc"),
                device="cpu",
                ncpu=3,
                disable_update=True,
                disable_pbar=True,
                trust_remote_code=False,
            )
        audio = np.frombuffer(pcm, dtype="<i2").astype("float32") / 32768
        output = self.model.generate(input=audio, batch_size_s=30, sentence_timestamp=True, hotword="")
        if not output:
            return []
        # Do not infer timestamps from the duration or assign a speaker from
        # model text. MemoryASR checks the time range before binding the turn.
        return [
            SimpleNamespace(start=item["start"] / 1000, end=item["end"] / 1000, text=item["text"])
            for item in output[0].get("sentence_info", [])
        ]
