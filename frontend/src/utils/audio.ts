import { createSpeechAudioUrl, createSpeechStream } from '../api';
import { tr } from '../i18n';

export type RecordingResult = {
  blob: Blob;
  mimeType: string;
};


export const getSupportedRecordingMimeType = (): string => {
  if (typeof MediaRecorder === 'undefined') {
    return '';
  }

  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
  ];

  return candidates.find(type => MediaRecorder.isTypeSupported(type)) ?? '';
};

export const createMediaRecorder = async (): Promise<{
  recorder: MediaRecorder;
  stream: MediaStream;
  chunks: BlobPart[];
  mimeType: string;
}> => {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(tr('Audio recording is not supported in this browser.'));
  }
  if (typeof MediaRecorder === 'undefined') {
    throw new Error(tr('Audio recording is not supported in this browser.'));
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mimeType = getSupportedRecordingMimeType();
  const recorder = new MediaRecorder(
    stream,
    mimeType ? { mimeType } : undefined,
  );
  const chunks: BlobPart[] = [];

  recorder.ondataavailable = event => {
    if (event.data.size > 0) {
      chunks.push(event.data);
    }
  };

  return { recorder, stream, chunks, mimeType };
};

export const stopMediaStream = (stream: MediaStream | null) => {
  stream?.getTracks().forEach(track => track.stop());
};

type SpeechOptions = { voice?: string; style?: string; model?: string; dialect?: string };

// Recently played sentences are kept in memory, so pressing the same button again
// replays instantly without asking the server again.
const AUDIO_CACHE_SIZE = 30;
const audioCache = new Map<string, string>(); // cache key -> object URL

const rememberAudio = (key: string, url: string) => {
  audioCache.delete(key);
  audioCache.set(key, url);
  while (audioCache.size > AUDIO_CACHE_SIZE) {
    const [oldestKey, oldestUrl] = audioCache.entries().next().value as [string, string];
    audioCache.delete(oldestKey);
    URL.revokeObjectURL(oldestUrl);
  }
};

// Each playback gets an id; starting a new one stops the current one.
let playbackId = 0;
let stopCurrent: (() => void) | null = null;

const stopSpeech = () => {
  playbackId += 1;
  stopCurrent?.();
  stopCurrent = null;
};

/** Play a complete audio file. Resolves to true if a newer playback interrupted it. */
const playUrl = (url: string, id: number): Promise<boolean> => new Promise((resolve, reject) => {
  const audio = new Audio(url);
  stopCurrent = () => {
    audio.pause();
    resolve(true);
  };
  audio.onended = () => resolve(false);
  audio.onerror = () => reject(new Error('Audio playback failed.'));
  audio.play().catch(error => (id === playbackId ? reject(error) : resolve(true)));
});

/** Play an MP3 stream as it arrives, then keep the complete file for replays. */
const streamMp3 = async (response: Response, key: string): Promise<boolean> => {
  const mediaSource = new MediaSource();
  const streamUrl = URL.createObjectURL(mediaSource);
  const audio = new Audio(streamUrl);
  const reader = response.body!.getReader();
  let interrupted = false;
  let markStopped: () => void = () => {};
  const stopped = new Promise<void>(resolve => { markStopped = resolve; });
  stopCurrent = () => {
    interrupted = true;
    audio.pause();
    void reader.cancel();
    markStopped();
  };
  try {
    const playbackEnded = new Promise<void>((resolve, reject) => {
      audio.onended = () => resolve();
      audio.onerror = () => reject(new Error('Audio playback failed.'));
    });
    await new Promise<void>(resolve => {
      mediaSource.addEventListener('sourceopen', () => resolve(), { once: true });
      audio.load();
    });
    if (interrupted) return true;
    const sourceBuffer = mediaSource.addSourceBuffer('audio/mpeg');
    const chunks: BlobPart[] = [];
    let started = false;
    while (true) {
      const { done, value } = await reader.read();
      if (interrupted) return true;
      if (done) break;
      chunks.push(value);
      await new Promise<void>((resolve, reject) => {
        sourceBuffer.addEventListener('updateend', () => resolve(), { once: true });
        sourceBuffer.addEventListener('error', () => reject(new Error('Audio buffer failed.')), { once: true });
        sourceBuffer.appendBuffer(value);
      });
      if (!started) {
        started = true;
        await audio.play().catch(error => {
          if (!interrupted) throw error;
        });
      }
    }
    if (mediaSource.readyState === 'open') mediaSource.endOfStream();
    rememberAudio(key, URL.createObjectURL(new Blob(chunks, { type: 'audio/mpeg' })));
    await Promise.race([playbackEnded, stopped]);
    return interrupted;
  } finally {
    URL.revokeObjectURL(streamUrl);
  }
};

/**
 * Read text aloud. Pressing a speak button while audio plays stops it and starts the
 * requested sentence from the beginning, so pressing the same button repeats it.
 * Resolves to true if a newer playback interrupted this one.
 */
export const playSpeech = async (text: string, options: SpeechOptions = {}): Promise<boolean> => {
  stopSpeech();
  const id = playbackId;
  const key = JSON.stringify([text, options.voice, options.style, options.model, options.dialect]);

  try {
    const cachedUrl = audioCache.get(key);
    if (cachedUrl) {
      rememberAudio(key, cachedUrl);
      return await playUrl(cachedUrl, id);
    }

    let url: string;
    // The Swiss provider returns a complete WAV file. Other voices go through the
    // stream request; only an MP3 response can be appended incrementally through
    // MediaSource.
    if (
      options.model !== 'gradio_swiss_tts'
      && typeof MediaSource !== 'undefined'
      && MediaSource.isTypeSupported('audio/mpeg')
    ) {
      const response = await createSpeechStream(
        text,
        options.voice,
        options.style,
        options.model,
        options.dialect,
      );
      if (id !== playbackId) {
        void response.body?.cancel();
        return true;
      }
      if (!response.ok || !response.body) throw new Error('Audio stream failed.');
      if (response.headers.get('Content-Type')?.includes('audio/mpeg')) {
        return await streamMp3(response, key);
      }
      // Piper (the default voice) returns a complete WAV file: play it as a whole.
      url = URL.createObjectURL(await response.blob());
    } else {
      url = await createSpeechAudioUrl(
        text,
        options.voice,
        options.style,
        options.model,
        options.dialect,
      );
    }
    rememberAudio(key, url);
    if (id !== playbackId) return true;
    return await playUrl(url, id);
  } catch (error) {
    // A failure in a playback the user already replaced is not worth reporting.
    if (id !== playbackId) return true;
    throw error;
  }
};
