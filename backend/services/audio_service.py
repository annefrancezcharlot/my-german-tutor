import os
from openai import OpenAI
from pathlib import Path
from dotenv import load_dotenv
from services.gradio_swiss_service import synthesize_swiss_german_speech
from services.piper_service import synthesize_piper_speech

env_path = Path(__file__).resolve().parents[1] / ".env"
load_dotenv(env_path)

client = OpenAI(api_key=os.getenv("OPENAI_API_KEY"))

# Which model each audio task uses. Change a value here to switch that task's model.
AUDIO_MODELS = {
    # Learner recordings -> text (exercises, pronunciation feedback).
    # gpt-4o-transcribe is deprecated (shuts down 2027-02-26). Its replacement
    # gpt-transcribe corrected learner mistakes in tests (e.g. "der Buch" -> "das Buch")
    # even when asked not to, so test it with real recordings before switching.
    "transcription": "gpt-4o-transcribe",
    # Live transcript of the learner during voice conversations, used for later analysis.
    "realtime_transcription": "gpt-4o-transcribe",
    # Text -> speech. "piper:<voice>" runs the free Piper model on this server (voices:
    # https://huggingface.co/rhasspy/piper-voices). An OpenAI TTS model name also works
    # until OpenAI shuts gpt-4o-mini-tts down on 2027-01-06.
    "speech": "piper:de_DE-thorsten-high",
    # Voice conversation partner. Can be overridden with OPENAI_REALTIME_MODEL in .env.
    "realtime_conversation": os.getenv("OPENAI_REALTIME_MODEL", "gpt-realtime-2.1-mini"),
}

PIPER_PREFIX = "piper:"


def returns_wav(model: str | None) -> bool:
    """True for speech models that return a complete WAV file instead of an MP3 stream."""
    model = model or AUDIO_MODELS["speech"]
    return model == "gradio_swiss_tts" or model.startswith(PIPER_PREFIX)


def _piper_voice(model: str) -> str:
    # Only the configured voice is allowed, so a request can't make the server
    # download arbitrary voice files.
    if model != AUDIO_MODELS["speech"]:
        raise ValueError(f"Piper voice not enabled: {model}")
    return model[len(PIPER_PREFIX):]


def transcribe_audio(file_obj, prompt: str | None = None):
    request = {
        "model": AUDIO_MODELS["transcription"],
        "file": file_obj,
        "language": "de",
    }
    if prompt:
        request["prompt"] = prompt
    transcript = client.audio.transcriptions.create(
        **request,
    )
    return transcript.text

def synthesize_speech(
    text: str,
    voice: str = "cedar",
    style: str = "clear standard German",
    model: str | None = None,
    dialect: str | None = None,
):
    model = model or AUDIO_MODELS["speech"]
    if model == "gradio_swiss_tts":
        return synthesize_swiss_german_speech(text, dialect=dialect)
    if model.startswith(PIPER_PREFIX):
        return synthesize_piper_speech(text, _piper_voice(model))

    response = client.audio.speech.create(
        model=model,
        voice=voice,
        input=text,
        instructions=f"Speak in {style}.",
        response_format="mp3",
    )
    return response.content


def stream_speech(
    text: str,
    voice: str = "cedar",
    style: str = "clear standard German",
    model: str | None = None,
    dialect: str | None = None,
):
    """Yield encoded audio as OpenAI produces it so playback can begin promptly."""
    model = model or AUDIO_MODELS["speech"]
    if returns_wav(model):
        yield synthesize_speech(text, voice=voice, style=style, model=model, dialect=dialect)
        return

    with client.audio.speech.with_streaming_response.create(
        model=model,
        voice=voice,
        input=text,
        instructions=f"Speak in {style}.",
        response_format="mp3",
    ) as response:
        for chunk in response.iter_bytes(chunk_size=4096):
            if chunk:
                yield chunk
