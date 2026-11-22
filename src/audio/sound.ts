let context: AudioContext | undefined;
let unlocked: Promise<void> | undefined;

export function unlockAudio() {
  try {
    context ??= new AudioContext();
    if (context.state === 'suspended') unlocked = context.resume().catch(() => undefined);
  } catch {
    // Browsers without Web Audio can still play the game.
  }
}

function tone(audio: AudioContext, frequency: number, volume: number, start: number, duration: number) {
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(volume, start);
  gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
  oscillator.connect(gain).connect(audio.destination);
  oscillator.start(start);
  oscillator.stop(start + duration);
}

function withAudio(play: (audio: AudioContext) => void) {
  const audio = context;
  if (!audio) return;
  if (audio.state === 'running') play(audio);
  else void unlocked?.then(() => { if (audio.state === 'running') play(audio); });
}

function moveSound(audio: AudioContext) {
  const start = audio.currentTime;
  tone(audio, 180, 0.35, start, 0.07);

  const noise = audio.createBuffer(1, Math.ceil(audio.sampleRate * 0.006), audio.sampleRate);
  const samples = noise.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / samples.length);
  const source = audio.createBufferSource();
  const filter = audio.createBiquadFilter();
  const gain = audio.createGain();
  source.buffer = noise;
  filter.type = 'highpass';
  filter.frequency.value = 2000;
  gain.gain.value = 0.12;
  source.connect(filter).connect(gain).connect(audio.destination);
  source.start(start);
}

export function playMoveSound() { withAudio(moveSound); }

export function playEndSound() {
  withAudio(audio => {
    tone(audio, 523, 0.1, audio.currentTime, 0.25);
    tone(audio, 659, 0.1, audio.currentTime + 0.08, 0.25);
  });
}
