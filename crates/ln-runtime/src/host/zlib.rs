//! The CPU-only compression primitives behind `node:zlib` and the web compression streams.
//!
//! `ln_zlib` is engine-free and synchronous: `run`/`crc32` serve one-shot calls from `js/lib/zlib.js`,
//! and `init`/`push`/`finish`/`close` serve incremental `Inflater`/`Deflater` handles behind
//! `js/lib/internal/zlib-stream.js` (M11 WP6).

use std::cell::{Cell, RefCell};
use std::collections::HashMap;

use ln_engine::js;
use ln_error::NodeError;

use crate::args;
use crate::host_error::throw_node_error_value;

use super::HostState;

/// One live incremental compression/decompression handle owned by an isolate.
enum ZlibStream {
    Inflate(ln_zlib::Inflater),
    Deflate(ln_zlib::Deflater),
}

/// Per-isolate table of open streaming zlib handles, keyed by a dedicated monotonic counter.
pub(crate) struct ZlibState {
    next_id: Cell<u64>,
    streams: RefCell<HashMap<u64, ZlibStream>>,
}

impl ZlibState {
    pub(crate) fn new() -> Self {
        Self {
            next_id: Cell::new(1),
            streams: RefCell::new(HashMap::new()),
        }
    }

    fn insert(&self, stream: ZlibStream) -> u64 {
        let id = self.next_id.get();
        self.next_id.set(id.wrapping_add(1).max(1));
        self.streams.borrow_mut().insert(id, stream);
        id
    }

    /// Release every open stream on isolate teardown.
    pub(crate) fn shutdown(&self) {
        self.streams.borrow_mut().clear();
    }
}

/// `mode` -> (format, decompress?) for the one-shot `run` entry point.
fn operation(mode: &str) -> Option<(ln_zlib::Format, bool)> {
    Some(match mode {
        "gunzip" => (ln_zlib::Format::Gzip, true),
        "inflate" => (ln_zlib::Format::Zlib, true),
        "inflateRaw" => (ln_zlib::Format::Raw, true),
        "gzip" => (ln_zlib::Format::Gzip, false),
        "deflate" => (ln_zlib::Format::Zlib, false),
        "deflateRaw" => (ln_zlib::Format::Raw, false),
        _ => return None,
    })
}

fn parse_stream_id<'js>(ctx: &js::Ctx<'js>, value: &js::Value<'js>) -> js::Result<u64> {
    let raw =
        args::number(Some(value), "id").map_err(|error| throw_node_error_value(ctx, &error))?;
    if !raw.is_finite() || raw < 1.0 || raw.fract() != 0.0 {
        let error =
            NodeError::invalid_arg_value("id", &raw.to_string(), "is not a valid stream id");
        return Err(throw_node_error_value(ctx, &error));
    }
    Ok(raw as u64)
}

fn unknown_stream_error(id: u64) -> NodeError {
    NodeError::invalid_arg_value("id", &id.to_string(), "is not an open zlib stream id")
}

pub(super) fn install<'js>(
    ctx: &js::Ctx<'js>,
    host: &js::Object<'js>,
    state: &HostState,
) -> js::Result<()> {
    let zlib = js::Object::new(ctx.clone())?;

    zlib.set(
        "run",
        js::Function::new(
            ctx.clone(),
            |ctx: js::Ctx<'js>,
             mode: js::Value<'js>,
             data: js::Value<'js>,
             level: js::Value<'js>,
             max_output: js::Value<'js>|
             -> js::Result<js::Value<'js>> {
                let mode = args::string(Some(&mode), "mode")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;
                let data = args::bytes(Some(&data), "data")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;
                // Decompression ignores `level`; compression ignores `maxOutput`. Both are still
                // read so a missing/wrong value is a host-contract error, not a silent default.
                let level = args::number(Some(&level), "level")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;
                let max_output = args::number(Some(&max_output), "maxOutput")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;

                let (format, decompress) = operation(&mode).ok_or_else(|| {
                    let error = NodeError::invalid_arg_value(
                        "mode",
                        &format!("'{mode}'"),
                        "is not a supported zlib operation",
                    );
                    throw_node_error_value(&ctx, &error)
                })?;

                let bytes = if decompress {
                    // `0` means "no explicit limit": the JS layer only sends a limit when the
                    // caller asked for one (Node's default is the maximum Buffer length).
                    ln_zlib::decompress(format, &data, max_output.max(0.0) as usize)
                } else {
                    ln_zlib::compress(format, &data, level as i32)
                }
                .map_err(|error| throw_node_error_value(&ctx, &error))?;
                Ok(js::TypedArray::<u8>::new(ctx.clone(), bytes)?.into_value())
            },
        )?,
    )?;

    zlib.set(
        "crc32",
        js::Function::new(
            ctx.clone(),
            |ctx: js::Ctx<'js>, data: js::Value<'js>| -> js::Result<f64> {
                let data = args::bytes(Some(&data), "data")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;
                // `u32` would cross the boundary as a signed int32; Node exposes the unsigned
                // 32-bit value (`crc32("123456789") === 0xCBF43926`).
                Ok(f64::from(ln_zlib::crc32(&data)))
            },
        )?,
    )?;

    // --- streaming handles (M11 WP6) ---------------------------------------------------------

    {
        let table = state.zlib.clone();
        zlib.set(
            "init",
            js::Function::new(
                ctx.clone(),
                move |ctx: js::Ctx<'js>, options: js::Value<'js>| -> js::Result<f64> {
                    let obj = options.into_object().ok_or_else(|| {
                        let error = NodeError::invalid_arg_type("options", "object", "non-object");
                        throw_node_error_value(&ctx, &error)
                    })?;
                    let mode_val: js::Value<'js> = obj.get("mode")?;
                    let format_val: js::Value<'js> = obj.get("format")?;
                    let max_val: js::Value<'js> = obj.get("maxOutput")?;
                    let level_val: js::Value<'js> = obj.get("level")?;

                    let mode = args::string(Some(&mode_val), "options.mode")
                        .map_err(|error| throw_node_error_value(&ctx, &error))?;
                    let format_str = args::string(Some(&format_val), "options.format")
                        .map_err(|error| throw_node_error_value(&ctx, &error))?;
                    let max_output = args::number(Some(&max_val), "options.maxOutput")
                        .map_err(|error| throw_node_error_value(&ctx, &error))?;
                    if !max_output.is_finite() || max_output < 0.0 {
                        let error = NodeError::invalid_arg_value(
                            "options.maxOutput",
                            &max_output.to_string(),
                            "must be a non-negative finite number",
                        );
                        return Err(throw_node_error_value(&ctx, &error));
                    }
                    let level = if level_val.is_undefined() || level_val.is_null() {
                        -1
                    } else {
                        args::number(Some(&level_val), "options.level")
                            .map_err(|error| throw_node_error_value(&ctx, &error))?
                            as i32
                    };

                    let format = ln_zlib::Format::from_name(&format_str).ok_or_else(|| {
                        let error = NodeError::invalid_arg_value(
                            "options.format",
                            &format!("'{format_str}'"),
                            "is not a supported zlib format",
                        );
                        throw_node_error_value(&ctx, &error)
                    })?;

                    let stream = match mode.as_str() {
                        "inflate" => {
                            ZlibStream::Inflate(ln_zlib::Inflater::new(format, max_output as usize))
                        }
                        "deflate" => ZlibStream::Deflate(ln_zlib::Deflater::new(
                            format,
                            level,
                            max_output as usize,
                        )),
                        _ => {
                            let error = NodeError::invalid_arg_value(
                                "options.mode",
                                &format!("'{mode}'"),
                                "must be 'inflate' or 'deflate'",
                            );
                            return Err(throw_node_error_value(&ctx, &error));
                        }
                    };
                    Ok(table.insert(stream) as f64)
                },
            )?,
        )?;
    }

    {
        let table = state.zlib.clone();
        zlib.set(
            "push",
            js::Function::new(
                ctx.clone(),
                move |ctx: js::Ctx<'js>,
                      id: js::Value<'js>,
                      bytes: js::Value<'js>|
                      -> js::Result<js::Value<'js>> {
                    let id = parse_stream_id(&ctx, &id)?;
                    let data = args::bytes(Some(&bytes), "bytes")
                        .map_err(|error| throw_node_error_value(&ctx, &error))?;
                    let out = {
                        let mut streams = table.streams.borrow_mut();
                        let stream = streams.get_mut(&id).ok_or_else(|| {
                            throw_node_error_value(&ctx, &unknown_stream_error(id))
                        })?;
                        match stream {
                            ZlibStream::Inflate(inflater) => inflater.update(&data),
                            ZlibStream::Deflate(deflater) => deflater.update(&data),
                        }
                        .map_err(|error| throw_node_error_value(&ctx, &error))?
                    };
                    Ok(js::TypedArray::<u8>::new(ctx.clone(), out)?.into_value())
                },
            )?,
        )?;
    }

    {
        let table = state.zlib.clone();
        zlib.set(
            "finish",
            js::Function::new(
                ctx.clone(),
                move |ctx: js::Ctx<'js>, id: js::Value<'js>| -> js::Result<js::Value<'js>> {
                    let id = parse_stream_id(&ctx, &id)?;
                    let out = {
                        let mut streams = table.streams.borrow_mut();
                        let stream = streams.get_mut(&id).ok_or_else(|| {
                            throw_node_error_value(&ctx, &unknown_stream_error(id))
                        })?;
                        match stream {
                            ZlibStream::Inflate(inflater) => inflater.finish(),
                            ZlibStream::Deflate(deflater) => deflater.finish(),
                        }
                        .map_err(|error| throw_node_error_value(&ctx, &error))?
                    };
                    Ok(js::TypedArray::<u8>::new(ctx.clone(), out)?.into_value())
                },
            )?,
        )?;
    }

    {
        let table = state.zlib.clone();
        zlib.set(
            "close",
            js::Function::new(
                ctx.clone(),
                move |ctx: js::Ctx<'js>, id: js::Value<'js>| -> js::Result<()> {
                    let id = parse_stream_id(&ctx, &id)?;
                    table.streams.borrow_mut().remove(&id);
                    Ok(())
                },
            )?,
        )?;
    }

    host.set("zlib", zlib)?;
    Ok(())
}
