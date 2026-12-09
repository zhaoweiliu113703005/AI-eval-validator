// ============================================================
// Glue between the AI Coach page (app.js, a classic script) and the teammate's rPPG closed-loop system.
//
// The files next to this one are copied from the teammate's project (rppg-binaural) with minimal changes,
// each marked "[AI Coach copy]". This module only wires them together for the interview page:
//   camera -> RppgEngine (POS heart rate, one estimate per second)
//   music  -> ClosedLoop (every 5 s: relax / focus mode and binaural delta-f from heart rate vs. baseline)
//          -> AudioEngine (binaural tones + music) with the original music order:
//             Lyria real-time (teammate's Render backend) -> pre-generated stems (music/) -> backend library -> offline synth
//
// The page decides WHEN music starts (after the user accepts the "you seem nervous" prompt);
// this module decides HOW it plays, exactly like the teammate's condition A.
// ============================================================

import { RppgEngine } from './rppg.js';
import { ClosedLoop } from './closedloop.js';
import { AudioEngine } from './audio.js';
import * as music from './music.js';
import { app } from './app.js';

// The teammate's defaults (js/storage.js DEFAULT_SETTINGS), only the ones the coach uses.
export const SETTINGS = {
  restSec: 30,           // baseline rest = the original "demo" length (demoRestSec)
  windowSec: 10, snrMin: 0, lockCamera: true, hrAlgorithm: 'pos',
  upRatio: 1.10, downRatio: 1.05,
  relaxMin: 6, relaxMax: 10, focusMin: 14, focusMax: 20,
  loopIntervalSec: 5, rampSec: 10,
  carrierHz: 200, toneDb: -20, noiseDb: -30, masterVolume: 0.6,
  musicMode: 'ai',
  musicPrompt: 'Calm ambient music with soft piano and warm synth pads, slow and gentle, relaxing, no drums',
  musicBpm: 70, musicDensity: 0.3, musicBrightness: 0.4, musicDb: -14,
  musicBackendUrl: '', musicAccessCode: '',
  musicAdaptive: true,
  musicCalmPrompt: 'Very slow and sparse, soft sustained warm pads, gentle, deeply relaxing, peaceful',
  musicFocusPrompt: 'Steady gentle pulse, clear light piano, flowing and bright, attentive, focused',
  musicBpmFromHr: true, musicScale: 'C_MAJOR_A_MINOR', musicGuidance: 3.5,
  musicMono: true, musicCarveDb: -9,
};
Object.assign(app.settings, SETTINGS);

// ---------- heart rate ----------
let engine = null;

// The engine needs a <video> that stays in the page while the coach re-renders its views,
// so it gets its own tiny invisible one outside #app. The visible camera tile shows the same stream.
function engineVideo() {
  let v = document.getElementById('rppgVideo');
  if (!v) {
    v = Object.assign(document.createElement('video'), { id: 'rppgVideo', muted: true, playsInline: true, autoplay: true });
    v.setAttribute('aria-hidden', 'true');
    v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
    document.body.appendChild(v);
  }
  return v;
}

/** Opens the camera (1280x720, 30 fps, exposure locked) and starts POS. Returns the MediaStream. */
export async function startCamera() {
  if (!engine) engine = new RppgEngine(engineVideo());
  const s = SETTINGS;
  await engine.start({ windowSec: s.windowSec, snrMin: s.snrMin, lockCamera: s.lockCamera, algorithm: s.hrAlgorithm });
  return engine.stream;
}

export function stopCamera() {
  if (engine) engine.stop();
}

/** fn({ hr, snr, face, ... }) once per second; hr is null when the signal is too weak. Returns an unsubscribe function. */
export function onEstimate(fn) {
  return engine ? engine.on('estimate', fn) : () => {};
}

// ---------- closed-loop music ----------
const audio = new AudioEngine();
let backendState = null;   // teammate's backend status { lyria, library, stems, ... } or null when unreachable / asleep
let stemsCache = null;
let ctl = null;            // the music that is playing now

/**
 * Called when the interview opens (no click needed): checks the backend and warms the browser cache for the
 * built-in stems, so that the music can start quickly when the user accepts the prompt.
 */
export async function prepareMusic() {
  // The free Render server sleeps after 15 idle minutes and needs about a minute to wake up, so wait long:
  // the waiting room and the first answers give it time before the music prompt can appear.
  backendState = await music.health(90000);
  fetch(new URL('../music/stems.json', import.meta.url)).then((r) => r.json()).then((set) => {
    for (const f of [set.calm, set.focus]) fetch(new URL('../music/' + f, import.meta.url)).catch(() => {});
  }).catch(() => {});
}

function getStems() {
  if (!stemsCache) stemsCache = music.loadStems(audio.ctx).then((x) => x || null);
  return stemsCache;
}

async function fallbackMusic() {
  if (backendState && backendState.library > 0) {
    const t = await music.libraryTrack(audio.ctx);
    if (t) return { buffer: t.buffer, info: { source: 'library', label: t.label } };
  }
  return { buffer: await audio.renderAmbient(), info: { source: 'offline', label: 'offline' } };
}

/**
 * Start the teammate's condition A (binaural tones + music, both following the closed loop).
 * Must be called from a click (browsers only allow audio after a user gesture).
 *   baseline: resting heart rate from the waiting room (null when it could not be measured)
 *   hr:       latest heart rate (null when unknown)
 *   onInfo(info): music source known or changed ({ source: 'connecting' | 'ai' | 'stems' | 'library' | 'offline', ... })
 *   onLoop(r):    every 5 s, { mode: 'relax' | 'focus', df, hr }
 */
export async function startMusic({ baseline, hr, volume = SETTINGS.masterVolume, onInfo, onLoop } = {}) {
  await audio.ensure();            // first thing, while still inside the click
  stopMusic(0.3);
  const s = SETTINGS;
  const base = Number.isFinite(baseline) ? baseline : 80;   // the teammate's fallback when no baseline was measured
  const loop = new ClosedLoop(s, base);
  // The prompt only appears when the heart rate is high, so start on the relax side
  // even when there is no current reading (e.g. the demo button without a camera).
  const r0 = loop.update(Number.isFinite(hr) ? hr : base * (s.upRatio + 0.05));
  const c = { loop, live: null, steer: () => {}, info: null, timer: 0, lastHr: hr, off: null, history: [] };
  ctl = c;
  const setInfo = (info) => { c.info = info; if (ctl === c && onInfo) onInfo(info); };
  const opts = {
    carrier: s.carrierHz, toneDb: s.toneDb, noiseDb: s.noiseDb, volume, noise: false,
    tones: true, df: r0.df, musicDb: s.musicDb, musicMono: s.musicMono, musicCarveDb: s.musicCarveDb,
  };
  const a0 = music.arousalFromDf(r0.df, s);
  const useStems = (st, playNow) => {
    if (playNow) audio.playMusicStems({ calm: st.calm, focus: st.focus, a0 });
    c.steer = (r) => audio.setMusicArousal(music.arousalFromDf(r.df, s), s.rampSec);
  };
  const stemsInfo = (st) => ({ source: 'stems', label: st.set.prompt, bpm: st.set.bpm });

  // heart rate keeps updating the loop while the music plays
  c.off = onEstimate((e) => { c.lastHr = e.hr; });
  const tick = () => {
    if (ctl !== c) return;
    const r = c.loop.update(c.lastHr);
    audio.setDeltaF(r.df, s.rampSec);
    c.steer({ ...r, hr: c.lastHr });
    c.history.push([Date.now(), r.mode, r.df, c.lastHr]);
    if (onLoop) onLoop({ ...r, hr: c.lastHr });
  };
  c.history.push([Date.now(), r0.mode, r0.df, hr]);
  if (onLoop) onLoop({ ...r0, hr });

  if (s.musicMode === 'ai' && backendState && backendState.lyria) {
    // 1. Lyria real-time through the teammate's backend; the tones start now, the music fades in when it arrives
    await audio.start({ ...opts, music: { type: 'stream' } });
    setInfo({ source: 'connecting' });
    const live = new music.LiveMusic(audio);
    c.live = live;
    c.steer = (r) => { if (c.live) c.live.steer(r.df, { mode: r.mode, hr: r.hr, ramp: s.rampSec }); };
    const useFallback = async (reason) => {
      if (c.fellBack || ctl !== c) return;
      c.fellBack = true;
      c.live = null;
      live.stop();
      c.steer = () => {};
      const st = await getStems();
      if (ctl !== c || !audio.playing) return;
      if (st) { useStems(st, true); setInfo({ ...stemsInfo(st), fallbackReason: reason }); return; }
      const fb = await fallbackMusic();
      if (ctl !== c || !audio.playing) return;
      audio.playMusicBuffer(fb.buffer);
      setInfo({ ...fb.info, fallbackReason: reason });
    };
    live.onError = (e) => useFallback(e.message);
    live.start(music.lyriaRequest(s, { baseline: base, df: r0.df, adaptive: true, client: 'coach' }))
      .then(() => setInfo({ source: backendState.fake ? 'test' : 'ai', label: s.musicPrompt }))
      .catch((e) => useFallback(e.message));
  } else {
    // 2. pre-generated stems (cross-faded by the loop) -> 3./4. library or offline music
    const st = await getStems();
    if (ctl !== c) return;
    if (st) {
      await audio.start({ ...opts, music: { type: 'stems', calm: st.calm, focus: st.focus, a0 } });
      useStems(st, false);
      setInfo({ ...stemsInfo(st), fallbackReason: backendState ? 'no_key' : 'no_backend' });
    } else {
      const fb = await fallbackMusic();
      if (ctl !== c) return;
      await audio.start({ ...opts, music: { type: 'buffer', buffer: fb.buffer } });
      setInfo({ ...fb.info, fallbackReason: 'no_stems' });
    }
  }
  if (ctl === c) c.timer = setInterval(tick, s.loopIntervalSec * 1000);
}

/** Stop the music and the tones (fade out over fadeSec seconds). Returns the loop history [[time, mode, df, hr], ...]. */
export function stopMusic(fadeSec = 2) {
  const c = ctl;
  ctl = null;
  if (!c) return null;
  clearInterval(c.timer);
  if (c.off) c.off();
  if (c.live) c.live.stop();
  if (audio.playing) audio.stop(fadeSec);
  return c.history;
}

/** 0..1 */
export function setVolume(v) { audio.setVolume(v); }

export const isPlaying = () => !!ctl;

// For testing in the browser console: (await import('./rppg/coach.js')).debug.engine.emit('estimate', { hr: 90, face: true })
export const debug = { get engine() { return engine; } };
