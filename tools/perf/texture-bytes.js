// gjs -m tools/perf/texture-bytes.js lists the local bindings. Mutter 51's
// Cogl.Context is abstract, so perfRound9 supplies the compositor's context.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const methods = ['set_data', 'set_region', 'new_from_data'];

export function textureBytes(Cogl, context) {
    const format = Cogl.PixelFormat.R_8;
    const pixels = new Uint8Array([17, 69, 139, 235]);
    const [file, stream] = Gio.File.new_tmp('perf9-texture-XXXXXX');
    try {
        // Same nonzero-offset GBytes slice as a FilmReader plane. Only the
        // fixture writer and the positive control use a JS array for input.
        try {
            const output = stream.get_output_stream();
            output.write_all(new Uint8Array(4), null);
            output.write_all(pixels, null);
        } finally {
            stream.close(null);
        }
        const mapping = GLib.MappedFile.new(file.get_path(), false).get_bytes();
        const inputs = {Uint8Array: pixels, bytes: new GLib.Bytes(pixels),
            mappedSlot: GLib.Bytes.new_from_bytes(mapping, 4, 4)};
        const make = data => Cogl.Texture2D.new_from_data(context, 2, 2, format, 2, data);
        const results = {};
        for (const method of methods) {
            const trials = results[method] = {};
            for (const [name, data] of Object.entries(inputs)) {
                try {
                    const texture = make(method === 'new_from_data' ? data : new Uint8Array(4));
                    if (method === 'set_data' && !texture.set_data(format, 2, data, 0) ||
                        method === 'set_region' && !texture.set_region(0, 0, 0, 0, 2, 2, 2, 2, format, 2, data)) {
                        trials[name] = {accepted: false, error: 'returned false'};
                        continue;
                    }
                    trials[name] = {accepted: true};
                    // The typelib marks the readback buffer as input. A build
                    // that copies it can only establish argument acceptance.
                    const readback = new Uint8Array(4);
                    if (texture.is_get_data_supported() && texture.get_data(format, 2, readback) === 4)
                        trials[name].pixelsMatch = pixels.every((value, i) => readback[i] === value);
                } catch (error) {
                    if (trials[name])
                        trials[name].readError = error.message;
                    else
                        trials[name] = {accepted: false, error: error.message};
                }
            }
        }
        return results;
    } finally {
        file.delete(null);
    }
}

if (System.programInvocationName?.endsWith('texture-bytes.js')) {
    try {
        const {default: GIRepository} = await import('gi://GIRepository?version=3.0');
        const repository = GIRepository.Repository.dup_default();
        for (const dir of ['/usr/lib64/mutter-51', '/usr/lib/mutter-51', '/usr/lib/x86_64-linux-gnu/mutter-51']) {
            if (GLib.file_test(`${dir}/Cogl-51.typelib`, GLib.FileTest.EXISTS)) {
                repository.prepend_search_path(dir);
                repository.prepend_library_path(dir);
                break;
            }
        }
        const {default: Cogl} = await import('gi://Cogl?version=51');
        for (const name of methods) {
            const target = name === 'new_from_data' ? Cogl.Texture2D : Cogl.Texture2D.prototype;
            print(`Cogl.Texture2D.${name}: ${typeof target[name]}`);
        }
    } catch (error) {
        print(`Cogl binding lookup failed: ${error.message}`);
    }
    print('Upload skipped. Cogl 51 needs a compositor context. Run PROBE_STEPS=perfRound9 tools/probe/runprobe.sh <outdir> for textureBytes.');
}
