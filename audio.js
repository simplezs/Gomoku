/* 五子棋 Web Audio 合成音效：无外部音频文件，暴露全局 GomokuAudio */
(function (root) {
  'use strict';

  var STORAGE_KEY = 'gomoku_muted';
  var ctx = null;
  var muted = false;

  function readMuted() {
    try {
      var ls = root.localStorage;
      if (!ls) return false;
      var text = ls.getItem(STORAGE_KEY);
      if (text === null) return false;
      var value = String(text).trim().toLowerCase();
      return value === 'true' || value === '1' || value === '"true"';
    } catch (err) {
      return false;
    }
  }

  function writeMuted(value) {
    try {
      var ls = root.localStorage;
      if (ls) ls.setItem(STORAGE_KEY, value ? 'true' : 'false');
    } catch (err) {
      // 存储不可用时仅保留内存状态
    }
  }

  function getContext() {
    if (ctx) return ctx;
    try {
      var Ctx = root.AudioContext || root.webkitAudioContext;
      if (!Ctx) return null;
      ctx = new Ctx();
      return ctx;
    } catch (err) {
      return null;
    }
  }

  function tone(context, opts) {
    var start = opts.start || 0;
    var osc = context.createOscillator();
    var gain = context.createGain();
    osc.type = opts.type || 'sine';
    osc.frequency.setValueAtTime(opts.freq, start);
    if (opts.endFreq) {
      osc.frequency.exponentialRampToValueAtTime(opts.endFreq, start + opts.duration);
    }
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(opts.volume, start + Math.min(0.012, opts.duration / 3));
    gain.gain.exponentialRampToValueAtTime(0.0001, start + opts.duration);
    osc.connect(gain);
    gain.connect(context.destination);
    osc.start(start);
    osc.stop(start + opts.duration + 0.01);
  }

  function playPlace(context) {
    // 落子：短促木质敲击，约 60ms
    tone(context, {
      type: 'triangle', freq: 440, endFreq: 150,
      duration: 0.06, volume: 0.16
    });
    tone(context, {
      type: 'sine', freq: 220, endFreq: 110,
      duration: 0.055, volume: 0.10
    });
  }

  function playWin(context) {
    // 胜利：上行三音和弦
    var now = context.currentTime;
    [523.25, 659.25, 783.99].forEach(function (freq, i) {
      tone(context, {
        type: 'sine', freq: freq,
        start: now + i * 0.11, duration: 0.28, volume: 0.14
      });
    });
  }

  function playLose(context) {
    // 失败：下行两音
    var now = context.currentTime;
    [392.0, 261.63].forEach(function (freq, i) {
      tone(context, {
        type: 'triangle', freq: freq,
        start: now + i * 0.16, duration: 0.26, volume: 0.13
      });
    });
  }

  function playForbidden(context) {
    // 禁手：短促低沉蜂鸣
    tone(context, {
      type: 'sawtooth', freq: 120, endFreq: 95,
      duration: 0.18, volume: 0.10
    });
  }

  muted = readMuted();

  var GomokuAudio = {
    setMuted: function (bool) {
      try {
        muted = Boolean(bool);
        writeMuted(muted);
        return muted;
      } catch (err) {
        muted = Boolean(bool);
        return muted;
      }
    },

    isMuted: function () {
      return muted;
    },

    play: function (kind) {
      if (muted) return;
      try {
        var context = getContext();
        if (!context) return;
        if (context.state === 'suspended' && typeof context.resume === 'function') {
          try { context.resume(); } catch (err) { /* 自动播放策略限制时忽略 */ }
        }
        if (kind === 'place') playPlace(context);
        else if (kind === 'win') playWin(context);
        else if (kind === 'lose') playLose(context);
        else if (kind === 'forbidden') playForbidden(context);
      } catch (err) {
        // 音频失败绝不影响对局
      }
    }
  };

  root.GomokuAudio = GomokuAudio;
})(typeof window !== 'undefined' ? window : globalThis);
