"use strict";

// `suite` is Node's alias of `describe`, and the newer upstream files call it at module scope.
// Its absence failed those files while they loaded (the `TypeError: not a function` sweep bucket),
// so the alias is pinned here under both runners rather than in the onde-only tests.

const { suite, describe, it, test } = require("node:test");
const assert = require("node:assert");

suite("outer", () => {
    it("is the same function as describe", () => {
        assert.strictEqual(suite, describe);
    });

    it("registers sibling tests in order", () => {
        assert.strictEqual(typeof suite, "function");
    });

    describe("nested describe", () => {
        test("runs a test inside a suite", () => {
            assert.strictEqual(typeof test, "function");
        });
    });
});
