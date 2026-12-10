"use strict";

// `onde:loop` re-entrancy and failure-lifecycle tests (ADR-0014 §2.2, §2.6):
//   * nested `register({ wait })` inside `wait` or `drain` throws ERR_LOOP_SOURCE_CONFLICT
//   * nested `unregister()` inside `wait` returns true, clears `refed`, and is idempotent
//   * a throwing `drain` or `wait` is reported once via uncaughtException and auto-unregistered

const assert = require("assert");
const loop = require("onde:loop");

const uncaught = [];
process.on("uncaughtException", (err) => {
    uncaught.push(err.message);
});

// 1. Nested blocking register inside `wait` and `drain` throws ERR_LOOP_SOURCE_CONFLICT,
//    and nested `unregister()` inside `wait` returns true and updates `refed`.
let waitConflictCode = null;
let drainConflictCode = null;
let nestedUnregisterFirst = null;
let nestedUnregisterSecond = null;
let phase = 0;

const source1 = loop.register({
    wait() {
        phase += 1;
        if (phase === 1) {
            try {
                loop.register({
                    wait() {
                        return false;
                    },
                    drain() {},
                });
            } catch (err) {
                waitConflictCode = err.code;
            }
            return true;
        }
        // Phase 2: unregister self from inside `wait`.
        nestedUnregisterFirst = source1.unregister();
        nestedUnregisterSecond = source1.unregister();
        assert.strictEqual(source1.refed, false, "unregister() clears refed");
        return false;
    },
    drain() {
        try {
            loop.register({
                wait() {
                    return false;
                },
                drain() {},
            });
        } catch (err) {
            drainConflictCode = err.code;
        }
    },
});

setTimeout(() => {
    assert.strictEqual(waitConflictCode, "ERR_LOOP_SOURCE_CONFLICT");
    assert.strictEqual(drainConflictCode, "ERR_LOOP_SOURCE_CONFLICT");
    assert.strictEqual(nestedUnregisterFirst, true);
    assert.strictEqual(nestedUnregisterSecond, false);
    assert.strictEqual(source1.refed, false);

    // 2. Throwing `drain` is reported once and auto-unregistered.
    let throwingDrainCalls = 0;
    loop.register({
        wait() {
            return true;
        },
        drain() {
            throwingDrainCalls += 1;
            throw new Error("drain-boom");
        },
    });

    setTimeout(() => {
        assert.strictEqual(throwingDrainCalls, 1, "throwing drain ran only once");
        assert.deepStrictEqual(uncaught, ["drain-boom"]);

        // 3. Throwing `wait` is reported once and auto-unregistered (drain never runs).
        let throwingWaitCalls = 0;
        let deadDrainCalls = 0;
        loop.register({
            wait() {
                throwingWaitCalls += 1;
                throw new Error("wait-boom");
            },
            drain() {
                deadDrainCalls += 1;
            },
        });

        setTimeout(() => {
            assert.strictEqual(throwingWaitCalls, 1, "throwing wait ran only once");
            assert.strictEqual(deadDrainCalls, 0, "drain did not run after wait threw");
            assert.deepStrictEqual(uncaught, ["drain-boom", "wait-boom"]);
            console.log("loop reentrancy: ok");
            process.exit(0);
        }, 30);
    }, 30);
}, 30);
