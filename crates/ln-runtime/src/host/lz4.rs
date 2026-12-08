//! The CPU-only LZ4 block compression primitives behind `onde:lz4`.
//!
//! `lz4_flex` is pure Rust, synchronous, and always linked into `ln-runtime` (it also backs
//! `compile_cache` and `--compress lz4` compiled-app payloads). This module exposes both
//! size-prepended blocks (safe by default with a mandatory `maxOutput` cap) and raw blocks.

use ln_engine::js;
use ln_error::NodeError;

use crate::args;
use crate::host_error::throw_node_error_value;

use super::HostState;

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
    let lz4 = js::Object::new(ctx.clone())?;

    lz4.set(
        "compress",
        js::Function::new(
            ctx.clone(),
            |ctx: js::Ctx<'js>, data: js::Value<'js>| -> js::Result<js::Value<'js>> {
                let data = args::bytes(Some(&data), "data")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;
                let bytes = lz4_flex::block::compress_prepend_size(&data);
                Ok(js::TypedArray::<u8>::new(ctx.clone(), bytes)?.into_value())
            },
        )?,
    )?;

    lz4.set(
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
                if data.len() < 4 {
                    let error = data_error("invalid lz4 input: missing 4-byte size prefix");
                    return Err(throw_node_error_value(&ctx, &error));
                }
                let expected = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
                let limit = max_output as usize;
                if limit != 0 && expected > limit {
                    return Err(throw_node_error_value(&ctx, &too_large(limit)));
                }
                let bytes = lz4_flex::block::decompress(&data[4..], expected).map_err(|error| {
                    throw_node_error_value(&ctx, &data_error(format!("invalid lz4 data: {error}")))
                })?;
                if bytes.len() != expected {
                    let error = data_error(format!(
                        "lz4 size mismatch: decoded {} bytes, header promised {expected}",
                        bytes.len()
                    ));
                    return Err(throw_node_error_value(&ctx, &error));
                }
                Ok(js::TypedArray::<u8>::new(ctx.clone(), bytes)?.into_value())
            },
        )?,
    )?;

    lz4.set(
        "compressBlock",
        js::Function::new(
            ctx.clone(),
            |ctx: js::Ctx<'js>, data: js::Value<'js>| -> js::Result<js::Value<'js>> {
                let data = args::bytes(Some(&data), "data")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;
                let bytes = lz4_flex::block::compress(&data);
                Ok(js::TypedArray::<u8>::new(ctx.clone(), bytes)?.into_value())
            },
        )?,
    )?;

    lz4.set(
        "decompressBlock",
        js::Function::new(
            ctx.clone(),
            |ctx: js::Ctx<'js>,
             data: js::Value<'js>,
             uncompressed_size: js::Value<'js>|
             -> js::Result<js::Value<'js>> {
                let data = args::bytes(Some(&data), "data")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;
                let size = args::number(Some(&uncompressed_size), "uncompressedSize")
                    .map_err(|error| throw_node_error_value(&ctx, &error))?;
                if !size.is_finite() || size < 0.0 || size.fract() != 0.0 {
                    let error = NodeError::invalid_arg_value(
                        "uncompressedSize",
                        &size.to_string(),
                        "must be a non-negative integer",
                    );
                    return Err(throw_node_error_value(&ctx, &error));
                }
                let bytes = lz4_flex::block::decompress(&data, size as usize).map_err(|error| {
                    throw_node_error_value(&ctx, &data_error(format!("invalid lz4 block: {error}")))
                })?;
                Ok(js::TypedArray::<u8>::new(ctx.clone(), bytes)?.into_value())
            },
        )?,
    )?;

    host.set("lz4", lz4)?;
    Ok(())
}
