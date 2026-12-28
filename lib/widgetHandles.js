export function nearestHandle(centers, x, y, reach) {
    let nearest = -1;
    let distance = reach;
    for (const [index, [cx, cy]] of centers.entries()) {
        const d = Math.hypot(cx - x, cy - y);
        if (d <= reach && (nearest === -1 || d < distance)) {
            nearest = index;
            distance = d;
        }
    }
    return nearest;
}
