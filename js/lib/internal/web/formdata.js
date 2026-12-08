"use strict";

// WHATWG `FormData` plus multipart/form-data and application/x-www-form-urlencoded codecs (M11 WP3).

const { Blob, File, getBlobBytes, createBlobFromBytes } = require("internal/web/blob");
const { encodeUTF8, decodeUTF8 } = require("internal/textcodec");
const { coded: codedError } = require("internal/errors");

const DEFAULT_MAX_FORMDATA_BYTES = 16 * 1024 * 1024;
const kEntries = Symbol("onde.formdata.entries");

function normalizeEntry(method, name, value, hasFilename, filename) {
    const key = `${name}`;
    if (value instanceof Blob) {
        if (hasFilename && filename !== undefined) {
            const fname = `${filename}`;
            const lastModified = value instanceof File ? value.lastModified : Date.now();
            return [key, new File([value], fname, { type: value.type, lastModified })];
        }
        if (value instanceof File) {
            return [key, value];
        }
        return [key, new File([value], "blob", { type: value.type })];
    }
    if (hasFilename && filename !== undefined) {
        throw new TypeError(`FormData.${method}: Expected value to be an instance of Blob.`);
    }
    return [key, `${value}`];
}

class FormData {
    constructor() {
        this[kEntries] = [];
    }

    append(name, value, filename) {
        if (arguments.length < 2) {
            throw new TypeError(
                `FormData.append: 2 arguments required, but only ${arguments.length} present.`,
            );
        }
        this[kEntries].push(normalizeEntry("append", name, value, arguments.length >= 3, filename));
    }

    set(name, value, filename) {
        if (arguments.length < 2) {
            throw new TypeError(
                `FormData.set: 2 arguments required, but only ${arguments.length} present.`,
            );
        }
        const entry = normalizeEntry("set", name, value, arguments.length >= 3, filename);
        const list = this[kEntries];
        let replaced = false;
        const next = [];
        for (let i = 0; i < list.length; i += 1) {
            if (list[i][0] === entry[0]) {
                if (!replaced) {
                    next.push(entry);
                    replaced = true;
                }
            } else {
                next.push(list[i]);
            }
        }
        if (!replaced) next.push(entry);
        this[kEntries] = next;
    }

    delete(name) {
        if (arguments.length < 1) {
            throw new TypeError("FormData.delete: 1 argument required, but only 0 present.");
        }
        const key = `${name}`;
        this[kEntries] = this[kEntries].filter((entry) => entry[0] !== key);
    }

    get(name) {
        if (arguments.length < 1) {
            throw new TypeError("FormData.get: 1 argument required, but only 0 present.");
        }
        const key = `${name}`;
        const list = this[kEntries];
        for (let i = 0; i < list.length; i += 1) {
            if (list[i][0] === key) return list[i][1];
        }
        return null;
    }

    getAll(name) {
        if (arguments.length < 1) {
            throw new TypeError("FormData.getAll: 1 argument required, but only 0 present.");
        }
        const key = `${name}`;
        const result = [];
        const list = this[kEntries];
        for (let i = 0; i < list.length; i += 1) {
            if (list[i][0] === key) result.push(list[i][1]);
        }
        return result;
    }

    has(name) {
        if (arguments.length < 1) {
            throw new TypeError("FormData.has: 1 argument required, but only 0 present.");
        }
        const key = `${name}`;
        const list = this[kEntries];
        for (let i = 0; i < list.length; i += 1) {
            if (list[i][0] === key) return true;
        }
        return false;
    }

    *entries() {
        const list = this[kEntries];
        for (let i = 0; i < list.length; i += 1) {
            yield [list[i][0], list[i][1]];
        }
    }

    *keys() {
        const list = this[kEntries];
        for (let i = 0; i < list.length; i += 1) {
            yield list[i][0];
        }
    }

    *values() {
        const list = this[kEntries];
        for (let i = 0; i < list.length; i += 1) {
            yield list[i][1];
        }
    }

    forEach(callback, thisArg) {
        if (typeof callback !== "function") {
            throw new TypeError("FormData.forEach: callback must be a function.");
        }
        const list = this[kEntries];
        for (let i = 0; i < list.length; i += 1) {
            callback.call(thisArg, list[i][1], list[i][0], this);
        }
    }

    [Symbol.iterator]() {
        return this.entries();
    }

    get [Symbol.toStringTag]() {
        return "FormData";
    }
}

// --- Multipart & URL-encoded serialization / parsing -----------------------------------------

function randomBoundaryHex() {
    let out = "";
    for (let i = 0; i < 16; i += 1) {
        out += Math.floor(Math.random() * 16).toString(16);
    }
    return out;
}

function escapeMultipartParam(value) {
    return value.replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/"/g, "%22");
}

function unescapeMultipartParam(value) {
    return value.replace(/%0D/gi, "\r").replace(/%0A/gi, "\n").replace(/%22/gi, '"');
}

function normalizeCRLF(value) {
    return value.replace(/\r(?!\n)|(?<!\r)\n/g, "\r\n");
}

function serializeFormData(formData) {
    const boundary = `----onde-formdata-${randomBoundaryHex()}`;
    const parts = [];
    const list = formData[kEntries];

    for (let i = 0; i < list.length; i += 1) {
        const [rawName, val] = list[i];
        const name = escapeMultipartParam(normalizeCRLF(rawName));
        if (val instanceof File) {
            const filename = escapeMultipartParam(val.name);
            const contentType = val.type || "application/octet-stream";
            parts.push(
                encodeUTF8(
                    `--${boundary}\r\n` +
                        `Content-Disposition: form-data; name="${name}"; filename="${filename}"\r\n` +
                        `Content-Type: ${contentType}\r\n\r\n`,
                ),
            );
            parts.push(getBlobBytes(val));
            parts.push(encodeUTF8("\r\n"));
        } else {
            const fieldValue = normalizeCRLF(val);
            parts.push(
                encodeUTF8(
                    `--${boundary}\r\n` +
                        `Content-Disposition: form-data; name="${name}"\r\n\r\n` +
                        `${fieldValue}\r\n`,
                ),
            );
        }
    }
    parts.push(encodeUTF8(`--${boundary}--\r\n`));

    let total = 0;
    for (let i = 0; i < parts.length; i += 1) total += parts[i].byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < parts.length; i += 1) {
        out.set(parts[i], offset);
        offset += parts[i].byteLength;
    }

    const contentType = `multipart/form-data; boundary=${boundary}`;
    return {
        boundary,
        contentType,
        bytes: out,
        body: createBlobFromBytes(out, contentType),
    };
}

function indexOfBytes(haystack, needle, fromIndex) {
    const hLen = haystack.length;
    const nLen = needle.length;
    if (nLen === 0) return fromIndex;
    outer: for (let i = fromIndex; i <= hLen - nLen; i += 1) {
        for (let j = 0; j < nLen; j += 1) {
            if (haystack[i + j] !== needle[j]) continue outer;
        }
        return i;
    }
    return -1;
}

function extractBoundary(contentType) {
    const parts = contentType.split(";");
    for (let i = 1; i < parts.length; i += 1) {
        const param = parts[i].trim();
        const eq = param.indexOf("=");
        if (eq === -1) continue;
        const key = param.slice(0, eq).trim().toLowerCase();
        if (key !== "boundary") continue;
        let val = param.slice(eq + 1).trim();
        if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
            val = val.slice(1, -1).replace(/\\(.)/g, "$1");
        }
        if (val.length > 0) return val;
    }
    return null;
}

function parseDispositionParams(headerValue) {
    const params = Object.create(null);
    const parts = headerValue.split(";");
    for (let i = 1; i < parts.length; i += 1) {
        const segment = parts[i].trim();
        const eq = segment.indexOf("=");
        if (eq === -1) continue;
        const key = segment.slice(0, eq).trim().toLowerCase();
        let val = segment.slice(eq + 1).trim();
        if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
            val = val.slice(1, -1);
        }
        params[key] = unescapeMultipartParam(val);
    }
    return params;
}

function parseMultipartFormData(bytes, contentType, maxBytes = DEFAULT_MAX_FORMDATA_BYTES) {
    if (bytes.byteLength > maxBytes) {
        throw codedError(
            TypeError,
            "ERR_BUFFER_TOO_LARGE",
            `FormData body exceeds maximum size (${maxBytes})`,
        );
    }
    const boundary = extractBoundary(contentType);
    if (boundary === null) {
        throw new TypeError("Failed to parse multipart/form-data: missing boundary");
    }

    const dashBoundary = encodeUTF8(`--${boundary}`);
    const crlfDashBoundary = encodeUTF8(`\r\n--${boundary}`);
    const headerSep = new Uint8Array([13, 10, 13, 10]); // \r\n\r\n
    const formData = new FormData();

    let pos = indexOfBytes(bytes, dashBoundary, 0);
    if (pos === -1) {
        throw new TypeError("Failed to parse multipart/form-data: boundary not found");
    }
    pos += dashBoundary.length;

    while (pos < bytes.length) {
        // Closing delimiter `--`
        if (bytes[pos] === 45 && bytes[pos + 1] === 45) {
            return formData;
        }
        // Skip optional linear whitespace before CRLF
        while (pos < bytes.length && (bytes[pos] === 32 || bytes[pos] === 9)) pos += 1;
        if (bytes[pos] === 13 && bytes[pos + 1] === 10) {
            pos += 2;
        } else {
            throw new TypeError("Failed to parse multipart/form-data: malformed boundary");
        }

        const headerEnd = indexOfBytes(bytes, headerSep, pos);
        if (headerEnd === -1) {
            throw new TypeError("Failed to parse multipart/form-data: unterminated headers");
        }

        const headerText = decodeUTF8(bytes.subarray(pos, headerEnd));
        const bodyStart = headerEnd + 4;
        const nextBoundary = indexOfBytes(bytes, crlfDashBoundary, bodyStart);
        if (nextBoundary === -1) {
            throw new TypeError("Failed to parse multipart/form-data: missing closing boundary");
        }

        const bodySlice = bytes.subarray(bodyStart, nextBoundary);
        let disposition = null;
        let partContentType = "";
        const headerLines = headerText.split("\r\n");
        for (let i = 0; i < headerLines.length; i += 1) {
            const line = headerLines[i];
            const colon = line.indexOf(":");
            if (colon === -1) continue;
            const hName = line.slice(0, colon).trim().toLowerCase();
            const hValue = line.slice(colon + 1).trim();
            if (hName === "content-disposition") disposition = hValue;
            else if (hName === "content-type") partContentType = hValue;
        }

        if (disposition !== null) {
            const params = parseDispositionParams(disposition);
            if (params.name !== undefined) {
                if (params.filename !== undefined) {
                    const copy = new Uint8Array(bodySlice.byteLength);
                    copy.set(bodySlice);
                    formData.append(
                        params.name,
                        new File([copy], params.filename, {
                            type: partContentType || "text/plain",
                        }),
                    );
                } else {
                    formData.append(params.name, decodeUTF8(bodySlice));
                }
            }
        }

        pos = nextBoundary + 2 + dashBoundary.length;
    }

    throw new TypeError("Failed to parse multipart/form-data: missing closing boundary");
}

function parseFormData(bytes, contentType, maxBytes = DEFAULT_MAX_FORMDATA_BYTES) {
    if (bytes.byteLength > maxBytes) {
        throw codedError(
            TypeError,
            "ERR_BUFFER_TOO_LARGE",
            `FormData body exceeds maximum size (${maxBytes})`,
        );
    }
    const mime =
        typeof contentType === "string" ? contentType.split(";")[0].trim().toLowerCase() : "";
    if (mime === "multipart/form-data") {
        return parseMultipartFormData(bytes, contentType, maxBytes);
    }
    if (mime === "application/x-www-form-urlencoded") {
        const formData = new FormData();
        const params = new URLSearchParams(decodeUTF8(bytes));
        for (const [k, v] of params) {
            formData.append(k, v);
        }
        return formData;
    }
    throw new TypeError("Could not parse content as FormData.");
}

module.exports = {
    FormData,
    serializeFormData,
    parseMultipartFormData,
    parseFormData,
    DEFAULT_MAX_FORMDATA_BYTES,
};
