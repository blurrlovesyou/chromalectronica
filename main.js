import { 
  initAudio, 
  sendPixelsToAudio, 
  setMasterVolume, 
  setOscVolume, 
  isAudioRunning, 
  connectVideoElement, 
  toggleRecording,
  saveRecording,
  discardRecording,
  isSquareWave,
  connectCameraStream,
  updateMicVolume,
  clearAudioInput,
  setAudioChannels,
  setDiffThreshold,
  saveMidi
} from './audio.js';

import { initGL } from './webgl.js';
import { analysisBuffer } from './analysis.js';

const video = document.getElementById('video');
const input = document.getElementById('videoInput');

const originalCanvas = document.getElementById('originalCanvas');
const processedCanvas = document.getElementById('processedCanvas');
const octx = originalCanvas.getContext('2d');
const gl = processedCanvas.getContext('webgl');


//sliders
const slider = document.getElementById('pixelSlider'); //res slider
const pixelLabel = document.getElementById('pixelValue');
export let gridSize = parseInt(slider.value);
pixelLabel.textContent = `${gridSize}×${gridSize}`;

const volumeSlider = document.getElementById('volumeSlider');
const volumeValue = document.getElementById('volumeValue');
const masterVol = document.getElementById('masterVol');
const masterVolume = document.getElementById('masterVolume');
const videoVol = document.getElementById('videoVol');
const videoVolume = document.getElementById('videoVolume');

let timeScale = 1.0;
let baseFPS = 30;
let fpsFactor = 1.0;

let targetFPS = 30;
let lastFrameTime = 0;

const speedSlider = document.getElementById('speedSlider');
const speedLabel = document.getElementById('speedLabel');
const fpsSlider = document.getElementById('fpsSlider');
const fpsLabel = document.getElementById('fpsLabel');
const pixelDump = document.getElementById('pixelDump');
const bgVideo = document.getElementById('bgVideo');

//buttons
const pauseButton = document.getElementById("pauseBtn");
let paused = false;
const freezeButton = document.getElementById("freezeBtn");
let freezed = false;
const backButton = document.getElementById("frameBackBtn");
const forwardButton = document.getElementById("frameForwardBtn");
const recButton = document.getElementById("recordBtn");
const saveBtn = document.getElementById("saveBtn");
const discardBtn = document.getElementById("discardBtn");

//---------

function recomputeFPS() {
  const effectiveMaxFPS = Math.max(5, Math.min(60, baseFPS * timeScale));
  targetFPS = effectiveMaxFPS * fpsFactor;
  fpsLabel.textContent = `${targetFPS.toFixed(1)} FPS`;
}

speedSlider.addEventListener('input', () => {
  timeScale = parseFloat(speedSlider.value);
  speedLabel.textContent = `${timeScale.toFixed(2)}×`;

  video.playbackRate = timeScale;
  bgVideo.playbackRate = timeScale;
  recomputeFPS();
});

fpsSlider.addEventListener('input', () => {
  fpsFactor = parseFloat(fpsSlider.value);
  recomputeFPS();
});


//osc volume
volumeSlider.addEventListener('input', () => {
  const v2 = parseInt(volumeSlider.value) / 100; 
  setOscVolume(v2);
  volumeValue.textContent = volumeSlider.value + '%';
});

masterVol.addEventListener('input', () => {
  const v1 = parseInt(masterVol.value) / 100;
  const v3 = parseInt(videoVol.value) / 100;
  setMasterVolume(v1);
  video.volume = parseFloat(v1 * v3);
  masterVolume.textContent = masterVol.value + '%';
});

function syncVideoVolume() {
  const v1 = parseInt(videoVol.value) / 100;
  const v2 = parseInt(masterVol.value) / 100;
  const finalVol = parseFloat(v1 * v2);
  video.volume = finalVol;
  updateMicVolume(finalVol);
  
  videoVolume.textContent = videoVol.value + '%';
  const label = document.querySelector('label[for="videoVol"]') || videoVol.parentElement;
  label.firstChild.textContent = isCameraMode ? "Mic Volume " : "Video Volume ";
}

videoVol.addEventListener('input', syncVideoVolume);


//button clicks!!1
pauseButton.addEventListener("click", () => {
  if(!paused){
    pauseButton.classList.add('is-active');
    freezeButton.disabled = true;
    forwardButton.disabled = false;
    backButton.disabled = false;

    video.volume = 0;
    setMasterVolume(0);
    bgVideo.pause();
    video.pause();
    paused = true;
  } else {
    pauseButton.classList.remove('is-active');
    freezeButton.disabled = false;
    forwardButton.disabled = true;
    backButton.disabled = true;

    const v1 = parseInt(masterVol.value) / 100;
    const v2 = parseInt(volumeSlider.value) / 100;
    const v3 = parseInt(videoVol.value) / 100;
    setMasterVolume(v1);
    video.volume = parseFloat(v1 * v3);
    bgVideo.play();
    video.play();
    paused = false;
  }
});

freezeButton.addEventListener("click", () => {
  if(!freezed){
    freezeButton.classList.add('is-active');
    forwardButton.disabled = false;
    backButton.disabled = false;
    pauseButton.disabled = true;

    bgVideo.pause();
    video.pause();
    freezed = true;
  } else {
    freezeButton.classList.remove('is-active');
    forwardButton.disabled = true;
    backButton.disabled = true;
    pauseButton.disabled = false;

    bgVideo.play();
    video.play();
    freezed = false;
  }
});

forwardButton.addEventListener("click", () => {
  video.currentTime += 1/baseFPS;
  bgVideo.currentTime += 1/baseFPS;
});

backButton.addEventListener("click", () => {
  video.currentTime -= 1/baseFPS;
  bgVideo.currentTime -= 1/baseFPS;
});

recButton.addEventListener("click", () => {
  toggleRecording();
  recButton.classList.toggle('is-rec');
});

const saveMidiBtn = document.getElementById("saveMidiBtn");
if (saveMidiBtn) {
  saveMidiBtn.addEventListener("click", () => {
    saveMidi();
  });
}

saveBtn.addEventListener("click", () => {
  saveRecording();
});

discardBtn.addEventListener("click", () => {
  discardRecording();
});
//----

function resizeProcessedCanvas() {
  processedCanvas.width = gridSize;
  processedCanvas.height = gridSize;
  gl.viewport(0, 0, gridSize, gridSize);
}

//grid adjustments
slider.addEventListener('input', () => {
  gridSize = parseInt(slider.value);
  pixelLabel.textContent = `${gridSize}×${gridSize}`;

  //invalidate old state of osc info dump
  analysisBuffer.length = 0;
  pixelDump.textContent = '';

  resizeProcessedCanvas();
});

const diffSlider = document.getElementById('diffSlider');
const diffValue = document.getElementById('diffValue');
diffSlider.addEventListener('input', e => {
  setDiffThreshold(parseInt(e.target.value));
  diffValue.textContent = e.target.value;
});


//load and play video
let videoConnected = false;


input.addEventListener('change', async e => {
  if (isCameraMode) stopCamera();
  video.muted = false;

  const file = e.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);

  video.src = url;
  bgVideo.src = url;

  await initAudio(gridSize);

  if (!videoConnected) {
    connectVideoElement(video);
    videoConnected = true;
  }

  syncVideoVolume();

  try {
    await video.play();
    await bgVideo.play();
  } catch (err) {
    console.error("Video play failed:", err);
  }

  pauseButton.disabled = false;
  freezeButton.disabled = false;
  recButton.disabled = false;
});

function drawOriginal() {
  if (video.readyState >= 2) {

    const ratio = video.videoWidth / video.videoHeight;
    originalCanvas.height = originalCanvas.width / ratio;
    octx.drawImage(video, 0, 0, originalCanvas.width, originalCanvas.height);
  }
}

let glState;
initGL(gl, processedCanvas, resizeProcessedCanvas).then(state => {
  glState = state;
});


const pixels = new Uint8Array(64 * 64 * 4); //current limit 32x32 pixels (CHANGE LATER)

function render(timestamp) {
  if (!lastFrameTime) lastFrameTime = timestamp;

  const delta = timestamp - lastFrameTime;
  const frameInterval = 1000 / targetFPS;

  if (delta >= frameInterval) {
    lastFrameTime = timestamp - (delta % frameInterval);

    drawOriginal();

    if (glState && video.readyState >= 2) {
      gl.bindTexture(gl.TEXTURE_2D, glState.tex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGB,
        gl.RGB,
        gl.UNSIGNED_BYTE,
        video
      );

      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.readPixels(
        0,
        0,
        gridSize,
        gridSize,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels
      );

        if (isAudioRunning() && !freezed) {
          sendPixelsToAudio(pixels, gridSize);
          updatePixelDumpFromAnalysis(gridSize);
        }
    }
  }

  requestAnimationFrame(render);
}

//osc values dumpx
function updatePixelDumpFromAnalysis(gridSize) {
  let out = '';

  for (let i = 0; i < analysisBuffer.length; i++) {
    const p = analysisBuffer[i];
    if (!p) continue;

    out +=
      `rgb(${p.r},${p.g},${p.b}) ` +
      `hsi(${p.h.toFixed(0)},${p.s.toFixed(2)},${p.intensity.toFixed(0)}) ` +
      `λ=${p.lambda.toFixed(0)}nm ` +

      `gain=${p.gainValue.toFixed(5)} ` +
      `pan=${p.leftPan.toFixed(1)} ` +
      `hrm=${p.harmonics} ` +

      `f=${p.f.toFixed(1)}hz ` +
      `-> ${p.note} (${p.mappedFreq.toFixed(1)}hz, ${p.detune}${Math.abs(p.cents).toFixed(2)}) : ` +
      `(${p.x},${p.y})\n`;
  }

  pixelDump.textContent = out;
}

//notes mapper
document.querySelectorAll("#piano button").forEach(key => {
  key.addEventListener("click", () => {
    key.classList.toggle("active");
  });
});

export function getActiveNotes() {
  return [...document.querySelectorAll("#piano button.active")]
    .map(b => b.dataset.note);
}

export let a4Tuning = 440;
export let variation = 0;
export let octaveVariation = 0;
export let minOctave = 3;
export let maxOctave = 6;

const a4Slider = document.getElementById("a4Slider");
const a4Value = document.getElementById("a4Value");
const variationSlider = document.getElementById("variationSlider");
const variationValue = document.getElementById("variationValue");
const octaveSlider = document.getElementById("octaveSlider");
const octaveValue = document.getElementById("octaveValue");
const minOctaveSlider = document.getElementById("minOctaveSlider");
const minOctaveValue = document.getElementById("minOctaveValue");
const maxOctaveSlider = document.getElementById("maxOctaveSlider");
const maxOctaveValue = document.getElementById("maxOctaveValue");

a4Slider.addEventListener("input", e => {
  a4Tuning = parseFloat(e.target.value);
  a4Value.textContent = a4Tuning;
});
variationSlider.addEventListener("input", e => {
  variation = parseFloat(e.target.value) / 100;
  variationValue.textContent = e.target.value;
});
octaveSlider.addEventListener("input", e => {
  octaveVariation = parseFloat(e.target.value) / 100;
  octaveValue.textContent = e.target.value;
});

minOctaveSlider.addEventListener("input", e => {
  minOctave = parseInt(e.target.value);
  minOctaveValue.textContent = e.target.value;

  if (minOctave > maxOctave) {
    maxOctave = minOctave;
    maxOctaveSlider.value = minOctave;
    maxOctaveValue.textContent = minOctave;
  }
});

maxOctaveSlider.addEventListener("input", e => {
  maxOctave = parseInt(e.target.value);
  maxOctaveValue.textContent = e.target.value;

  if (maxOctave < minOctave) {
    minOctave = maxOctave;
    minOctaveSlider.value = maxOctave;
    minOctaveValue.textContent = maxOctave;
  }
});

//harmonic saturatoin
export let harmonicSaturationStep = 8;
const harmonicSlider = document.getElementById("harmonicSlider");
const harmonicValue = document.getElementById("harmonicValue");
harmonicSlider.addEventListener("input", e => {
  harmonicSaturationStep = parseFloat(e.target.value);
  harmonicValue.textContent = e.target.value;
  drawHarmonicPreview(harmonicSaturationStep);
});

//stereo width
export let stereoWidth = 1;
const stereoSlider = document.getElementById("stereoSlider");
const stereoValue = document.getElementById("stereoValue");
stereoSlider.addEventListener("input", e => {
  stereoWidth = parseFloat(e.target.value) / 100;
  stereoValue.textContent = e.target.value;
});

//harmonic graph
const harmonicCanvas = document.getElementById("harmonicCanvas");
const ctx = harmonicCanvas.getContext("2d");

export function drawHarmonicPreview(maxHarmonics) {
  const width = harmonicCanvas.width;
  const height = harmonicCanvas.height;
  const padding = 20;
  const drawWidth = width - padding * 2;
  const drawHeight = height - padding * 2;
  const centerY = height / 2;

  ctx.clearRect(0, 0, width, height); //clear
  

  //axis
  ctx.strokeStyle = "hsla(0, 0%, 100%, 0.3)";
  ctx.beginPath();
  ctx.moveTo(padding, centerY);
  ctx.lineTo(width - padding, centerY);
  ctx.stroke();

  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2;
  ctx.beginPath();

  const kStep = isSquareWave ? 2 : 1;

  for (let x = 0; x <= drawWidth; x++) {
    const t = x / drawWidth;
    let sample = 0;
    let normalizer = 0;

    //match the match in the worklet
    for (let k = 1; k <= maxHarmonics * kStep; k+=kStep) {
      const amp = 1 / k;
      sample += Math.sin(t * Math.PI * 2 * k) * amp;
      normalizer += Math.pow(amp, 2);
    }

    const y = centerY - (sample / normalizer) * (drawHeight / 2);

    if (x === 0) ctx.moveTo(padding + x, y);
    else ctx.lineTo(padding + x, y);
  }
  ctx.stroke();

  ctx.fillStyle = "hsla(0, 0%, 100%, 0.3)";
  ctx.font = "0.7em monospace";
  ctx.fillText(`${maxHarmonics} Maximum Harmonics`, 5, 12);
}


//camera input + mic
const cameraBtn = document.getElementById('cameraBtn');
let isCameraMode = false;
let currentStream = null;

async function startCamera() {
  try {
    currentStream = await navigator.mediaDevices.getUserMedia({
      video: true,
      audio: {
        //remove horrid auto processing
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        sampleRate: 48000 
      }
    });

    isCameraMode = true;

    video.srcObject = currentStream;
    bgVideo.srcObject = currentStream;
    video.src = ""; //clear old files
    bgVideo.src = "";
    video.muted = true; ///RIGHT HEREE AAAAAAAAAAAA

    await initAudio(gridSize);
    connectCameraStream(currentStream);
    syncVideoVolume();

    video.play();
    bgVideo.play();

    input.value = ""; //so i can reupload same file after starting cam
    
    //disable speed slider
    speedSlider.disabled = true;
    speedSlider.style.opacity = "0.3";
    backButton.disabled = true;
    forwardButton.disabled = true;
    speedLabel.textContent = "Live";

    pauseButton.disabled = false;
    freezeButton.disabled = false;
    recButton.disabled = false;
    
    cameraBtn.classList.add('is-active');
    cameraBtn.textContent = "Stop Camera";

  } catch (err) {
    console.error("Error accessing camera:", err);
    alert("Could not access camera or microphone.");
  }
}

function stopCamera() {
  if (currentStream) {
    currentStream.getTracks().forEach(track => track.stop());
  }
  video.srcObject = null;
  bgVideo.srcObject = null;
  isCameraMode = false;
  
  speedSlider.disabled = false;
  speedSlider.style.opacity = "1";
  cameraBtn.textContent = "Enable Camera";
  cameraBtn.classList.remove('is-active');
  timeScale = parseFloat(speedSlider.value);
  speedLabel.textContent = `${timeScale.toFixed(2)}×`;
}

cameraBtn.addEventListener('click', () => {
  if (!isCameraMode) {
    startCamera();
  } else {
    stopCamera();
    
    clearAudioInput();

    octx.clearRect(0, 0, originalCanvas.width, originalCanvas.height);
    gl.clearColor(0, 0, 0, 0); 
    gl.clear(gl.COLOR_BUFFER_BIT);

    pixelDump.textContent = '';
  }
});

//mono/stereo switch
let isMono = false;
const monoButton = document.getElementById("monoButton");

monoButton.addEventListener('click', () => {
  isMono = !isMono;
  setAudioChannels(isMono);
  monoButton.textContent = isMono ? "Mono" : "Stereo";
});

render();
drawHarmonicPreview(8);