import Clutter from 'gi://Clutter';

import {offscreenGeometry} from './roundedClip.js';
import {registerShader} from './shaderEffect.js';

export const EdgeFadeEffect = registerShader(
class EdgeFadeEffect extends Clutter.ShaderEffect {
    _init(fadeWidth) {
        super._init({enabled: false});
        // Each instance must initialize every uniform of the shared program.
        this.set_uniform_float('fadeWidth', 1, [fadeWidth]);
        this.setGeometry(1, 1);
        this.setStrengths(0, 0);
    }

    setGeometry(width, height) {
        if (width === this.width && height === this.height)
            return;
        const {size, offset} = offscreenGeometry(width, height);
        if (width !== this.width)
            this.set_uniform_float('actorWidth', 1, [width]);
        if (!this.size || size.some((value, i) => value !== this.size[i]))
            this.set_uniform_float('fadeSize', 2, size);
        if (!this.offset || offset.some((value, i) => value !== this.offset[i]))
            this.set_uniform_float('fadeOffset', 2, offset);
        this.width = width;
        this.height = height;
        this.size = size;
        this.offset = offset;
    }

    setStrengths(left, right) {
        if (left === this.left && right === this.right)
            return;
        this.left = left;
        this.right = right;
        this.set_uniform_float('strength', 2, [left, right]);
    }
}, `uniform sampler2D tex; uniform float actorWidth; uniform float fadeWidth;
    uniform vec2 fadeSize; uniform vec2 fadeOffset; uniform vec2 strength;`, `
    vec2 uv = cogl_tex_coord_in[0].xy;
    float x = uv.x * fadeSize.x + fadeOffset.x;
    vec2 edges = clamp(vec2(x, actorWidth - x) / fadeWidth, 0.0, 1.0);
    vec2 alpha = mix(vec2(1.0), edges, strength);
    cogl_color_out = cogl_color_in * texture2D(tex, uv) * alpha.x * alpha.y;
`);
