"use strict";

// Node's test/common/assertSnapshot.js imports internal/tty. onde has no
// internal modules, so this shim reports the least capable terminal: no
// colour, matching a redirected child process.

function getColorDepth() {
    return 1;
}

function hasColors() {
    return false;
}

module.exports = { getColorDepth, hasColors };
