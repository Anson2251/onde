"use strict";

// `timers` — the core timer surface. The functions themselves are the globals bootstrap installs,
// so there is exactly one implementation and `require("timers").setTimeout === setTimeout`.
//
// `promises` is the same module object as `require("timers/promises")`: Node's identity, and the
// reason `timer.promises.setTimeout` and `require("timers/promises").setTimeout` are the same
// function. The deprecated `enroll`/`unenroll`/`active` trio from pre-Node-10 is not here.

const promises = require("./timers-promises.js");

module.exports = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setImmediate: globalThis.setImmediate,
    clearImmediate: globalThis.clearImmediate,
    promises,
};
