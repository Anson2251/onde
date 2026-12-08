"use strict";

// WHATWG `TextEncoderStream` and `TextDecoderStream` over `TransformStream` and `textcodec` (M11 WP2).
//
// Neither class subclasses `TransformStream` (matching WHATWG and Node): each owns an internal
// `TransformStream` and exposes `.readable` and `.writable` getters.

const { TransformStream } = require("internal/web/streams");
const { TextEncoder, TextDecoder } = require("internal/textcodec");
const { invalidArgType } = require("internal/errors");

const UTF8_REPLACEMENT = new Uint8Array([0xef, 0xbf, 0xbd]);

class TextEncoderStream {
    constructor() {
        const encoder = new TextEncoder();
        let pendingHigh = null;

        this._transform = new TransformStream({
            transform(chunk, controller) {
                let text = `${chunk}`;
                if (text.length === 0) return;

                if (pendingHigh !== null) {
                    const first = text.charCodeAt(0);
                    if (first >= 0xdc00 && first <= 0xdfff) {
                        text = String.fromCharCode(pendingHigh) + text;
                    } else {
                        text = `\ufffd${text}`;
                    }
                    pendingHigh = null;
                }

                const last = text.charCodeAt(text.length - 1);
                if (last >= 0xd800 && last <= 0xdbff) {
                    pendingHigh = last;
                    text = text.slice(0, -1);
                }

                if (text.length > 0) {
                    const encoded = encoder.encode(text);
                    if (encoded.byteLength > 0) controller.enqueue(encoded);
                }
            },
            flush(controller) {
                if (pendingHigh !== null) {
                    pendingHigh = null;
                    controller.enqueue(UTF8_REPLACEMENT.slice());
                }
            },
        });
    }

    get encoding() {
        return "utf-8";
    }

    get readable() {
        return this._transform.readable;
    }

    get writable() {
        return this._transform.writable;
    }
}

class TextDecoderStream {
    constructor(label = "utf-8", options = {}) {
        const decoder = new TextDecoder(label, options);
        this._decoder = decoder;

        this._transform = new TransformStream({
            transform(chunk, controller) {
                if (!(chunk instanceof ArrayBuffer) && !ArrayBuffer.isView(chunk)) {
                    throw invalidArgType(
                        "chunk",
                        "an instance of ArrayBuffer or ArrayBufferView",
                        chunk,
                    );
                }
                const text = decoder.decode(chunk, { stream: true });
                if (text.length > 0) controller.enqueue(text);
            },
            flush(controller) {
                const text = decoder.decode();
                if (text.length > 0) controller.enqueue(text);
            },
        });
    }

    get encoding() {
        return this._decoder.encoding;
    }

    get fatal() {
        return this._decoder.fatal;
    }

    get ignoreBOM() {
        return this._decoder.ignoreBOM;
    }

    get readable() {
        return this._transform.readable;
    }

    get writable() {
        return this._transform.writable;
    }
}

module.exports = {
    TextEncoderStream,
    TextDecoderStream,
};
