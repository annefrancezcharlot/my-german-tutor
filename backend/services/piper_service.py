"""German text-to-speech with Piper, a free model that runs on this server.

Voice files are stored in PIPER_VOICE_DIR (default: backend/piper_voices/) and are
downloaded automatically the first time a voice is used.
"""
import io
import logging
import os
import threading
import wave
from pathlib import Path

from piper import PiperVoice
from piper.download_voices import download_voice

logger = logging.getLogger(__name__)

VOICE_DIR = Path(
    os.getenv("PIPER_VOICE_DIR", Path(__file__).resolve().parents[1] / "piper_voices")
)

_voices: dict[str, PiperVoice] = {}
_load_lock = threading.Lock()


def _get_voice(voice_name: str) -> PiperVoice:
    """Load a voice once and keep it in memory; download it first if it's missing."""
    with _load_lock:
        if voice_name not in _voices:
            model_path = VOICE_DIR / f"{voice_name}.onnx"
            config_path = VOICE_DIR / f"{voice_name}.onnx.json"
            if not model_path.exists() or not config_path.exists():
                logger.info("piper.download_voice voice=%s dir=%s", voice_name, VOICE_DIR)
                VOICE_DIR.mkdir(parents=True, exist_ok=True)
                download_voice(voice_name, VOICE_DIR)
            _voices[voice_name] = PiperVoice.load(model_path)
            logger.info("piper.voice_loaded voice=%s", voice_name)
        return _voices[voice_name]


def synthesize_piper_speech(text: str, voice_name: str) -> bytes:
    """Return the spoken text as a complete WAV file."""
    voice = _get_voice(voice_name)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav_file:
        voice.synthesize_wav(text, wav_file)
    return buffer.getvalue()
