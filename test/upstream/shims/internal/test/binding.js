"use strict";

// onde does not expose V8/Node internals. This shim is installed beside the
// pinned upstream suite so a case that reaches for `internal/test/binding`
// fails with a signature the sweep classifies as `skip-internals`, instead of
// a module-resolution error that looks like a harness bug.

function internalBinding(name) {
    const error = new Error(
        `No internal binding "${name}" is available in onde (ERR_ONDE_NO_INTERNALS)`,
    );
    error.code = "ERR_ONDE_NO_INTERNALS";
    throw error;
}

module.exports = { internalBinding };
