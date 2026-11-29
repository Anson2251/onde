"use strict";
const { Buffer } = require("buffer");
console.log(Buffer("hello").toString());
console.log(
    Buffer(3).length,
    Buffer(3).every((byte) => byte === 0),
);
console.log(new Buffer(3).length);
console.log(Buffer.from("hi") instanceof Buffer, Buffer.from("hi").constructor === Buffer);
const ab = new ArrayBuffer(4);
const view = Buffer(ab, 1, 2);
console.log(view.length, view.buffer === ab, view.byteOffset);
const src = Buffer.from([1, 2, 3]);
const copy = Buffer(src);
console.log(copy.toString("hex"), copy !== src);
try {
    new Buffer(42, "utf8");
} catch (e) {
    console.log(e.code, e.message);
}
try {
    Buffer(42, "utf8");
} catch (e) {
    console.log(e.code);
}
console.log(Object.getOwnPropertyNames(Buffer.prototype).includes("_needle"));
