# Chromalectronica

Chromalectronica is a video-to-audio synthesizer that maps pixel HSI values from video or webcam feeds to notes, approximating each color's natural frequency and using octave division to bring it into audible range, with saturation controlling harmonics and intensity controlling amplitude. Includes fps/resolution scaling, autokeying, and audio effects. Each frame is downsampled on the GPU to an N×N grid (1–64) and every pixel drives one oscillator.

Try it our for yourself on https://chromalectronica.dvoronkov.com!!!!!

## Pixel to voice

| Pixel property | Sound parameter |
| --- | --- |
| Hue | Wavelength (hue 0–360 mapped to roughly 700–316 nm), converted to optical frequency and divided by 2^40 |
| Intensity | Amplitude, scaled by 1/N |
| Saturation | Harmonic count, up to the Maximum Harmonics setting |
| x position | Stereo pan, scaled by Stereo Width |
| Change since previous frame | Voice is muted if the summed RGB difference is at or below the Difference Threshold |

The resulting frequency is snapped to the nearest note among those toggled on the key mapper, within Min/Max Octave and tuned to A4. With no notes toggled it is left unquantised. Key Variation blends back towards the raw frequency, and Octave Variation randomly shifts octaves.

## Audio path

Additive synth in an `AudioWorklet` (up to 64×64 = 4096 voices, sine table with 1/k harmonics, sawtooth or square), fed through a `SharedArrayBuffer`:

```
synth -> compressor -> ensemble -> filter -> delay + reverb (shimmer) -> limiter -> master
```

Each effect can be bypassed. Audio from the video or microphone can be routed dry or through the chain. Output can be recorded to `.webm`, and a recording can also be saved as MIDI.

Input is an uploaded video file or a live camera and microphone.

## Run

```
npm install
npm start
```

Serves on <http://localhost:8080>. Requires Node 22.7 or newer.

`SharedArrayBuffer` needs cross-origin isolation. `server.js` sets `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, and `_headers` sets the same on hosts that read that format (Cloudflare Pages, Netlify). A static host without these headers will not work.

## Files

| File | Role |
| --- | --- |
| `main.js` | UI wiring, render loop, camera, key mapper |
| `audio.js` | Audio graph, pixel to voice mapping, recording, MIDI export |
| `synthprocessor.js` | AudioWorklet oscillator bank |
| `colors.js` | RGB to HSI, hue to wavelength to frequency |
| `webgl.js`, `shader.*` | Video texture and downsampling to the pixel grid |
| `analysis.js` | Per-pixel analysis buffer behind the on-screen pixel dump |