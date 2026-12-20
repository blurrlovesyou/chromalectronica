const TABLE_SIZE = 4096; //lookup table
const TABLE_MASK = TABLE_SIZE - 1;

const PHASE_SHIFT = 32;
const PHASE_SCALE = Math.pow(2, PHASE_SHIFT);

const sinTable = new Float32Array(TABLE_SIZE);
for (let i = 0; i < TABLE_SIZE; i++) {
  sinTable[i] = Math.sin((i / TABLE_SIZE) * Math.PI * 2);
}

//pre compute 1/k values to avoid division
const harmonicAmps = new Float32Array(129);
for (let k = 1; k <= 128; k++) harmonicAmps[k] = 1 / k;

class SynthProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { sharedBuffer, maxVoices } = options.processorOptions;
    this.data = new Float32Array(sharedBuffer);
    this.maxVoices = maxVoices;
    this.phases = new Float32Array(maxVoices);

    this.isSquare = false;

    //listen for the toggle message
    this.port.onmessage = (event) => {
      if (event.data.type === 'SET_WAVEFORM') {
        this.isSquare = event.data.value;
      }
    };
  }

  process(inputs, outputs) {
    const outputL = outputs[0][0];
    const outputR = outputs[0][1];
    const frames = outputL.length;
    const isSquare = this.isSquare; //local copy for speed
    const kStep = isSquare ? 2 : 1;

    outputL.fill(0);
    outputR.fill(0);

    const data = this.data;
    const phases = this.phases;
    const sTable = sinTable;
    const hAmps = harmonicAmps;
    const invSampleRate = 1 / sampleRate;

    for (let v = 0; v < this.maxVoices; v++) {
      const idx = v << 2;
      const amp = data[idx + 1];

      //amp gate -> skip if almost inaudible
      if (amp < 0.0001) continue;

      const freq = data[idx];
      const panL = data[idx + 2];
      const panR = 1 - panL;
      const harmonics = Math.min(128, data[idx + 3] | 0);

      let phase = phases[v];
      const phaseInc = freq * invSampleRate;
      
      const gainL = amp * panL;
      const gainR = amp * panR;

      //if harmonics = 1 use faster path
      if (harmonics <= 1) {
        for (let s = 0; s < frames; s++) {
          const sample = sTable[(phase * TABLE_SIZE) & TABLE_MASK];
          outputL[s] += sample * gainL;
          outputR[s] += sample * gainR;
          phase = (phase + phaseInc) % 1;
        }
      } else { //heavy fourier path
        for (let s = 0; s < frames; s++) {
          let signal = 0;
          let normalizer = 0;

          for (let k = 1; k <= harmonics * kStep; k+=kStep) {
            const hIdx = ((phase * k * TABLE_SIZE) & TABLE_MASK);
            const hAmp = hAmps[k];
            signal += sTable[hIdx] * hAmp;
            normalizer += hAmp;
          }

          const finalSample = signal / normalizer;
          outputL[s] += finalSample * gainL;
          outputR[s] += finalSample * gainR;

          phase = (phase + phaseInc) % 1;
        }
      }
      phases[v] = phase;
    }

    return true;
  }
}

registerProcessor("synthprocessor", SynthProcessor);