import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {BACKDROP_DECLARATIONS, box, cogl, glassStats, sharedSnippet} from './glass.js';
import {iconLensParams, sameValues} from './glassMath.js';
import {generateIconLensMap, LENS_EDGE_RANGE} from './iconShapeGeometry.js';
import {currentPaintView, paintsRedirected} from './softShadow.js';

const MAP_SIZE = 64;
const MAP_MARGIN = 1 / 16;
const maps = new Map();
const effects = new Set();

const DECLARATIONS = `${BACKDROP_DECLARATIONS}
uniform vec4 lens_uv;
uniform vec4 lens_valid;
uniform vec4 lens_size;
uniform vec3 lens_shape;
uniform vec4 lens_tint;
uniform float lens_opacity;
`;
// lens_size: the plate in logical px, device px per logical px, and a logical px in the capture's coordinates.
// lens_shape: how far the rim bends, how deep it is, and the strength of the light.
const SOURCE = `
vec2 place = cogl_tex_coord_in[0].st;
vec4 map = texture2D(cogl_sampler1, (place + ${MAP_MARGIN}) / ${1 + 2 * MAP_MARGIN});
float depth = map.r * 0.5 * lens_size.x;
vec2 normal = map.gb * 2.0 - 1.0;
normal /= max(length(normal), 0.35);
float mask = clamp((map.a - 0.5) * ${2 * LENS_EDGE_RANGE} * lens_size.x * lens_size.y + 0.5, 0.0, 1.0);
float rim = clamp(1.0 - depth / lens_shape.y, 0.0, 1.0);
vec2 bent = -normal * lens_shape.x * (1.0 - sqrt(1.0 - rim * rim * 0.98)) * lens_size.zw;
vec2 origin = lens_uv.xy + place * lens_uv.zw;
vec3 seen = vec3(texture2D(cogl_sampler0, clamp(origin + bent * 1.08, lens_valid.xy, lens_valid.zw)).r,
    texture2D(cogl_sampler0, clamp(origin + bent, lens_valid.xy, lens_valid.zw)).g,
    texture2D(cogl_sampler0, clamp(origin + bent * 0.92, lens_valid.xy, lens_valid.zw)).b);
bool dark = lens_tint.r * 0.2126 + lens_tint.g * 0.7152 + lens_tint.b * 0.0722 < 0.5;
vec3 rgb = mix(glass_backdrop(seen, dark ? 1.0 : 2.0), lens_tint.rgb, lens_tint.a);
// Light from the top left gathers inside that side of the rim, and leaves through the opposite one.
float facing = dot(normal, vec2(-0.6, -0.8));
float enters = max(facing, 0.0);
float leaves = max(-facing, 0.0);
float band = exp(-depth * depth / 10.24) * lens_shape.z;
rgb *= 1.0 - band * pow(1.0 - min(abs(facing), 1.0), 1.5) * (dark ? 0.10 : 0.05);
rgb = mix(rgb, vec3(1.0), band * (pow(enters, 1.5) * 0.17 + pow(leaves, 1.5) * 0.13) * (dark ? 1.0 : 1.25));
float line = clamp(1.0 - abs(depth - 0.5) / 0.6, 0.0, 1.0) * lens_shape.z;
rgb = mix(rgb, vec3(1.0), line * ((dark ? 0.10 : 0.07) + 0.3 * enters * enters + 0.18 * leaves * leaves));
float alpha = mask * lens_opacity;
cogl_color_out = vec4(rgb * alpha, alpha);
`;

function shapeMap(shape) {
    let content = maps.get(shape);
    if (!content) {
        content = St.ImageContent.new_with_preferred_size(MAP_SIZE, MAP_SIZE);
        // Its channels are numbers, not a color with an alpha, so nothing may multiply them.
        content.set_data(cogl(), generateIconLensMap(shape, MAP_SIZE, MAP_MARGIN), Cogl.PixelFormat.RGBA_8888_PRE,
            MAP_SIZE, MAP_SIZE, MAP_SIZE * 4);
        maps.set(shape, content);
    }
    return content.get_texture();
}

function createTemplate(chain, shape) {
    const template = Cogl.Pipeline.new(cogl());
    template.set_layer_texture(0, chain.targets[1].texture);
    template.set_layer_texture(1, shapeMap(shape));
    for (const layer of [0, 1]) {
        template.set_layer_filters(layer, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
        template.set_layer_wrap_mode(layer, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    }
    template.set_blend('RGBA = ADD(SRC_COLOR, DST_COLOR * (1-SRC_COLOR[A]))');
    template.add_snippet(sharedSnippet(SOURCE, () =>
        Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, SOURCE)));
    return template;
}

// Draws an icon's mask as a lens over the glass it sits on, in place of the solid mask. It bends the picture that the
// glass has already blurred, so it adds one draw and no capture or blur. Without a picture the mask stays as it is.
export const IconLensEffect = GObject.registerClass(
class IconLensEffect extends Clutter.Effect {
    // `icon` is an IconPlate, whose mask is the effect's actor or inside it, or a folder's mask with its icons in it.
    // `glass` returns the surface's glass effect or null. On the `wallpaper` a copy of the icon has the same thing behind it.
    constructor(icon, glass, {wallpaper = false} = {}) {
        super();
        const plate = icon._plate ?? icon;
        this._wallpaper = wallpaper;
        this._icon = icon;
        this._plate = plate;
        this._glass = glass;
        this._color = null;
        this._chain = this._shape = this._template = this._key = this._node = null;
        this._failed = false;
        plate.connectObject('style-changed', () => (this._color = null), 'notify::mapped', () => {
            if (!plate.mapped)
                this._release();
        }, this);
    }

    vfunc_set_actor(actor) {
        super.vfunc_set_actor(actor);
        this._release();
        if (actor)
            effects.add(this);
        else
            effects.delete(this);
        if (!effects.size)
            maps.clear();
    }

    // The picture belongs to the glass, so an icon doesn't keep it when the glass is gone or the icon is hidden.
    _release() {
        this._chain = this._template = this._key = this._node = null;
    }

    vfunc_paint(node, paintContext, flags) {
        let lens = null;
        try {
            lens = this._lens(paintContext);
        } catch (error) {
            if (!this._failed)
                console.warn(`andromeda: an icon's lens could not paint: ${error.message}`);
            this._failed = true;
        }
        if (!lens || lens.amount < 1)
            super.vfunc_paint(node, paintContext, flags);
        lens?.node.paint(paintContext);
        // The lens replaces the folder's mask, not the icons on it.
        if (lens && this._icon === this._plate) {
            for (const child of this._plate.get_children())
                child.paint(paintContext);
        }
    }

    _lens(paintContext) {
        const plate = this._plate;
        const actor = this.get_actor();
        const copy = this._wallpaper && actor.is_in_clone_paint();
        if (this._failed || !plate.mapped && !copy) {
            this._release();
            return null;
        }
        const tracked = currentPaintView();
        // A picture of the icon somewhere else, such as while it's dragged, has other things behind it.
        if (!this._wallpaper && (actor.is_in_clone_paint() || paintsRedirected(actor)))
            return null;
        const backdrop = this._glass()?.lensBackdrop(tracked?.framebuffer === paintContext.get_framebuffer() ? tracked.view : null);
        if (!backdrop) {
            this._release();
            return null;
        }
        const {state: {chain, area, layout, scale, extent}, amount, strength} = backdrop;
        const {capture} = chain;
        const {origin, size} = plate.get_transformed_extents();
        const {x1, y1, x2, y2} = actor === plate ? box(0, 0, plate.width, plate.height) : plate.allocation;
        const unit = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const width = size.width * scale, height = size.height * scale;
        if (width < 1 || height < 1)
            return null;
        // The picture reaches a little past the bar. An icon that jumps higher repeats its last row of pixels.
        const left = (origin.x - layout.x) * scale - area.x1, top = (origin.y - layout.y) * scale - area.y1;
        if (left + width <= 0 || top + height <= 0 || left >= area.x2 - area.x1 || top >= area.y2 - area.y1)
            return null;
        if (!this._color) {
            const [found, color] = plate.get_theme_node().lookup_color('-andromeda-plate-color', false);
            if (!found)
                return null;
            this._color = [color.red / 255, color.green / 255, color.blue / 255];
        }
        const diameter = (x2 - x1) / unit;
        const {tint, bend, rim, shine} = iconLensParams(strength, diameter, this._icon.hasGlyph);
        const uv = [left / capture.width, top / capture.height, width / capture.width, height / capture.height];
        const pixel = [1 / capture.width, 1 / capture.height];
        const uniforms = {
            lens_uv: uv,
            // The blurred picture has half the capture's size, so half of its pixel is one of the capture's.
            lens_valid: [pixel[0], pixel[1], extent[0] - pixel[0], extent[1] - pixel[1]],
            lens_size: [diameter, width / diameter, uv[2] / diameter, uv[3] / diameter],
            lens_shape: [bend, rim, shine],
            lens_tint: [...this._color, tint],
            lens_opacity: [plate.get_paint_opacity() / 255 * amount],
        };
        if (this._chain !== chain || this._shape !== plate.shape) {
            this._template = createTemplate(chain, plate.shape);
            this._chain = chain;
            this._shape = plate.shape;
            this._key = null;
        }
        const key = [x1, y1, x2, y2, ...Object.values(uniforms).flat()];
        if (!sameValues(this._key, key)) {
            // Uniforms set on a painted pipeline may never reach the screen (lib/glass.js), so each change gets a copy.
            const pipeline = this._template.copy();
            for (const [name, values] of Object.entries(uniforms))
                pipeline.set_uniform_float(pipeline.get_uniform_location(name), values.length, 1, values);
            this._node = Clutter.PipelineNode.new(pipeline);
            this._node.add_texture_rectangle(box(x1, y1, x2, y2), 0, 0, 1, 1);
            this._key = key;
        }
        glassStats.lenses++;
        return {node: this._node, amount};
    }
});
