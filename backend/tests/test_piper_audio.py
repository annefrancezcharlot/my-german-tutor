import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("DATABASE_URL", "sqlite:////tmp/german_piper_audio_tests.db")
os.environ.setdefault("OPENAI_API_KEY", "test-key")

from routers import audio as audio_router
from services import audio_service


def test_default_speech_model_is_piper_and_returns_wav(monkeypatch):
    monkeypatch.setattr(audio_router, "require_user_rate_limit", lambda *args: None)
    captured = {}

    def fake_piper(text, voice_name):
        captured["voice_name"] = voice_name
        return b"RIFFpiper"

    monkeypatch.setattr(audio_service, "synthesize_piper_speech", fake_piper)

    response = audio_router.speech(
        audio_router.SpeechRequest(text="Ich habe der Buch gelesen."),
        current_user=SimpleNamespace(id="user-1"),
    )

    assert audio_service.AUDIO_MODELS["speech"].startswith(audio_service.PIPER_PREFIX)
    assert captured["voice_name"] == audio_service.AUDIO_MODELS["speech"].removeprefix("piper:")
    assert response.status_code == 200
    assert response.media_type == "audio/wav"
    assert response.body == b"RIFFpiper"
    assert response.headers["content-disposition"] == 'inline; filename="speech.wav"'


def test_piper_rejects_voices_that_are_not_enabled(monkeypatch):
    monkeypatch.setattr(audio_router, "require_user_rate_limit", lambda *args: None)
    monkeypatch.setattr(
        audio_service,
        "synthesize_piper_speech",
        lambda *args: pytest.fail("must not load or download an unknown voice"),
    )

    with pytest.raises(HTTPException) as exc_info:
        audio_router.speech(
            audio_router.SpeechRequest(text="Hallo", model="piper:en_US-lessac-medium"),
            current_user=SimpleNamespace(id="user-1"),
        )

    assert exc_info.value.status_code == 400
