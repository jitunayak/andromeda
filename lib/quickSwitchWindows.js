export function quickSwitchWindows(mru, focused, workspace, currentOnly) {
    const windows = mru.filter(window => !window.is_skip_taskbar() &&
        (!currentOnly || window.located_on_workspace(workspace)));
    const index = windows.indexOf(focused);
    if (index > 0)
        windows.unshift(...windows.splice(index, 1));
    return windows;
}

export function sameAppWindows(windows, focused, appOf) {
    if (!windows.length)
        return windows;
    const app = appOf(focused ?? windows[0]);
    return windows.filter(window => appOf(window) === app);
}

export function firstSelection(windows, focused, backward) {
    if (backward || !windows.length)
        return windows.length - 1;
    return windows.length > 1 && windows[0] === focused ? 1 : 0;
}
