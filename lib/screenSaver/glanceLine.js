export function glanceLine({lockLine, lockBelow}) {
    const line = lockLine.text ? lockLine : lockBelow;
    if (!line.text)
        return null;
    const {title, place, status, icon} = line;
    return {title: title && place ? `${title} · ${place}` : title, status, icon};
}
