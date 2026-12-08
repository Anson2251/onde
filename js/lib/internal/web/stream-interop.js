"use strict";

// Interop between Node streams (`Readable`, `Writable`, `Duplex`) and WHATWG streams
// (`ReadableStream`, `WritableStream`) — M11 WP2.
//
// Loaded lazily from `js/lib/stream.js` on the first `toWeb`/`fromWeb` call so programs that only
// use Node streams never pay for the web-streams bundle at load time.

const { ReadableStream, WritableStream } = require("internal/web/streams");
const { invalidArgType } = require("internal/errors");

function validateObject(value, name) {
    if (value !== undefined && (value === null || typeof value !== "object")) {
        throw invalidArgType(name, "Object", value);
    }
}

function readableToWeb(nodeReadable, options) {
    if (nodeReadable === null || nodeReadable === undefined || typeof nodeReadable !== "object") {
        throw invalidArgType("streamReadable", "Readable", nodeReadable);
    }
    validateObject(options, "options");

    const strategy = options && options.strategy !== undefined ? options.strategy : undefined;
    let settled = false;
    let ctrl = null;

    const cleanup = () => {
        nodeReadable.removeListener("data", onData);
        nodeReadable.removeListener("end", onEnd);
        nodeReadable.removeListener("error", onError);
        nodeReadable.removeListener("close", onClose);
    };

    const onData = (chunk) => {
        if (settled || ctrl === null) return;
        ctrl.enqueue(chunk);
        if (ctrl.desiredSize !== null && ctrl.desiredSize <= 0) {
            nodeReadable.pause();
        }
    };

    const onEnd = () => {
        if (settled) return;
        settled = true;
        cleanup();
        if (ctrl !== null) ctrl.close();
    };

    const onError = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (ctrl !== null) ctrl.error(error);
    };

    const onClose = () => {
        if (settled) return;
        settled = true;
        cleanup();
        if (ctrl !== null) ctrl.close();
    };

    return new ReadableStream(
        {
            start(controller) {
                ctrl = controller;
                nodeReadable.pause();
                nodeReadable.on("data", onData);
                nodeReadable.once("end", onEnd);
                nodeReadable.once("error", onError);
                nodeReadable.once("close", onClose);
            },
            pull() {
                if (!settled) nodeReadable.resume();
            },
            cancel(reason) {
                settled = true;
                cleanup();
                if (typeof nodeReadable.destroy === "function") {
                    nodeReadable.destroy(reason instanceof Error ? reason : undefined);
                }
            },
        },
        strategy,
    );
}

function readableFromWeb(ReadableCtor, readableStream, options) {
    if (
        readableStream === null ||
        readableStream === undefined ||
        typeof readableStream.getReader !== "function"
    ) {
        throw invalidArgType("readableStream", "ReadableStream", readableStream);
    }
    validateObject(options, "options");

    const opts = options || {};
    const reader = readableStream.getReader();
    let reading = false;
    let done = false;

    const nodeReadable = new ReadableCtor({
        highWaterMark: opts.highWaterMark,
        encoding: opts.encoding,
        objectMode: Boolean(opts.objectMode),
        read() {
            if (reading || done) return;
            reading = true;
            const pump = () => {
                reader.read().then(
                    (result) => {
                        if (result.done) {
                            done = true;
                            reading = false;
                            nodeReadable.push(null);
                            return;
                        }
                        if (nodeReadable.push(result.value)) {
                            pump();
                        } else {
                            reading = false;
                        }
                    },
                    (error) => {
                        done = true;
                        reading = false;
                        nodeReadable.destroy(error);
                    },
                );
            };
            pump();
        },
        destroy(error, callback) {
            if (!done) {
                done = true;
                reader.cancel(error).then(
                    () => callback(error),
                    () => callback(error),
                );
            } else {
                callback(error);
            }
        },
    });

    if (opts.signal !== undefined && opts.signal !== null) {
        const signal = opts.signal;
        if (signal.aborted) {
            nodeReadable.destroy(signal.reason);
        } else if (typeof signal.addEventListener === "function") {
            const onAbort = () => nodeReadable.destroy(signal.reason);
            signal.addEventListener("abort", onAbort, { once: true });
            nodeReadable.once("close", () => signal.removeEventListener("abort", onAbort));
        }
    }

    return nodeReadable;
}

function writableToWeb(nodeWritable) {
    if (nodeWritable === null || nodeWritable === undefined || typeof nodeWritable !== "object") {
        throw invalidArgType("streamWritable", "Writable", nodeWritable);
    }

    let errored = null;
    const onError = (error) => {
        errored = error;
    };
    nodeWritable.on("error", onError);

    return new WritableStream({
        write(chunk) {
            if (errored !== null) return Promise.reject(errored);
            return new Promise((resolve, reject) => {
                let settled = false;
                const done = (error) => {
                    if (settled) return;
                    settled = true;
                    nodeWritable.removeListener("error", onWriteError);
                    if (error) reject(error);
                    else resolve();
                };
                const onWriteError = (error) => done(error);
                nodeWritable.once("error", onWriteError);
                const ok = nodeWritable.write(chunk, (error) => {
                    if (error) {
                        done(error);
                        return;
                    }
                    if (ok) done(null);
                });
                if (!ok) {
                    nodeWritable.once("drain", () => done(null));
                }
            });
        },
        close() {
            if (errored !== null) return Promise.reject(errored);
            return new Promise((resolve, reject) => {
                const onCloseError = (error) => {
                    nodeWritable.removeListener("finish", onFinish);
                    reject(error);
                };
                const onFinish = () => {
                    nodeWritable.removeListener("error", onCloseError);
                    nodeWritable.removeListener("error", onError);
                    resolve();
                };
                nodeWritable.once("error", onCloseError);
                nodeWritable.once("finish", onFinish);
                nodeWritable.end();
            });
        },
        abort(reason) {
            nodeWritable.removeListener("error", onError);
            if (typeof nodeWritable.destroy === "function") {
                nodeWritable.destroy(reason instanceof Error ? reason : undefined);
            }
        },
    });
}

function writableFromWeb(WritableCtor, writableStream, options) {
    if (
        writableStream === null ||
        writableStream === undefined ||
        typeof writableStream.getWriter !== "function"
    ) {
        throw invalidArgType("writableStream", "WritableStream", writableStream);
    }
    validateObject(options, "options");

    const opts = options || {};
    const writer = writableStream.getWriter();

    const nodeWritable = new WritableCtor({
        highWaterMark: opts.highWaterMark,
        decodeStrings: opts.decodeStrings,
        objectMode: Boolean(opts.objectMode),
        write(chunk, _encoding, callback) {
            writer.ready.then(
                () =>
                    writer.write(chunk).then(
                        () => callback(null),
                        (error) => callback(error),
                    ),
                (error) => callback(error),
            );
        },
        final(callback) {
            writer.close().then(
                () => callback(null),
                (error) => callback(error),
            );
        },
        destroy(error, callback) {
            if (error) {
                writer.abort(error).then(
                    () => callback(error),
                    () => callback(error),
                );
            } else {
                writer.releaseLock();
                callback(null);
            }
        },
    });

    if (opts.signal !== undefined && opts.signal !== null) {
        const signal = opts.signal;
        if (signal.aborted) {
            nodeWritable.destroy(signal.reason);
        } else if (typeof signal.addEventListener === "function") {
            const onAbort = () => nodeWritable.destroy(signal.reason);
            signal.addEventListener("abort", onAbort, { once: true });
            nodeWritable.once("close", () => signal.removeEventListener("abort", onAbort));
        }
    }

    return nodeWritable;
}

function duplexToWeb(nodeDuplex, options) {
    if (nodeDuplex === null || nodeDuplex === undefined || typeof nodeDuplex !== "object") {
        throw invalidArgType("streamDuplex", "Duplex", nodeDuplex);
    }
    validateObject(options, "options");
    return {
        readable: readableToWeb(nodeDuplex, options),
        writable: writableToWeb(nodeDuplex),
    };
}

function duplexFromWeb(DuplexCtor, pair, options) {
    if (pair === null || pair === undefined || typeof pair !== "object") {
        throw invalidArgType("pairStream", "Object", pair);
    }
    if (
        pair.readable === null ||
        pair.readable === undefined ||
        typeof pair.readable.getReader !== "function"
    ) {
        throw invalidArgType("pairStream.readable", "ReadableStream", pair.readable);
    }
    if (
        pair.writable === null ||
        pair.writable === undefined ||
        typeof pair.writable.getWriter !== "function"
    ) {
        throw invalidArgType("pairStream.writable", "WritableStream", pair.writable);
    }
    validateObject(options, "options");

    const opts = options || {};
    const reader = pair.readable.getReader();
    const writer = pair.writable.getWriter();
    let reading = false;
    let readDone = false;

    const nodeDuplex = new DuplexCtor({
        highWaterMark: opts.highWaterMark,
        readableHighWaterMark: opts.readableHighWaterMark,
        writableHighWaterMark: opts.writableHighWaterMark,
        encoding: opts.encoding,
        decodeStrings: opts.decodeStrings,
        allowHalfOpen: opts.allowHalfOpen !== false,
        objectMode: Boolean(opts.objectMode),
        readableObjectMode: opts.readableObjectMode,
        writableObjectMode: opts.writableObjectMode,
        read() {
            if (reading || readDone) return;
            reading = true;
            const pump = () => {
                reader.read().then(
                    (result) => {
                        if (result.done) {
                            readDone = true;
                            reading = false;
                            nodeDuplex.push(null);
                            return;
                        }
                        if (nodeDuplex.push(result.value)) {
                            pump();
                        } else {
                            reading = false;
                        }
                    },
                    (error) => {
                        readDone = true;
                        reading = false;
                        nodeDuplex.destroy(error);
                    },
                );
            };
            pump();
        },
        write(chunk, _encoding, callback) {
            writer.ready.then(
                () =>
                    writer.write(chunk).then(
                        () => callback(null),
                        (error) => callback(error),
                    ),
                (error) => callback(error),
            );
        },
        final(callback) {
            writer.close().then(
                () => callback(null),
                (error) => callback(error),
            );
        },
        destroy(error, callback) {
            const tasks = [];
            if (!readDone) {
                readDone = true;
                tasks.push(reader.cancel(error).catch(() => {}));
            }
            if (error) {
                tasks.push(writer.abort(error).catch(() => {}));
            } else {
                try {
                    writer.releaseLock();
                } catch {
                    // Already released or closed.
                }
            }
            Promise.all(tasks).then(() => callback(error));
        },
    });

    if (opts.signal !== undefined && opts.signal !== null) {
        const signal = opts.signal;
        if (signal.aborted) {
            nodeDuplex.destroy(signal.reason);
        } else if (typeof signal.addEventListener === "function") {
            const onAbort = () => nodeDuplex.destroy(signal.reason);
            signal.addEventListener("abort", onAbort, { once: true });
            nodeDuplex.once("close", () => signal.removeEventListener("abort", onAbort));
        }
    }

    return nodeDuplex;
}

module.exports = {
    readableToWeb,
    readableFromWeb,
    writableToWeb,
    writableFromWeb,
    duplexToWeb,
    duplexFromWeb,
};
