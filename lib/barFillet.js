import Cairo from 'cairo';

// The corner piece between a bar and a rounded window: the bar's color, and its rim round the curve (spec 136 Rev 33).
export function filletStyle(node, side) {
    const color = node.get_background_color();
    const width = color.alpha ? node.get_border_width(side) : 0;
    return {color, width, rim: width ? node.get_border_color(side) : null};
}

export function paintFillet(cr, {color, width, rim}, x, y, radius) {
    const source = ({red, green, blue, alpha}) =>
        cr.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255);
    source(color);
    cr.paint();
    cr.setOperator(Cairo.Operator.CLEAR);
    // Keep the fill under the rim so the straight line can't show through at the base.
    cr.arc(x, y, width ? radius - 1 : radius, 0, 2 * Math.PI);
    cr.fill();
    if (width) {
        // The surface starts one pixel outside the bar, even at scale 2.
        cr.setOperator(Cairo.Operator.OVER);
        source(rim);
        cr.setLineWidth(width);
        cr.arc(x, y, radius - 1 + width / 2, 0, 2 * Math.PI);
        cr.stroke();
    }
}
