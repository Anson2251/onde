//! Synchronous zstd compression primitives behind `onde:zstd` (ADR-0012 / M12).
//!
//! Backed by the `zstd` crate already in the workspace (shared with `--compress zstd` compiled-app
//! payloads) and gated behind the `zstd` Cargo feature so `--no-default-features` builds can omit
//! the C zstd library (~250 KiB).

use std::io::{Cursor, Read as _};

use ln_engine::js;
use ln_error::NodeError;

use crate::args;
use crate::host_error::throw_node_error_value;

use super::HostState;

const MIN_LEVEL: i32 = 1;
const MAX_LEVEL: i32 = 22;

fn data_error(message: impl Into<String>) -> NodeError {
    NodeError::new("Z_DATA_ERROR", message)
}

fn too_large(limit: usize) -> NodeError {
    NodeError::new(
        "ERR_BUFFER_TOO_LARGE",
        format!("Cannot create a Buffer larger than maxOutputLength ({limit})"),
    )
}

pub(super) fn install<'js>(
    ctx: &js::Ctx<'js>,
    host: &js::Object<'js>,
    _state: &HostState,
) -> js::Result<()> {
    let zstd_obj = js::Object::new(ctx.clone())?;

    zstd_obj.set(
        "compress",
        js::Function::new(
            ctx.clone(),
            |ctx: js::Ctx<'js>,
             data: js::Value<'js>,
             level: js::Value<'js>|
             -> js::Result<js::Value<'js>> {
                let data = args::bytes(Some(&data), "data")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;
                let level_num = args::number(Some(&level), "level")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;
                if !level_num.is_finite()
                    || level_num.fract() != 0.0
                    || level_num < f64::from(MIN_LEVEL)
                    || level_num > f64::from(MAX_LEVEL)
                {
                    let error = NodeError::out_of_range(
                        "level",
                        &format!(">= {MIN_LEVEL} && <= {MAX_LEVEL}"),
                        &level_num.to_string(),
                    );
                    return Err(throw_node_error_value(&ctx, &error));
                }
                let bytes = zstd::bulk::compress(&data, level_num as i32).map_err(|error| {
                    throw_node_error_value(
                        &ctx,
                        &data_error(format!("zstd compress failed: {error}")),
                    )
                })?;
                Ok(js::TypedArray::<u8>::new(ctx.clone(), bytes)?.into_value())
            },
        )?,
    )?;

    zstd_obj.set(
        "decompress",
        js::Function::new(
            ctx.clone(),
            |ctx: js::Ctx<'js>,
             data: js::Value<'js>,
             max_output: js::Value<'js>|
             -> js::Result<js::Value<'js>> {
                let data = args::bytes(Some(&data), "data")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;
                let max_output = args::number(Some(&max_output), "maxOutput")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;
                if !max_output.is_finite() || max_output < 0.0 {
                    let error = NodeError::invalid_arg_value(
                        "maxOutput",
                        &max_output.to_string(),
                        "must be a non-negative finite number",
                    );
                    return Err(throw_node_error_value(&ctx, &error));
                }
                if data.is_empty() {
                    return Err(throw_node_error_value(
                        &ctx,
                        &data_error("invalid zstd input: empty buffer"),
                    ));
                }

                let decoder = zstd::stream::read::Decoder::new(Cursor::new(data.as_slice()))
                    .map_err(|error| {
                        throw_node_error_value(
                            &ctx,
                            &data_error(format!("invalid zstd input: {error}")),
                        )
                    })?;

                let limit = max_output as usize;
                let mut out = Vec::new();
                if limit != 0 {
                    // Read at most `limit + 1` bytes so a decompression bomb is rejected before
                    // allocating unbounded memory.
                    decoder
                        .take(limit as u64 + 1)
                        .read_to_end(&mut out)
                        .map_err(|error| {
                            throw_node_error_value(
                                &ctx,
                                &data_error(format!("invalid zstd data: {error}")),
                            )
                        })?;
                    if out.len() > limit {
                        return Err(throw_node_error_value(&ctx, &too_large(limit)));
                    }
                } else {
                    let mut decoder = decoder;
                    decoder.read_to_end(&mut out).map_err(|error| {
                        throw_node_error_value(
                            &ctx,
                            &data_error(format!("invalid zstd data: {error}")),
                        )
                    })?;
                }

                Ok(js::TypedArray::<u8>::new(ctx.clone(), out)?.into_value())
            },
        )?,
    )?;

    host.set("zstd", zstd_obj)?;
    Ok(())
}
