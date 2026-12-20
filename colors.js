export function rgb2hsi(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const i = (r + g + b) / 3;

    const minVal = Math.min(r, g, b);
    const s = i === 0 ? 0 : 1 - minVal / i;

    let h = 0;
    if (s !== 0) {
        const num = 0.5 * ((r - g) + (r - b));
        const den = Math.sqrt((r - g)*(r - g) + (r - b)*(g - b));
        let theta = Math.acos(Math.max(-1, Math.min(1, num / den)));
        h = (b <= g) ? theta : 2*Math.PI - theta;
    }
    h = h * 180 / Math.PI; // degrees
    return { h, s, i: i*255 };
}

// hue to wavelength
export function hueToWavelength(h) {
    if (h < 120) {          //red-green
        return 700 - 1.25 * h;
    } else if (h < 240) {   //green-blue
        return 550 - 0.5 * (h - 120);
    } else {                //blue - magenta/ uv
        return 490 - 1.45 * (h - 240);
    }
}

//wavelength to audible frequency
export function wavelengthToFreq(lambda) {
    if (!lambda || !isFinite(lambda)) lambda = 550;

    //optical frequency
    let f = 3e8 / (lambda * 1e-9);

    //fixed fold
    const fold = Math.pow(2, 40);
    f /= fold;

    return f;
}