// Cozy synthesized Web Audio SFX for Melody Desktop Companion
// Soft pastel chimes, pops, giggles, and taps — zero external audio assets.

export type CompanionSfx =
  | 'pop'
  | 'happy'
  | 'giggle'
  | 'startle'
  | 'pickup'
  | 'drop'
  | 'sleepy'
  | 'cheer'
  | 'step';

class CompanionSoundEngine {
  private ctx: AudioContext | null = null;
  private enabled = true;
  private lastPlayedAt = new Map<CompanionSfx, number>();

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  private getContext(): AudioContext | null {
    if (!this.enabled || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private playTone(
    ctx: AudioContext,
    startTime: number,
    freqStart: number,
    freqEnd: number,
    duration: number,
    volume: number,
    type: OscillatorType = 'sine'
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, startTime);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), startTime + duration);
    }

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(volume, startTime + Math.min(0.018, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  play(sfx: CompanionSfx): void {
    if (!this.enabled) return;

    const nowMs = performance.now();
    const cooldown = sfx === 'step' ? 240 : 120;
    const prev = this.lastPlayedAt.get(sfx) ?? 0;
    if (nowMs - prev < cooldown) return;
    this.lastPlayedAt.set(sfx, nowMs);

    const ctx = this.getContext();
    if (!ctx) return;

    const t = ctx.currentTime + 0.005;

    switch (sfx) {
      case 'pop':
        this.playTone(ctx, t, 520, 780, 0.09, 0.07, 'sine');
        break;

      case 'happy':
        this.playTone(ctx, t, 587.33, 587.33, 0.11, 0.065, 'triangle'); // D5
        this.playTone(ctx, t + 0.08, 880, 880, 0.16, 0.075, 'triangle'); // A5
        break;

      case 'giggle':
        this.playTone(ctx, t, 659.25, 740, 0.08, 0.06, 'sine');
        this.playTone(ctx, t + 0.075, 783.99, 880, 0.08, 0.065, 'sine');
        this.playTone(ctx, t + 0.15, 987.77, 1046.5, 0.12, 0.06, 'sine');
        break;

      case 'startle':
        this.playTone(ctx, t, 390, 820, 0.12, 0.07, 'triangle');
        this.playTone(ctx, t + 0.09, 760, 620, 0.08, 0.04, 'sine');
        break;

      case 'pickup':
        this.playTone(ctx, t, 360, 660, 0.13, 0.065, 'sine');
        break;

      case 'drop':
        this.playTone(ctx, t, 460, 260, 0.11, 0.06, 'sine');
        this.playTone(ctx, t + 0.07, 320, 420, 0.07, 0.035, 'triangle');
        break;

      case 'sleepy':
        this.playTone(ctx, t, 523.25, 440, 0.22, 0.045, 'sine');
        this.playTone(ctx, t + 0.18, 440, 349.23, 0.28, 0.04, 'sine');
        break;

      case 'cheer':
        this.playTone(ctx, t, 523.25, 523.25, 0.09, 0.065, 'triangle'); // C5
        this.playTone(ctx, t + 0.08, 659.25, 659.25, 0.09, 0.07, 'triangle'); // E5
        this.playTone(ctx, t + 0.16, 783.99, 783.99, 0.1, 0.075, 'triangle'); // G5
        this.playTone(ctx, t + 0.24, 1046.5, 1046.5, 0.22, 0.08, 'triangle'); // C6
        break;

      case 'step':
        this.playTone(ctx, t, 180, 120, 0.035, 0.015, 'sine');
        break;
    }
  }
}

export const companionSounds = new CompanionSoundEngine();
