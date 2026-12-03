import { beforeEach, expect, it, vi } from 'vitest';
import { createSpeechAudioUrl } from '../api';
import { playSpeech } from './audio';

vi.mock('../api', () => ({ createSpeechAudioUrl: vi.fn(), createSpeechStream: vi.fn() }));

// jsdom can't play audio, so a fake records what the player does.
class FakeAudio {
  static instances: FakeAudio[] = [];
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  pause = vi.fn();
  play = vi.fn(() => Promise.resolve());
  constructor(public src: string) {
    FakeAudio.instances.push(this);
  }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  vi.resetAllMocks();
  FakeAudio.instances = [];
  vi.stubGlobal('Audio', FakeAudio);
  vi.mocked(createSpeechAudioUrl).mockImplementation(async text => `blob:${text}`);
});

it('restarts the sentence when the same button is pressed while it plays', async () => {
  const first = playSpeech('Ich habe der Buch gelesen.');
  await flush();
  const second = playSpeech('Ich habe der Buch gelesen.');

  expect(await first).toBe(true);
  expect(FakeAudio.instances[0].pause).toHaveBeenCalled();
  await flush();
  expect(FakeAudio.instances).toHaveLength(2);
  FakeAudio.instances[1].onended?.();
  expect(await second).toBe(false);
});

it('replays a sentence heard before without asking the server again', async () => {
  const first = playSpeech('Guten Morgen');
  await flush();
  FakeAudio.instances[0].onended?.();
  expect(await first).toBe(false);

  const replay = playSpeech('Guten Morgen');
  await flush();
  FakeAudio.instances[1].onended?.();
  expect(await replay).toBe(false);

  expect(createSpeechAudioUrl).toHaveBeenCalledTimes(1);
  expect(FakeAudio.instances[1].src).toBe('blob:Guten Morgen');
});

it('switches to another sentence when a different button is pressed', async () => {
  const first = playSpeech('Erster Satz');
  await flush();
  const other = playSpeech('Zweiter Satz');

  expect(await first).toBe(true);
  await flush();
  expect(FakeAudio.instances[1].src).toBe('blob:Zweiter Satz');
  FakeAudio.instances[1].onended?.();
  expect(await other).toBe(false);
});
