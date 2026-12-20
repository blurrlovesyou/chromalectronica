precision mediump float;

uniform sampler2D tex;
varying vec2 vUv;

void main() {
  // vUv already corresponds to one output pixel
  gl_FragColor = texture2D(tex, vUv);
}
