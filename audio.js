import { rgb2hsi, hueToWavelength, wavelengthToFreq } from './colors.js';
import { analysisBuffer } from './analysis.js';
import { getActiveNotes, variation, a4Tuning, octaveVariation, minOctave, maxOctave, harmonicSaturationStep, stereoWidth as initialStereoWidth, drawHarmonicPreview } from './main.js';

let audioCtx = null;
let masterGain = null;
let recordDest = null;
let workletNode = null;
let sharedBuffer = null;
let sharedArray = null;
let gridSizeGlobal = 64;

//busses
let synthBus = null;
let mediaBus = null;
let effectInputBus = null;
let isMediaWet = false;

//effectnodes
let compIn, compOut, compWet, compDry, compressor;
let ensIn, ensOut, ensWet, ensDry, ensembleNode, lfo, lfoGain;
let filterIn, filterOut, filterWet, filterDry, filterNode;
let spaceIn, spaceOut; //delay and reverb
let delayNode, delayFeedback, delayMixGain, delaySendGain;
let preDelayNode, reverbNode, shimmerFilter, shimmerGain, reverbMixGain, reverbSendGain, spaceDryGain;
let limitIn, limitOut, limitWet, limitDry, limiterNode;

export const audioState = {
  comp: { isOn: true, threshold: -24, knee: 30, ratio: 4, attack: 0.01, release: 0.25 },
  ens: { isOn: true, base: 0.02, rate: 0.2, depth: 0.005 },
  filter: { isOn: true, type: 'lowpass', freq: 1800, res: 1, detune: 0, gain: 0 },
  delay: { isOn: true, time: 0.5, fb: 0.4, mix: 0.5 },
  reverb: { isOn: true, pre: 0.02, decay: 4.0, shimFreq: 3000, shimFb: 0.2, mix: 0.5 },
  limit: { isOn: true, threshold: -0.5, knee: 0, ratio: 20, attack: 0.001, release: 0.1 },
  postGain: 1.0,
  routing: { isMediaWet: false }
};

//recording stuff
let mediaRecorder = null;
let recordedChunks = [];
let recording = false;
let lastBlob = null;
let timerInterval = null;
let recordingStartTime = 0;

export let diffThreshold = 0;
export function setDiffThreshold(val) {
  diffThreshold = val;
}
let previousPixels = null;

//midi state
let midiEvents = [];
let pixelToMidiNote = new Map(); 
let lastMidiTime = 0;

//volume state
export let masterVolume = 0.75;
let oscVolume = 0.5;
let micGain = null;

//core funcs
export function setMasterVolume(value) {
  masterVolume = value;
  if (masterGain && audioCtx) {
    masterGain.gain.setTargetAtTime(masterVolume, audioCtx.currentTime, 0.05);
  }
}

export function setOscVolume(value) {
  oscVolume = value;
}

export function setMediaRouting(useEffects) {
  audioState.routing.isMediaWet = useEffects;
  if (!mediaBus || !audioCtx) return;

  mediaBus.disconnect();
  if (useEffects && effectInputBus) {
    mediaBus.connect(effectInputBus); 
  } else {
    mediaBus.connect(masterGain);
  }
}

export function connectVideoElement(videoElement) {
  if (!audioCtx || !mediaBus) return;
  const source = audioCtx.createMediaElementSource(videoElement);
  source.connect(mediaBus);
}

export function connectCameraStream(stream) {
  if (!audioCtx || !mediaBus) return;
  const source = audioCtx.createMediaStreamSource(stream); 
  micGain = audioCtx.createGain();
  source.connect(micGain);
  micGain.connect(mediaBus);
}

export function updateMicVolume(value) {
  if (micGain && audioCtx) micGain.gain.setTargetAtTime(value, audioCtx.currentTime, 0.05);
}

export function clearAudioInput() {
  if (micGain && audioCtx) {
    micGain.gain.cancelScheduledValues(audioCtx.currentTime);
    micGain.gain.setValueAtTime(0, audioCtx.currentTime);
  }
  if (workletNode) {
    const silence = new Uint8Array(gridSizeGlobal * gridSizeGlobal * 4);
    sendPixelsToAudio(silence, gridSizeGlobal);
  }
  analysisBuffer.length = 0;
}

//mono/stereo switch
export function setAudioChannels(isMono) {
  if (!mediaBus) return;

  if (isMono) {
    mediaBus.channelCount = 1;
    mediaBus.channelCountMode = "explicit";
  } else {
    mediaBus.channelCount = 2;
    mediaBus.channelCountMode = "max"; 
  }
}

initEffectListeners(); //make sliders usable before initAudio is called

//main func
export async function initAudio(gridSize) {
  gridSizeGlobal = gridSize;

  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();

    synthBus = new GainNode(audioCtx);
    mediaBus = new GainNode(audioCtx);
    effectInputBus = new GainNode(audioCtx);
    masterGain = new GainNode(audioCtx, { gain: masterVolume });
    masterGain.connect(audioCtx.destination);

    const createBypassModule = () => {
      return { 
        in: new GainNode(audioCtx), 
        out: new GainNode(audioCtx), 
        wet: new GainNode(audioCtx), 
        dry: new GainNode(audioCtx) 
      };
    };

    //compressor
    let compMods = createBypassModule();
    compIn = compMods.in; compOut = compMods.out; compWet = compMods.wet; compDry = compMods.dry;
    
    compressor = new DynamicsCompressorNode(audioCtx, {
      threshold: audioState.comp.threshold,
      knee: audioState.comp.knee,
      ratio: audioState.comp.ratio,
      attack: audioState.comp.attack,
      release: audioState.comp.release
    });

    compIn.connect(compressor).connect(compWet).connect(compOut);
    compIn.connect(compDry).connect(compOut);
    compWet.gain.value = audioState.comp.isOn ? 1 : 0;
    compDry.gain.value = audioState.comp.isOn ? 0 : 1;

    //ensamble
    let ensMods = createBypassModule();
    ensIn = ensMods.in; ensOut = ensMods.out; ensWet = ensMods.wet; ensDry = ensMods.dry;
    
    ensembleNode = new DelayNode(audioCtx, { maxDelayTime: 1.0, delayTime: audioState.ens.base });
    lfo = new OscillatorNode(audioCtx, { type: 'sine', frequency: audioState.ens.rate });
    lfoGain = new GainNode(audioCtx, { gain: audioState.ens.depth });
    
    lfo.connect(lfoGain).connect(ensembleNode.delayTime); 
    lfo.start();
    
    ensIn.connect(ensembleNode).connect(ensWet).connect(ensOut);
    ensIn.connect(ensDry).connect(ensOut);
    ensWet.gain.value = audioState.ens.isOn ? 1 : 0;
    ensDry.gain.value = audioState.ens.isOn ? 0 : 1;


    //filter
    let filtMods = createBypassModule();
    filterIn = filtMods.in; filterOut = filtMods.out; filterWet = filtMods.wet; filterDry = filtMods.dry;
    
    filterNode = new BiquadFilterNode(audioCtx, {
      type: audioState.filter.type,
      frequency: audioState.filter.freq,
      Q: audioState.filter.res,
      detune: audioState.filter.detune,
      gain: audioState.filter.gain
    });
    
    filterIn.connect(filterNode).connect(filterWet).connect(filterOut);
    filterIn.connect(filterDry).connect(filterOut);
    filterWet.gain.value = audioState.filter.isOn ? 1 : 0;
    filterDry.gain.value = audioState.filter.isOn ? 0 : 1;

    //parallel space (delay + reverb)
    spaceIn = new GainNode(audioCtx); 
    spaceOut = new GainNode(audioCtx);
    spaceDryGain = new GainNode(audioCtx, { gain: 1 }); // Always pass dry signal
    spaceIn.connect(spaceDryGain).connect(spaceOut);

    //delay
    delaySendGain = new GainNode(audioCtx, { gain: audioState.delay.isOn ? 1 : 0 });
    delayMixGain = new GainNode(audioCtx, { gain: audioState.delay.mix });
    delayNode = new DelayNode(audioCtx, { maxDelayTime: 5.0, delayTime: audioState.delay.time });
    delayFeedback = new GainNode(audioCtx, { gain: audioState.delay.fb });
    
    delayNode.connect(delayFeedback).connect(delayNode);
    spaceIn.connect(delaySendGain).connect(delayNode).connect(delayMixGain).connect(spaceOut);

    //reverb and shimmer
    reverbSendGain = new GainNode(audioCtx, { gain: audioState.reverb.isOn ? 1 : 0 });
    reverbMixGain = new GainNode(audioCtx, { gain: audioState.reverb.mix });
    preDelayNode = new DelayNode(audioCtx, { maxDelayTime: 1.0, delayTime: audioState.reverb.pre });
    
    //conv
    reverbNode = audioCtx.createConvolver(); 
    generateReverbIR(audioState.reverb.decay, 2.0); 
    
    shimmerFilter = new BiquadFilterNode(audioCtx, { type: 'highpass', frequency: audioState.reverb.shimFreq });
    shimmerGain = new GainNode(audioCtx, { gain: audioState.reverb.shimFb });

    spaceIn.connect(reverbSendGain).connect(preDelayNode).connect(reverbNode);
    reverbNode.connect(shimmerFilter).connect(shimmerGain).connect(reverbNode);
    reverbNode.connect(reverbMixGain).connect(spaceOut);  

    //limiter
    let limitMods = createBypassModule();
    limitIn = limitMods.in; limitOut = limitMods.out; limitWet = limitMods.wet; limitDry = limitMods.dry;
    
    limiterNode = new DynamicsCompressorNode(audioCtx, {
      threshold: audioState.limit.threshold,
      knee: audioState.limit.knee,
      ratio: audioState.limit.ratio,
      attack: audioState.limit.attack,
      release: audioState.limit.release
    });
    
    limitIn.connect(limiterNode).connect(limitWet).connect(limitOut);
    limitIn.connect(limitDry).connect(limitOut);
    limitWet.gain.value = audioState.limit.isOn ? 1 : 0;
    limitDry.gain.value = audioState.limit.isOn ? 0 : 1;

    //chain all together 
    //--- MAYBE MAKE ORDER CUSTOMIZABLE LATER! ---
    setMediaRouting(audioState.routing.isMediaWet);
    effectInputBus.connect(compIn);
    compOut.connect(ensIn);
    ensOut.connect(filterIn);
    filterOut.connect(spaceIn);
    spaceOut.connect(limitIn);
    limitOut.connect(masterGain);

    limitOut.gain.value = audioState.postGain;

    //syntch worklet setup
    await audioCtx.audioWorklet.addModule('./synthprocessor.js');
    const maxPixels = 64 * 64; 
    sharedBuffer = new SharedArrayBuffer(Float32Array.BYTES_PER_ELEMENT * maxPixels * 4);
    sharedArray = new Float32Array(sharedBuffer);
    
    workletNode = new AudioWorkletNode(audioCtx, 'synthprocessor', {
      processorOptions: { sharedBuffer, maxVoices: maxPixels }, outputChannelCount: [2]
    });
    workletNode.connect(synthBus);
    synthBus.connect(effectInputBus); 

    //recoring setup
    recordDest = audioCtx.createMediaStreamDestination();
    masterGain.connect(recordDest);
    mediaRecorder = new MediaRecorder(recordDest.stream);
    mediaRecorder.ondataavailable = e => { if (e.data.size > 0) recordedChunks.push(e.data); };
    mediaRecorder.onstop = () => {
      lastBlob = new Blob(recordedChunks, { type: 'audio/webm' });
      document.getElementById("saveBtn").style.display = "inline-block";
      document.getElementById("discardBtn").style.display = "inline-block";
    };
  }
}

//reverb impulse response gen
function generateReverbIR(duration, decay) {
  if (!audioCtx) return;
  const length = audioCtx.sampleRate * duration;
  const impulse = audioCtx.createBuffer(2, length, audioCtx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const channel = impulse.getChannelData(c);
    for (let i = 0; i < length; i++) {
      channel[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  reverbNode.buffer = impulse;
}

//ui logic for effects
export function initEffectListeners() {
  
  // Generalized parameter binder
  const bindParam = (id, outId, suffix, stateObj, stateKey, nodeGetter, transform = v => v, displayTransform = v => v) => {
    const el = document.getElementById(id);
    const out = document.getElementById(outId);
    if (!el) return;

    // Load initial HTML visual states from JS Store
    el.value = stateObj[stateKey];
    if (out) out.textContent = displayTransform(stateObj[stateKey]) + suffix;

    el.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      const transformedVal = transform(val);
      
      stateObj[stateKey] = transformedVal; 
      if (out) out.textContent = displayTransform(val) + suffix; 
      
      // Live-update the node if audio is running
      if (audioCtx) {
        const audioParam = nodeGetter();
        if (audioParam && audioParam.setTargetAtTime) {
          audioParam.setTargetAtTime(transformedVal, audioCtx.currentTime, 0.05);
        } else if (audioParam !== undefined) {
           audioParam.value = transformedVal; 
        }
      }
    });
  };

  // Generalized toggle binder
  const bindToggle = (btnId, modId, stateObj, wetNodeGetter, dryNodeGetter) => {
    const btn = document.getElementById(btnId);
    const mod = document.getElementById(modId);
    if (!btn) return;

    btn.textContent = stateObj.isOn ? "ON" : "OFF";
    if (!stateObj.isOn && mod) mod.classList.add('disabled-fx');

    btn.addEventListener('click', () => {
      stateObj.isOn = !stateObj.isOn;
      const isOff = !stateObj.isOn;
      
      btn.textContent = isOff ? "OFF" : "ON";
      if (mod) {
        if (isOff) mod.classList.add('disabled-fx');
        else mod.classList.remove('disabled-fx');
      }
      
      if (audioCtx) {
        const wetNode = wetNodeGetter();
        const dryNode = dryNodeGetter ? dryNodeGetter() : null;
        if (wetNode) wetNode.gain.setTargetAtTime(isOff ? 0 : 1, audioCtx.currentTime, 0.05);
        if (dryNode) dryNode.gain.setTargetAtTime(isOff ? 1 : 0, audioCtx.currentTime, 0.05);
      }
    });
  };

  //routing
  const routingBtn = document.getElementById('routingBtn');
  if (routingBtn) {
    routingBtn.textContent = audioState.routing.isMediaWet ? "Wet" : "Dry";
    routingBtn.addEventListener('click', () => {
      audioState.routing.isMediaWet = !audioState.routing.isMediaWet;
      routingBtn.textContent = audioState.routing.isMediaWet ? "Wet" : "Dry";
      if (typeof setMediaRouting === 'function') setMediaRouting(audioState.routing.isMediaWet);
    });
  }

  // --- TOGGLES ---
  bindToggle('compToggle', 'modComp', audioState.comp, () => compWet, () => compDry);
  bindToggle('ensToggle', 'modEns', audioState.ens, () => ensWet, () => ensDry);
  bindToggle('filterToggle', 'modFilter', audioState.filter, () => filterWet, () => filterDry);
  bindToggle('delayToggle', 'modDelay', audioState.delay, () => delaySendGain, () => null);
  bindToggle('revToggle', 'modReverb', audioState.reverb, () => reverbSendGain, () => null);
  bindToggle('limitToggle', 'modLimiter', audioState.limit, () => limitWet, () => limitDry);

  // --- COMPRESSOR ---
  bindParam('compThresh', 'compThreshVal', 'dB', audioState.comp, 'threshold', () => compressor?.threshold);
  bindParam('compKnee', 'compKneeVal', '', audioState.comp, 'knee', () => compressor?.knee);
  bindParam('compRatio', 'compRatioVal', ':1', audioState.comp, 'ratio', () => compressor?.ratio);
  bindParam('compAttack', 'compAttackVal', 's', audioState.comp, 'attack', () => compressor?.attack, v => v, v => v.toFixed(3));
  bindParam('compRelease', 'compReleaseVal', 's', audioState.comp, 'release', () => compressor?.release, v => v, v => v.toFixed(2));

  // --- ENSEMBLE ---
  bindParam('ensBase', 'ensBaseVal', 's', audioState.ens, 'base', () => ensembleNode?.delayTime, v => v, v => v.toFixed(3));
  bindParam('ensRate', 'ensRateVal', 'Hz', audioState.ens, 'rate', () => lfo?.frequency, v => v, v => v.toFixed(2));
  bindParam('ensDepth', 'ensDepthVal', 's', audioState.ens, 'depth', () => lfoGain?.gain, v => v, v => v.toFixed(3));

  // --- FILTER ---
  const fType = document.getElementById('filterType');
  if (fType) {
    fType.value = audioState.filter.type;
    fType.addEventListener('change', e => {
      audioState.filter.type = e.target.value;
      if (audioCtx && filterNode) filterNode.type = e.target.value;
    });
  }
  bindParam('filtFreq', 'filtFreqVal', 'Hz', audioState.filter, 'freq', () => filterNode?.frequency);
  bindParam('filtRes', 'filtResVal', '', audioState.filter, 'res', () => filterNode?.Q, v => v, v => v.toFixed(1));
  bindParam('filtDetune', 'filtDetuneVal', ' cents', audioState.filter, 'detune', () => filterNode?.detune);
  bindParam('filtGain', 'filtGainVal', 'dB', audioState.filter, 'gain', () => filterNode?.gain);

  // --- DELAY ---
  bindParam('delayTime', 'delayTimeVal', 's', audioState.delay, 'time', () => delayNode?.delayTime, v => v, v => v.toFixed(3));
  bindParam('delayFb', 'delayFbVal', '%', audioState.delay, 'fb', () => delayFeedback?.gain, v => v, v => Math.round(v * 100));
  bindParam('delayMix', 'delayMixVal', '%', audioState.delay, 'mix', () => delayMixGain?.gain, v => v, v => Math.round(v * 100));

  // --- REVERB ---
  // revPre requires transformation from ms in UI to seconds for the node
  bindParam('revPre', 'revPreVal', 'ms', audioState.reverb, 'pre', () => preDelayNode?.delayTime, v => v / 1000, v => v);
  // Reverb decay triggers an IR rebuild
  bindParam('revDecay', 'revDecayVal', 's', audioState.reverb, 'decay', () => null, v => {
    if (audioCtx) generateReverbIR(v, 2.0); 
    return v;
  }, v => v.toFixed(1));
  bindParam('shimFreq', 'shimFreqVal', 'Hz', audioState.reverb, 'shimFreq', () => shimmerFilter?.frequency);
  bindParam('shimFb', 'shimFbVal', '%', audioState.reverb, 'shimFb', () => shimmerGain?.gain, v => v, v => Math.round(v * 100));
  bindParam('revMix', 'revMixVal', '%', audioState.reverb, 'mix', () => reverbMixGain?.gain, v => v, v => Math.round(v * 100));

  // --- LIMITER ---
  bindParam('limitThresh', 'limitThreshVal', 'dB', audioState.limit, 'threshold', () => limiterNode?.threshold, v => v, v => v.toFixed(1));
  bindParam('limitKnee', 'limitKneeVal', '', audioState.limit, 'knee', () => limiterNode?.knee);
  bindParam('limitRatio', 'limitRatioVal', ':1', audioState.limit, 'ratio', () => limiterNode?.ratio, v => v, v => v.toFixed(1));
  bindParam('limitAttack', 'limitAttackVal', 's', audioState.limit, 'attack', () => limiterNode?.attack, v => v, v => v.toFixed(3));
  bindParam('limitRelease', 'limitReleaseVal', 's', audioState.limit, 'release', () => limiterNode?.release, v => v, v => v.toFixed(2));
  bindParam('postGain', 'postGainVal', 'x', audioState, 'postGain', () => limitOut?.gain, v => v, v => v.toFixed(2));
}


//worklet and synth logic

export let isSquareWave = false;
const waveBtn = document.getElementById("waveTypeBtn");
if (waveBtn) {
  waveBtn.addEventListener("click", () => {
    isSquareWave = !isSquareWave;
    waveBtn.textContent = isSquareWave ? "Square" : "Sawtooth";
    if (workletNode && workletNode.port) {
      workletNode.port.postMessage({ type: 'SET_WAVEFORM', value: isSquareWave });
    }
    drawHarmonicPreview(harmonicSaturationStep);
  });
}

export function sendPixelsToAudio(pixels, gridSize) {
  if (!sharedArray) return;
  const totalPixels = gridSize * gridSize;

  if (!previousPixels || previousPixels.length !== pixels.length) {
    previousPixels = new Uint8Array(pixels.length);
  }

  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 4;
    const r = pixels[idx];
    const g = pixels[idx + 1];
    const b = pixels[idx + 2];

    const prevR = previousPixels[idx];
    const prevG = previousPixels[idx + 1];
    const prevB = previousPixels[idx + 2];

    const diff = Math.abs(r - prevR) + Math.abs(g - prevG) + Math.abs(b - prevB);

    previousPixels[idx] = r;
    previousPixels[idx + 1] = g;
    previousPixels[idx + 2] = b;

    const { h, s, i: intensity } = rgb2hsi(r, g, b);

    let lambda = hueToWavelength(h);
    if (!isFinite(lambda) || lambda <= 0) lambda = 550;

    let f = wavelengthToFreq(lambda);
    if (!isFinite(f)) f = 440;

    const mappedFreq = quantizeToAllowedNote(f);

    //amp scaled by grid size
    let gainValue = (intensity / 255) * oscVolume / Math.sqrt(totalPixels);

    if (diffThreshold > 0 && diff <= diffThreshold) {
      gainValue = 0; 
    }

    //left and right panned by x vlaue of pixel
    const x = i % gridSize;
    const leftPan = 0.5 + (0.5 - ((x + 0.5) / gridSize)) * initialStereoWidth;
    const harmonics = Math.max(1, Math.floor(s * harmonicSaturationStep));

    sharedArray[idx] = mappedFreq;
    sharedArray[idx + 1] = gainValue;
    sharedArray[idx + 2] = leftPan;
    sharedArray[idx + 3] = harmonics;

    analysisBuffer[i] = {
      x, y: Math.floor(i / gridSize),
      r, g, b, h, s, intensity, lambda, f, mappedFreq,
      gainValue, leftPan, harmonics,
      note: freqToNote(mappedFreq).note,
      detune: freqToNote(mappedFreq).detune,
      cents: freqToNote(mappedFreq).cents
    };

    if (recording && getActiveNotes().length > 0) {
      if (lastMidiTime === 0) lastMidiTime = Date.now();
      const now = Date.now();
      const deltaMs = now - lastMidiTime;
      
      const midiNote = Math.round(69 + 12 * Math.log2(mappedFreq / 440));
      const velocity = Math.min(127, Math.floor((intensity / 255) * 127));
      const isAudible = gainValue > 0.0001; // Gate

      if (isAudible) {
        if (!pixelToMidiNote.has(i) || pixelToMidiNote.get(i).note !== midiNote) {
          if (pixelToMidiNote.has(i)) {
            midiEvents.push({ delta: deltaMs, msg: [0x80, pixelToMidiNote.get(i).note, 0] }); //note off
            lastMidiTime = now;
          }
          midiEvents.push({ delta: deltaMs, msg: [0x90, midiNote, velocity] }); //note on
          pixelToMidiNote.set(i, { note: midiNote });
          lastMidiTime = now;
        }
      } else if (pixelToMidiNote.has(i)) {
        midiEvents.push({ delta: deltaMs, msg: [0x80, pixelToMidiNote.get(i).note, 0] }); //note off
        pixelToMidiNote.delete(i);
        lastMidiTime = now;
      }
    }
  }

  //silence!
  for (let i = totalPixels; i < 64 * 64; i++) {
    const idx = i * 4;
    sharedArray[idx] = 0;
    sharedArray[idx + 1] = 0;
    sharedArray[idx + 2] = 0;
    sharedArray[idx + 3] = 0;
  }
}

export function isAudioRunning() {
  return audioCtx && audioCtx.state === 'running';
}

function freqToNote(freq) {
  if (!Number.isFinite(freq) || freq <= 0) {
    return { note: '-', detune: '-', cents: 0 };
  }
  const A4 = a4Tuning;
  const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const nFloat = 69 + 12 * Math.log2(freq / A4);
  const n = Math.round(nFloat);
  const noteIndex = (n + 1200) % 12;
  const octave = Math.floor(n / 12) - 1;
  const f0 = A4 * Math.pow(2, (n - 69) / 12);
  const cents = 1200 * Math.log2(freq / f0);
  let detune = Math.abs(cents) <= 5 ? '≈' : (cents > 0 ? '+' : '-');
  return { note: noteNames[noteIndex] + octave, detune, cents };
}

function quantizeToAllowedNote(freq) {
  const active = getActiveNotes();
  if (!active.length) return freq;

  const noteNames = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const A4 = a4Tuning;
  let closestFreq = freq;
  let smallestCents = Infinity;

  for (let octave = minOctave; octave <= maxOctave; octave++) {
    for (const note of active) {
      const index = noteNames.indexOf(note);
      if (index === -1) continue;
      const midi = index + (octave + 1) * 12;
      const targetFreq = A4 * Math.pow(2, (midi - 69) / 12);
      const centsDiff = Math.abs(1200 * Math.log2(freq / targetFreq));
      if (centsDiff < smallestCents) {
        smallestCents = centsDiff;
        closestFreq = targetFreq;
      }
    }
  }

  if (Math.random() < Math.pow(octaveVariation, 4)) {
    const midiNumber = 69 + 12 * Math.log2(closestFreq / a4Tuning);
    const currentOctave = Math.floor(midiNumber / 12) - 1;
    const minShift = minOctave - currentOctave;
    const maxShift = maxOctave - currentOctave;
    const shift = Math.floor(Math.random() * (maxShift - minShift + 1)) + minShift;
    closestFreq = closestFreq * Math.pow(2, shift);
  }

  const correction = 1 - Math.pow(variation, 4);
  return freq + (closestFreq - freq) * correction;
}

//recording logic lalala

export function toggleRecording() {
  const recButton = document.getElementById("recordBtn");
  const timerDisplay = document.getElementById("recordTimer");
  if (!mediaRecorder) return;

  if (!recording) {
    mediaRecorder.start();
    recording = true;
    recordingStartTime = Date.now();
    startTimer();
    if(timerDisplay) timerDisplay.style.display = "inline-block";
  } else {
    mediaRecorder.stop();
    recording = false;
    stopTimer();
    if(recButton) recButton.disabled = true;
    if (midiEvents.length > 0) {
      document.getElementById("saveMidiBtn").style.display = "inline-block";
    }
  }
}

export function isRecording() { return recording; }

export function saveRecording() {
  if (!lastBlob) return;
  const url = URL.createObjectURL(lastBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "recording.webm";
  a.click();
  URL.revokeObjectURL(url);
  resetRecordingUI();
}

export function discardRecording() {
  lastBlob = null;
  resetRecordingUI();
}

function startTimer() {
  const timerDisplay = document.getElementById("recordTimer");
  timerInterval = setInterval(() => {
    const elapsed = Date.now() - recordingStartTime;
    if(timerDisplay) timerDisplay.textContent = formatTime(elapsed);
  }, 200);
}

function stopTimer() { clearInterval(timerInterval); }

function formatTime(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function resetRecordingUI() {
  recordedChunks = [];
  lastBlob = null;
  const timerDisplay = document.getElementById("recordTimer");
  const saveBtn = document.getElementById("saveBtn");
  const discardBtn = document.getElementById("discardBtn");
  const recButton = document.getElementById("recordBtn");
  const saveMidiBtn = document.getElementById("saveMidiBtn");

  if(timerDisplay) {
    timerDisplay.textContent = "00:00";
    timerDisplay.style.display = "none";
  }
  if(saveBtn) saveBtn.style.display = "none";
  if(discardBtn) discardBtn.style.display = "none";
  if(recButton) {
    recButton.disabled = false;
    recButton.classList.remove("is-active");
  }
  if(saveMidiBtn) saveMidiBtn.style.display = "none";
  midiEvents = [];
  pixelToMidiNote.clear();
  lastMidiTime = 0;
}

export function saveMidi() {
  if (midiEvents.length === 0) return;

  //clear hanging notes
  const now = Date.now();
  for (let [pixelIdx, noteData] of pixelToMidiNote) {
      midiEvents.push({ delta: now - lastMidiTime, msg: [0x80, noteData.note, 0] });
      lastMidiTime = now;
  }
  pixelToMidiNote.clear();

  const writeVarLen = (val) => {
      let buffer = [val & 0x7F];
      while (val >>= 7) buffer.push((val & 0x7F) | 0x80);
      return buffer.reverse();
  };
  
  let trackData = [];
  for (const ev of midiEvents) {
      const ticks = Math.floor(ev.delta); //Approx 1 tick = 1ms at 120bpm/500TPQ
      trackData.push(...writeVarLen(ticks));
      trackData.push(...ev.msg);
  }
  trackData.push(...writeVarLen(0), 0xFF, 0x2F, 0x00); //end of track

  const write32 = (val) => [(val >> 24) & 0xFF, (val >> 16) & 0xFF, (val >> 8) & 0xFF, val & 0xFF];
  const write16 = (val) => [(val >> 8) & 0xFF, val & 0xFF];

  let header = [...[77, 84, 104, 100], ...write32(6), ...write16(0), ...write16(1), ...write16(500)];
  let trackHeader = [...[77, 84, 114, 107], ...write32(trackData.length)];

  const blob = new Blob([new Uint8Array([...header, ...trackHeader, ...trackData])], { type: 'audio/midi' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'chroma_sequence.mid';
  a.click();
  URL.revokeObjectURL(url);
}