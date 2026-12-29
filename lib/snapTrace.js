// Debug timing of a window snap (debug-motion-trace). While it's on, the desk overview sets
// `begin`; tiling calls it with each snap the user starts, then calls what it returned
// with whether the window was tiled.
export const snapTrace = {begin: null};
