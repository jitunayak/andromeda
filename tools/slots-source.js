// addonSlot for the tests that run under Node, which can't load GJS modules.
/* global require, __dirname, module */
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../lib/slots.js'), 'utf8');
const table = source.slice(source.indexOf('const FEATURE_SLOTS'), source.indexOf('// Waits for an addon'));
module.exports = {addonSlot: new Function(`${table.replace(/^export /gm, '')}\nreturn addonSlot;`)()};
