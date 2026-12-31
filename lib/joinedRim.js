import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {box, cogl, sharedSnippet} from './glass.js';
import {sameValues} from './glassMath.js';

const DECLARATIONS = `
uniform vec2 rim_size;
uniform vec4 rim_radii;
uniform vec2 rim_ends;
uniform vec4 rim_color;
uniform float rim_scale;
float rim_cover(float distance, float pixel) {
    return clamp(0.5 - distance / pixel, 0.0, 1.0);
}
float rim_box(vec2 point, vec2 start, vec2 end, float radius) {
    vec2 half_size = (end - start) * 0.5;
    vec2 corner = abs(point - start - half_size) - half_size + vec2(radius);
    return length(max(corner, vec2(0.0))) + min(max(corner.x, corner.y), 0.0) - radius;
}
`;
// The same widths as litEdge() in features/dynamicColor.js: 1px on top, 0.7px at the sides and 0.4px below.
const SOURCE = `
vec2 point = cogl_tex_coord_in[0].st * rim_size;
float pixel = max(fwidth(point.y), 0.0001);
bool left = point.x < rim_size.x * 0.5;
float middle = clamp(rim_size.y * 0.5, max(rim_radii.x, rim_radii.y),
    max(rim_size.y - max(rim_radii.z, rim_radii.w), max(rim_radii.x, rim_radii.y)));
bool top = point.y < middle;
float radius = top ? (left ? rim_radii.x : rim_radii.y) : (left ? rim_radii.w : rim_radii.z);
float side = 0.7 * rim_scale;
float around = rim_cover(rim_box(point, vec2(0.0), rim_size, radius), pixel) *
    (1.0 - rim_cover(rim_box(point, vec2(side, rim_scale), rim_size - vec2(side, 0.4 * rim_scale),
        max(radius - side, 0.0)), pixel));
float sides = 1.0 - rim_cover(abs(point.x - rim_size.x * 0.5) - rim_size.x * 0.5 + side, pixel);
float alpha = rim_color.a * mix(sides, around, top ? rim_ends.x : rim_ends.y);
cogl_color_out = vec4(rim_color.rgb * alpha, alpha);
`;

// Cards in a stack share one rim: each draws its sides, and closes only the ends where the stack ends. A card that a
// swipe takes out of the stack closes both. CSS turns it on with -andromeda-rim. It paints under the card's own fill.
export const JoinedRimEffect = GObject.registerClass(
class JoinedRimEffect extends Clutter.Effect {
    // Radii in CSS px, clockwise from the top left, and how closed the top and the bottom are, from 0 to 1.
    setShape(radii, ends) {
        const shape = [...radii, ...ends];
        if (sameValues(this._shape, shape))
            return;
        this._shape = shape;
        this.queue_repaint();
    }

    vfunc_paint(node, paintContext, flags) {
        const actor = this.get_actor();
        const [found, color] = actor.get_theme_node().lookup_color('-andromeda-rim', false);
        const {x1, y1, x2, y2} = actor.allocation;
        const width = x2 - x1, height = y2 - y1;
        if (found && color.alpha && this._shape && width > 0 && height > 0)
            this._rim(width, height, color, actor.get_paint_opacity()).paint(paintContext);
        super.vfunc_paint(node, paintContext, flags);
    }

    _rim(width, height, {red, green, blue, alpha}, opacity) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [tl, tr, br, bl, ...ends] = this._shape.map((value, i) => i < 4 ? value * scale : value);
        // As in St, corners that don't fit on an edge shrink together.
        const fit = Math.min(1, width / Math.max(1, tl + tr, bl + br), height / Math.max(1, tl + bl, tr + br));
        const uniforms = [['rim_size', [width, height]], ['rim_radii', [tl, tr, br, bl].map(radius => radius * fit)],
            ['rim_ends', ends], ['rim_scale', [scale]],
            ['rim_color', [red / 255, green / 255, blue / 255, alpha / 255 * opacity / 255]]];
        const key = uniforms.flatMap(([, values]) => values);
        if (sameValues(this._key, key))
            return this._node;
        if (!this._template) {
            this._template = Cogl.Pipeline.new(cogl());
            this._template.set_layer_null_texture(0);
            this._template.set_blend('RGBA = ADD(SRC_COLOR, DST_COLOR * (1-SRC_COLOR[A]))');
            this._template.add_snippet(sharedSnippet(SOURCE, () =>
                Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, SOURCE)));
        }
        // A painted pipeline may ignore new uniforms, so each set of values gets its own copy (as in lib/glass.js).
        const pipeline = this._template.copy();
        for (const [name, values] of uniforms)
            pipeline.set_uniform_float(pipeline.get_uniform_location(name), values.length, 1, values);
        this._key = key;
        this._node = Clutter.PipelineNode.new(pipeline);
        this._node.add_texture_rectangle(box(0, 0, width, height), 0, 0, 1, 1);
        return this._node;
    }
});
