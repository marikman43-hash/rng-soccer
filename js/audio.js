/*
 * audio.js — звук на WebAudio, без base64-мусора и без внешних файлов.
 * В старой версии new Audio("audio/mpeg;base64,...") падал всегда, потому что
 * это не data-URL. Здесь звуки синтезируются на лету и не требуют ассетов.
 */
(function (global) {
  'use strict';

  const Gacha = (global.Gacha = global.Gacha || {});

  let enabled = true;
  let context = null;
  let master = null;

  function ensureContext() {
    if (!enabled) return null;
    if (!context) {
      const AudioCtor = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtor) return null;
      try {
        context = new AudioCtor();
      } catch (error) {
        return null;
      }
      master = context.createGain();
      master.gain.value = 0.45;
      master.connect(context.destination);
    }
    if (context.state === 'suspended') context.resume();
    return context;
  }

  function tone(options) {
    const ctx = ensureContext();
    if (!ctx) return;
    const {
      freq,
      start = 0,
      dur = 0.18,
      type = 'sine',
      volume = 0.18,
      slideTo = 0,
      attack = 0.008
    } = options;

    const at = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    if (slideTo) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), at + dur);
    }

    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(volume, at + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);

    osc.connect(gain).connect(master);
    osc.start(at);
    osc.stop(at + dur + 0.03);
  }

  function chord(freqs, { step = 0.075, dur = 0.24, type = 'triangle', volume = 0.14 } = {}) {
    freqs.forEach((freq, index) => {
      tone({ freq, start: index * step, dur, type, volume });
    });
  }

  const sounds = {
    click: () => tone({ freq: 360, dur: 0.07, type: 'square', volume: 0.06, slideTo: 260 }),
    buy: () => {
      tone({ freq: 520, dur: 0.09, type: 'triangle', volume: 0.1 });
      tone({ freq: 780, start: 0.08, dur: 0.14, type: 'triangle', volume: 0.1 });
    },
    coin: () => {
      tone({ freq: 988, dur: 0.07, type: 'square', volume: 0.06 });
      tone({ freq: 1319, start: 0.06, dur: 0.1, type: 'square', volume: 0.06 });
    },
    error: () => tone({ freq: 220, dur: 0.22, type: 'sawtooth', volume: 0.09, slideTo: 120 }),
    reveal: {
      common: () => tone({ freq: 440, dur: 0.08, type: 'triangle', volume: 0.09 }),
      rare: () => chord([523.25, 659.25], { step: 0.06, dur: 0.16 }),
      epic: () => chord([523.25, 659.25, 783.99], { step: 0.06, dur: 0.2 }),
      legendary: () => {
        chord([523.25, 659.25, 783.99, 1046.5], { step: 0.07, dur: 0.28, volume: 0.15 });
        tone({ freq: 1567.98, start: 0.32, dur: 0.5, type: 'sine', volume: 0.08 });
      },
      mythic: () => {
        tone({ freq: 110, dur: 0.6, type: 'sine', volume: 0.22, slideTo: 55 });
        chord([880, 1108.73, 1318.51], { step: 0.1, dur: 0.4, volume: 0.1 });
      },
      secret: () => {
        chord([1046.5, 1318.51, 1567.98, 2093], { step: 0.06, dur: 0.35, volume: 0.09 });
        tone({ freq: 2637, start: 0.3, dur: 0.6, type: 'sine', volume: 0.05 });
      }
    }
  };

  function playReveal(rarity) {
    const fn = sounds.reveal[rarity] || sounds.reveal.common;
    fn();
  }

  Gacha.audio = {
    setEnabled(value) {
      enabled = Boolean(value);
      if (!enabled && context) {
        context.suspend().catch(() => {});
      }
    },
    isEnabled: () => enabled,
    click: () => sounds.click(),
    buy: () => sounds.buy(),
    coin: () => sounds.coin(),
    error: () => sounds.error(),
    reveal: (rarity) => playReveal(rarity),
    // разблокировка контекста после первого жеста пользователя
    unlock: () => ensureContext()
  };
})(typeof window !== 'undefined' ? window : globalThis);
