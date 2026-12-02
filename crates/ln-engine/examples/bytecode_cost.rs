//! Measurement harness for the file-level bytecode-cache question (not part of the crate's API).
//!
//! It exists to keep the numbers in the cache design reproducible: it compiles the exact
//! `cjs_wrapper` source the runtime compiles, hashes it three ways, writes the bytecode blob and
//! reads it back the way a persistent cache would.
//!
//! For each input file it reports:
//!
//! - `sha256` over the source bytes (what a content-keyed cache pays on every load);
//! - the CJS parse path the runtime runs today: `eval_with_options(cjs_wrapper(source))` in a
//!   fresh runtime+context, which is what a worker pays for each module;
//! - `JS_WriteObject` of the compiled wrapper (the cache-fill side);
//! - `JS_ReadObject` of that bytecode (the cache-hit side), both copying and `ROM_DATA`;
//! - bytecode size against source size (the memory a pool of them costs).
//!
//! Times are medians with the empty-runtime+context cost subtracted from the fresh-context rows.
//!
//! Run with `cargo run --release --example bytecode_cost -- <files...>`.

use std::hint::black_box;
use std::time::{Duration, Instant};

use ln_engine::js;
use sha2::{Digest, Sha256};
use xxhash_rust::xxh3::xxh3_128;

fn main() {
    let mut paths: Vec<String> = std::env::args().skip(1).collect();
    if paths.is_empty() {
        paths = [
            "js/lib/loader.js",
            "js/lib/events.js",
            "js/lib/buffer.js",
            "js/lib/stream.js",
            "js/lib/url.js",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
    }

    let base = median(25, || {
        let (runtime, context) = fresh();
        context.with(|_| ());
        drop((runtime, context));
    });
    println!("empty runtime+context: {}\n", us(base));
    println!(
        "{:<26} {:>9} {:>9} {:>7} {:>7} {:>10} {:>9} {:>10} {:>10} {:>7}",
        "file",
        "source",
        "sha256",
        "xxh3",
        "blake3",
        "cjs parse",
        "fill",
        "hit(copy)",
        "hit(rom)",
        "bc/src"
    );

    for path in paths {
        let Ok(source) = std::fs::read_to_string(&path) else {
            eprintln!("skip {path}");
            continue;
        };
        let wrapped = ln_engine::cjs_wrapper(&source);
        let name = path.clone();

        let hash = median(200, || {
            black_box(Sha256::digest(black_box(wrapped.as_bytes())));
        });
        let hash_xxh = median(200, || {
            black_box(xxh3_128(black_box(wrapped.as_bytes())));
        });
        let hash_b3 = median(200, || {
            black_box(blake3::hash(black_box(wrapped.as_bytes())));
        });

        let parse = median(25, || {
            let (runtime, context) = fresh();
            context.with(|ctx| {
                let mut options = js::context::EvalOptions::default();
                options.global = true;
                options.strict = false;
                options.filename = Some(name.clone());
                let value = ctx.eval_with_options::<js::Value, _>(wrapped.clone(), options);
                assert!(value.is_ok());
            });
            drop((runtime, context));
        });

        // The serializable unit: a compiled *script* (quickjs refuses to serialize an
        // instantiated closure — `unsupported object class`), exactly like the bootstrap
        // snapshot. `compile::script` includes its own scratch runtime, so it is the fill cost.
        let options = ln_engine::compile::Options::new(name.clone());
        let fill = median(15, || {
            black_box(ln_engine::compile::script(&wrapped, &options).expect("compiles"));
        });
        let bytes = ln_engine::compile::script(&wrapped, &options).expect("compiles");

        // The hit path: read the bytecode and instantiate the script (which evaluates the
        // wrapper expression and yields the function).
        let hit = median(25, || {
            let (runtime, context) = fresh();
            context.with(|ctx| {
                let value = read_script(&ctx, &bytes, false);
                assert!(value.is_some());
            });
            drop((runtime, context));
        });

        let hit_rom = median(25, || {
            let (runtime, context) = fresh();
            context.with(|ctx| {
                let value = read_script(&ctx, &bytes, true);
                assert!(value.is_some());
            });
            drop((runtime, context));
        });

        // Optional: the persistent-cache round trip (write the blob, read it back, read+eval
        // from ROM). This is the path a cross-process cache would take; it is not the in-memory
        // pool, which pays only the `hit` row.
        let disk = std::env::var_os("BC_DISK").map(|dir| {
            let dir = std::path::PathBuf::from(dir);
            let _ = std::fs::create_dir_all(&dir);
            let blob = dir.join(format!("{}.bc", shorten(&path)));
            let write_start = Instant::now();
            std::fs::write(&blob, &bytes).expect("write blob");
            let write = write_start.elapsed();
            let read = median(10, || {
                black_box(std::fs::read(&blob).expect("read blob"));
            });
            let hit_disk = median(15, || {
                let bytes = std::fs::read(&blob).expect("read blob");
                let (runtime, context) = fresh();
                context.with(|ctx| {
                    let value = read_script(&ctx, &bytes, true);
                    assert!(value.is_some());
                });
                drop((runtime, context));
            });
            (write, read, hit_disk, bytes.len())
        });

        let sub = |t: Duration| us(t.saturating_sub(base));
        println!(
            "{:<26} {:>9} {:>9} {:>7} {:>7} {:>10} {:>9} {:>10} {:>10} {:>7.2}",
            shorten(&path),
            format!("{}B", source.len()),
            sub(hash),
            sub(hash_xxh),
            sub(hash_b3),
            sub(parse),
            sub(fill),
            sub(hit),
            sub(hit_rom),
            bytes.len() as f64 / source.len() as f64,
        );
        if let Some((write, read, hit_disk, len)) = disk {
            println!(
                "    disk: write {}  read {}  read+eval {}  blob {:.1} MiB",
                us(write),
                us(read),
                us(hit_disk),
                len as f64 / (1024.0 * 1024.0),
            );
        }
    }
}

fn fresh() -> (js::Runtime, js::Context) {
    let runtime = js::Runtime::new().expect("runtime");
    let context = js::Context::full(&runtime).expect("context");
    (runtime, context)
}

fn read_script<'js>(ctx: &js::Ctx<'js>, bytes: &[u8], rom: bool) -> Option<js::Value<'js>> {
    let raw = ctx.as_raw().as_ptr();
    let mut flags = js::qjs::JS_READ_OBJ_BYTECODE as i32;
    if rom {
        flags |= js::qjs::JS_READ_OBJ_ROM_DATA as i32;
    }
    let object = unsafe { js::qjs::JS_ReadObject(raw, bytes.as_ptr(), bytes.len() as _, flags) };
    if unsafe { js::qjs::JS_IsException(object) } {
        let exception = unsafe { js::qjs::JS_GetException(raw) };
        unsafe { js::qjs::JS_FreeValue(raw, exception) };
        return None;
    }
    // `JS_EvalFunction` consumes the bytecode object.
    let value = unsafe { js::qjs::JS_EvalFunction(raw, object) };
    if unsafe { js::qjs::JS_IsException(value) } {
        let exception = unsafe { js::qjs::JS_GetException(raw) };
        unsafe { js::qjs::JS_FreeValue(raw, exception) };
        return None;
    }
    unsafe { Some(js::Value::from_raw(ctx.clone(), value)) }
}

fn median<T>(iterations: usize, mut body: impl FnMut() -> T) -> Duration {
    let mut samples: Vec<Duration> = (0..iterations)
        .map(|_| {
            let start = Instant::now();
            black_box(body());
            start.elapsed()
        })
        .collect();
    samples.sort_unstable();
    samples[samples.len() / 2]
}

fn us(d: Duration) -> String {
    format!("{:.0}us", d.as_secs_f64() * 1e6)
}

fn shorten(path: &str) -> String {
    path.rsplit('/').next().unwrap_or(path).to_string()
}
