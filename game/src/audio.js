// Emberdeep — synthesized audio. WebAudio only, no assets, no network.
// createAudio() -> { resume(), play(eventName), toggleMute(), muted }
// Every entry point is guarded: if WebAudio is unavailable or anything
// throws, the game simply runs silent.

export function createAudio() {
  let ctx = null;
  let master = null;
  let ambientStarted = false;
  let muted = false;
  let stepFlip = 1; // alternate footstep pitch so steps don't machine-gun
  const lastPlayedAt = {}; // per-event throttle timestamps (ctx time)

  function ensureContext() {
    if (ctx) return true;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.9;
      // A gentle compressor keeps stacked chimes from clipping.
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.ratio.value = 6;
      master.connect(comp);
      comp.connect(ctx.destination);
      return true;
    } catch {
      ctx = null;
      return false;
    }
  }

  // ---------------------------------------------------------- primitives
  function tone({
    freq, freqEnd = null, type = 'sine', start = 0, dur = 0.2,
    gain = 0.15, attack = 0.008,
  }) {
    const t0 = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + dur);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  let noiseBuffer = null;
  function noise({ start = 0, dur = 0.08, gain = 0.1, filterFreq = 800, q = 0.8, type = 'bandpass' }) {
    if (!noiseBuffer) {
      const len = Math.floor(ctx.sampleRate * 0.5);
      noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    const t0 = ctx.currentTime + start;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;
    src.playbackRate.value = 0.85 + Math.random() * 0.3;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = filterFreq;
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(master);
    src.start(t0, Math.random() * 0.3);
    src.stop(t0 + dur + 0.05);
  }

  // -------------------------------------------------------------- ambient
  // A very quiet cave drone: two detuned low oscillators through a slow
  // breathing filter, plus a faint high shimmer an octave-ish above.
  function startAmbient() {
    if (ambientStarted || !ctx) return;
    ambientStarted = true;
    try {
      const ambientGain = ctx.createGain();
      ambientGain.gain.value = 0;
      ambientGain.gain.linearRampToValueAtTime(0.016, ctx.currentTime + 2.5);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 320;
      filter.Q.value = 0.6;

      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.07; // ~14s breathing cycle
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 130;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();

      const voices = [
        { freq: 55, type: 'sine', gain: 0.65 },     // A1 root
        { freq: 82.4, type: 'sine', gain: 0.4 },    // E2 fifth
        { freq: 110.6, type: 'triangle', gain: 0.16 }, // slightly detuned A2
        { freq: 220.9, type: 'sine', gain: 0.05 },  // faint shimmer
      ];
      for (const v of voices) {
        const osc = ctx.createOscillator();
        osc.type = v.type;
        osc.frequency.value = v.freq;
        const g = ctx.createGain();
        g.gain.value = v.gain;
        osc.connect(g);
        g.connect(filter);
        osc.start();
      }
      filter.connect(ambientGain);
      ambientGain.connect(master);
    } catch {
      /* ambient is garnish; never let it break the game */
    }
  }

  // --------------------------------------------------------------- sounds
  const sounds = {
    step() {
      stepFlip = -stepFlip;
      const base = stepFlip > 0 ? 520 : 440;
      noise({ dur: 0.07, gain: 0.055, filterFreq: base + Math.random() * 160, q: 1.1 });
      tone({ freq: 96 + Math.random() * 14, type: 'sine', dur: 0.06, gain: 0.025 });
    },
    bump() {
      tone({ freq: 82, freqEnd: 48, type: 'sine', dur: 0.16, gain: 0.20 });
      noise({ dur: 0.09, gain: 0.07, filterFreq: 220, q: 0.7, type: 'lowpass' });
    },
    shard() {
      // Bright two-note chime, like striking a small crystal bell.
      tone({ freq: 1318.5, type: 'sine', dur: 0.34, gain: 0.13 });          // E6
      tone({ freq: 1975.5, type: 'sine', start: 0.07, dur: 0.42, gain: 0.11 }); // B6
      tone({ freq: 2637, type: 'sine', start: 0.07, dur: 0.22, gain: 0.035 });
      noise({ dur: 0.12, gain: 0.02, filterFreq: 5200, q: 2 });
    },
    unlock() {
      // Rising swell as the seal breaks, crowned with a chime.
      tone({ freq: 196, freqEnd: 392, type: 'triangle', dur: 0.85, gain: 0.10, attack: 0.3 });
      tone({ freq: 294, freqEnd: 587, type: 'sine', dur: 0.85, gain: 0.07, attack: 0.35 });
      noise({ dur: 0.7, gain: 0.028, filterFreq: 900, q: 0.5 });
      tone({ freq: 1174.7, type: 'sine', start: 0.62, dur: 0.6, gain: 0.12 }); // D6
      tone({ freq: 1760, type: 'sine', start: 0.74, dur: 0.7, gain: 0.09 });   // A6
    },
    win() {
      // Short major arpeggio: C5 E5 G5 C6, with a warm root underneath.
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, i) => {
        tone({ freq, type: 'triangle', start: i * 0.11, dur: 0.55, gain: 0.13 });
        tone({ freq: freq * 2, type: 'sine', start: i * 0.11, dur: 0.3, gain: 0.03 });
      });
      tone({ freq: 130.8, type: 'sine', dur: 0.9, gain: 0.09, attack: 0.02 });
      tone({ freq: 1568, type: 'sine', start: 0.46, dur: 0.8, gain: 0.06 }); // G6 sparkle
    },
    levelStart() {
      // Deep bell: fundamental + inharmonic partials, long decay.
      tone({ freq: 98, type: 'sine', dur: 1.6, gain: 0.16, attack: 0.004 });
      tone({ freq: 147.3, type: 'sine', dur: 1.1, gain: 0.07 });
      tone({ freq: 261.9, type: 'sine', dur: 0.7, gain: 0.045 });
      tone({ freq: 392.4, type: 'sine', dur: 0.4, gain: 0.02 });
      noise({ dur: 0.25, gain: 0.015, filterFreq: 1400, q: 0.6 });
    },
  };

  // ------------------------------------------------------------ public API
  return {
    get muted() { return muted; },

    resume() {
      try {
        if (!ensureContext()) return;
        if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
          const p = ctx.resume();
          if (p && p.catch) p.catch(() => { /* stays silent until next gesture */ });
        }
        startAmbient();
      } catch { /* silent */ }
    },

    play(eventName) {
      try {
        if (muted || !ctx || ctx.state !== 'running') return;
        const fn = sounds[eventName];
        if (!fn) return;
        // Path-walking can emit several step events in one frame; cap the
        // percussive sounds so they stay footsteps, not a drumroll.
        const minGap = eventName === 'step' ? 0.045
          : eventName === 'bump' ? 0.09 : 0;
        if (minGap > 0) {
          const now = ctx.currentTime;
          if (now - (lastPlayedAt[eventName] || -1) < minGap) return;
          lastPlayedAt[eventName] = now;
        }
        fn();
      } catch { /* silent */ }
    },

    toggleMute() {
      muted = !muted;
      try {
        if (master && ctx) {
          master.gain.cancelScheduledValues(ctx.currentTime);
          master.gain.linearRampToValueAtTime(muted ? 0 : 0.9, ctx.currentTime + 0.06);
        }
      } catch { /* silent */ }
      return muted;
    },
  };
}
