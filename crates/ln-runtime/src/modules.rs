//! ESM loading and the embedded stdlib registry.
//!
//! QuickJS resolves and loads modules through the callbacks installed here. Resolution is
//! delegated to `ln-modules`; this file only maps the resolver's result onto the engine's
//! canonical module names (`file:` URLs for disk, `node:` names for builtins), reads sources,
//! and generates the ESM facades used for CJS and builtin interop.
//!
//! Facades are source strings, not native modules, because QuickJS does not expose a way to
//! attach a Rust-created namespace to a module. They are tiny and evaluated by the same module
//! machinery, so live-binding rules (module scope, cycles) are the engine's, not ours.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use ln_engine::{js, Engine};
use ln_error::NodeError;
use ln_modules::url as file_url;
use ln_modules::{Format, Kind, Resolution, Resolver};
use ln_perm::{Capability, Request};

use crate::host_error::{throw_node_error, throw_node_error_value};

/// The embedded JavaScript sources.
///
/// `path/posix`, `path/win32` and `assert/strict` are one-line facades so their public object is
/// the same object the parent module exposes (`path.posix`), not a copy.
/// An embedded stdlib module: minified JS source (debug / cross-target) or LZ4-compressed
/// QuickJS CJS-wrapper bytecode (release 64-bit little-endian builds, ADR-0015).
#[derive(Clone, Copy)]
pub(crate) enum BuiltinAsset {
    Source(&'static str),
    #[cfg(all(
        not(debug_assertions),
        not(feature = "bootstrap-source"),
        target_pointer_width = "64",
        target_endian = "little"
    ))]
    BytecodeLz4(&'static [u8]),
}

/// Include one bundled JS file: in release 64-bit LE builds (ADR-0015) this embeds only the
/// LZ4-compressed bytecode (`.bc.lz4`) so minified source is not duplicated in the binary; in
/// debug builds and non-64-bit-LE cross targets it embeds the minified `.js` source.
#[cfg(all(
    not(debug_assertions),
    not(feature = "bootstrap-source"),
    target_pointer_width = "64",
    target_endian = "little"
))]
macro_rules! bundled_js {
    ($path:literal) => {
        BuiltinAsset::BytecodeLz4(include_bytes!(concat!(
            env!("OUT_DIR"),
            "/js/",
            $path,
            ".bc.lz4"
        )))
    };
}

#[cfg(not(all(
    not(debug_assertions),
    not(feature = "bootstrap-source"),
    target_pointer_width = "64",
    target_endian = "little"
)))]
macro_rules! bundled_js {
    ($path:literal) => {
        BuiltinAsset::Source(include_str!(concat!(env!("OUT_DIR"), "/js/", $path)))
    };
}

/// A readable explanation when a known builtin was compiled out of this build.
///
/// The loader uses this both for the CommonJS `require` path and for ESM imports, so a missing
/// feature reads as "rebuild like this", not as a typo. The message names the feature and the
/// build command; the error code stays Node's `ERR_UNKNOWN_BUILTIN_MODULE`.
pub(crate) fn builtin_unavailable_message(name: &str) -> Option<String> {
    let feature = match name {
        "sqlite" if !cfg!(feature = "node-sqlite") => "node-sqlite",
        "zlib" if !cfg!(feature = "node-zlib") => "node-zlib",
        "crypto" if !cfg!(feature = "node-crypto") => "node-crypto",
        "net" | "http" | "dns" if !cfg!(feature = "node-net") => "node-net",
        "tls" | "https" if !cfg!(feature = "node-tls") => "node-tls",
        "onde:ffi" if !cfg!(feature = "ffi") => "ffi",
        "onde:zstd" if !cfg!(feature = "zstd") => "zstd",
        _ => return None,
    };
    Some(disabled_builtin_message(name, feature))
}

/// The wording is separate so a default build can test it without disabling a feature.
fn disabled_builtin_message(name: &str, feature: &str) -> String {
    let display = if name.starts_with("onde:") {
        name.to_owned()
    } else {
        format!("node:{name}")
    };
    format!(
        "{display} is not available: the `{feature}` feature is not enabled in this build. \
         Rebuild without `--no-default-features` (or with `--features {feature}`) to include it."
    )
}

pub(crate) fn has_builtin(name: &str) -> bool {
    builtin_asset(name).is_some()
}

pub(crate) fn builtin_asset(name: &str) -> Option<BuiltinAsset> {
    let asset = match name {
        "path" => bundled_js!("lib/path.js"),
        "path/posix" => BuiltinAsset::Source("module.exports = require(\"path\").posix;"),
        "path/win32" => BuiltinAsset::Source("module.exports = require(\"path\").win32;"),
        "url" => bundled_js!("lib/url.js"),
        "punycode" => bundled_js!("lib/punycode.js"),
        "querystring" => bundled_js!("lib/querystring.js"),
        "util" => bundled_js!("lib/util.js"),
        "assert" => bundled_js!("lib/assert.js"),
        "assert/strict" => BuiltinAsset::Source("module.exports = require(\"assert\").strict;"),
        "async_hooks" => bundled_js!("lib/async_hooks.js"),
        "events" => bundled_js!("lib/events.js"),
        "fs" => bundled_js!("lib/fs.js"),
        "fs/promises" => bundled_js!("lib/fs-promises.js"),
        "readline" => bundled_js!("lib/readline.js"),
        "readline/promises" => bundled_js!("lib/readline-promises.js"),
        "stream" => bundled_js!("lib/stream.js"),
        "stream/promises" => bundled_js!("lib/stream-promises.js"),
        "stream/web" => bundled_js!("lib/stream-web.js"),
        "tty" => bundled_js!("lib/tty.js"),
        "perf_hooks" => bundled_js!("lib/perf_hooks.js"),
        "string_decoder" => bundled_js!("lib/string_decoder.js"),
        "test" => bundled_js!("lib/test.js"),
        "buffer" => bundled_js!("lib/buffer.js"),
        "constants" => bundled_js!("lib/constants.js"),
        "diagnostics_channel" => bundled_js!("lib/diagnostics_channel.js"),
        #[cfg(feature = "node-crypto")]
        "crypto" => bundled_js!("lib/crypto.js"),
        #[cfg(feature = "node-net")]
        "dns" => bundled_js!("lib/dns.js"),
        "os" => bundled_js!("lib/os.js"),
        "console" => bundled_js!("lib/console.js"),
        "module" => bundled_js!("lib/module.js"),
        #[cfg(feature = "node-net")]
        "http" => bundled_js!("lib/http.js"),
        #[cfg(feature = "node-tls")]
        "https" => bundled_js!("lib/https.js"),
        #[cfg(feature = "node-tls")]
        "tls" => bundled_js!("lib/tls.js"),
        #[cfg(feature = "node-net")]
        "net" => bundled_js!("lib/net.js"),
        "worker_threads" => bundled_js!("lib/worker_threads.js"),
        "child_process" => bundled_js!("lib/child_process.js"),
        // The global timer surface and its promise form (the same timer primitives underneath).
        "timers" => bundled_js!("lib/timers.js"),
        "timers/promises" => bundled_js!("lib/timers-promises.js"),
        // Both are Node core modules compiled in by default; a `--no-default-features` build drops
        // the arm and `builtinNames` stops advertising the name.
        #[cfg(feature = "node-zlib")]
        "zlib" => bundled_js!("lib/zlib.js"),
        #[cfg(feature = "node-sqlite")]
        "sqlite" => bundled_js!("lib/sqlite.js"),
        // The `onde:` namespace is deliberately not in `BUILTINS`: bare `ffi` must not resolve.
        #[cfg(feature = "ffi")]
        "onde:ffi" => bundled_js!("lib/ffi.js"),
        // Loop sources (ADR-0014) are plain JS over `__ln_host.loop`; no Cargo feature needed.
        "onde:loop" => bundled_js!("lib/loop.js"),
        // Fast LZ4 block compression over `__ln_host.lz4`; always compiled in (~4 KiB).
        "onde:lz4" => bundled_js!("lib/lz4.js"),
        // Plugin introspection over `fs` + `__ln_host.pluginMeta` (ADR-0012 §3.2).
        "onde:plugin" => bundled_js!("lib/plugin.js"),
        // Synchronous zstd compression over `__ln_host.zstd`; gated behind `zstd` feature.
        #[cfg(feature = "zstd")]
        "onde:zstd" => bundled_js!("lib/zstd.js"),
        "internal/loader" | "loader" => bundled_js!("lib/loader.js"),
        "internal/errors" => bundled_js!("lib/internal/errors.js"),
        "internal/bytes" => bundled_js!("lib/internal/bytes.js"),
        "internal/fs" => bundled_js!("lib/internal/fs.js"),
        "internal/http" => bundled_js!("lib/internal/http.js"),
        "internal/net" => bundled_js!("lib/internal/net.js"),
        "internal/worker" => bundled_js!("lib/internal/worker.js"),
        "internal/pipe" => bundled_js!("lib/internal/pipe.js"),
        "internal/web/streams" => bundled_js!("lib/internal/web/streams.js"),
        "internal/web/text-streams" => bundled_js!("lib/internal/web/text-streams.js"),
        #[cfg(feature = "node-zlib")]
        "internal/web/compression" => bundled_js!("lib/internal/web/compression.js"),
        "internal/web/stream-interop" => bundled_js!("lib/internal/web/stream-interop.js"),
        "internal/web/blob" => bundled_js!("lib/internal/web/blob.js"),
        "internal/web/formdata" => bundled_js!("lib/internal/web/formdata.js"),
        "internal/web/fetch-url" => bundled_js!("lib/internal/web/fetch-url.js"),
        "internal/web/headers" => bundled_js!("lib/internal/web/headers.js"),
        "internal/web/body" => bundled_js!("lib/internal/web/body.js"),
        "internal/web/request" => bundled_js!("lib/internal/web/request.js"),
        "internal/web/response" => bundled_js!("lib/internal/web/response.js"),
        #[cfg(feature = "node-net")]
        "internal/fetch" => bundled_js!("lib/fetch.js"),
        #[cfg(feature = "node-zlib")]
        "internal/zlib-stream" => bundled_js!("lib/internal/zlib-stream.js"),
        "vendor/web-streams-polyfill/ponyfill" => {
            bundled_js!("vendor/web-streams-polyfill/ponyfill.js")
        }
        "vendor/dc-browser" => bundled_js!("vendor/dc-browser/index.js"),
        "internal/process" | "process" => bundled_js!("lib/process.js"),
        "internal/globals" | "globals" => bundled_js!("lib/globals.js"),
        "internal/textcodec" | "textcodec" => bundled_js!("lib/textcodec.js"),
        _ => return None,
    };
    Some(asset)
}

/// Per-isolate module state shared by the resolver and loader callbacks.
pub(crate) struct ModuleRuntime {
    pub resolver: Resolver,
    /// Canonical module name -> how to load it. Filled by the resolver callback.
    resolved: RefCell<HashMap<String, Resolution>>,
    /// Set when the process was linked with a payload: modules come from here, never from disk.
    payload: RefCell<Option<Rc<PayloadImage>>>,
    /// The policy the `Data` read class checks against (ADR-0011 §5.4.1).
    permit: ln_io::Permit,
}

/// A payload, parsed and checked against the linked engine.
pub(crate) struct PayloadImage {
    pub(crate) payload: ln_payload::Payload<'static>,
}

/// Why a payload cannot be run by this runtime.
#[derive(Debug)]
pub(crate) enum PayloadFailure {
    /// Built for a different engine: its bytecode must not be read (exit 78).
    Abi(String),
    /// Truncated, corrupt, or a format this runtime does not read.
    Corrupt(String),
}

impl ModuleRuntime {
    pub fn with_plugin_roots(
        cwd: impl Into<PathBuf>,
        plugin_roots: Vec<ln_modules::PluginRoot>,
        permit: ln_io::Permit,
    ) -> Rc<Self> {
        Rc::new(ModuleRuntime {
            resolver: Resolver::with_plugin_roots(cwd, plugin_roots),
            resolved: RefCell::new(HashMap::new()),
            payload: RefCell::new(None),
            permit,
        })
    }

    pub fn plugin_roots(&self) -> &[ln_modules::PluginRoot] {
        self.resolver.plugin_roots()
    }

    /// The isolate's policy, for the read chokepoint.
    pub(crate) fn permit(&self) -> &ln_io::Permit {
        &self.permit
    }

    /// Switch this runtime into compiled mode: modules come from `bytes`, never from disk.
    ///
    /// The identity check happens **before** the first `JS_ReadObject`, because the engine's
    /// bytecode reader is not a defensive parser: bytecode from another build is undefined
    /// behaviour, not an error it can report. A compressed payload is inflated here, once, and
    /// leaked: QuickJS reads module bytecode in place, so it must outlive every module object.
    pub fn set_payload(self: &Rc<Self>, bytes: &'static [u8]) -> Result<(), PayloadFailure> {
        let image: &'static [u8] = match ln_payload::Payload::parse(bytes) {
            Ok(ln_payload::Parsed::Image(_)) => bytes,
            Ok(ln_payload::Parsed::Compressed {
                total_len,
                codec,
                stream,
            }) => {
                // The stream covers everything after the header, and the runtime needs the whole
                // image back (the parser reads the header too), so rebuild it with the compressed
                // bit cleared.
                // Cap initial pre-allocation and reject implausibly huge headers before touching
                // the allocator: `total_len` comes from the payload header and may be corrupt.
                const MAX_PAYLOAD_LEN: usize = 512 * 1024 * 1024;
                const MAX_PREALLOC: usize = 4 * 1024 * 1024;
                if total_len > MAX_PAYLOAD_LEN {
                    return Err(PayloadFailure::Corrupt(format!(
                        "payload header claims {total_len} bytes, exceeding the {MAX_PAYLOAD_LEN}-byte limit"
                    )));
                }
                let body_len = total_len
                    .checked_sub(ln_payload::HEADER_LEN)
                    .ok_or_else(|| {
                        PayloadFailure::Corrupt(format!(
                            "payload header claims {total_len} bytes, less than the header"
                        ))
                    })?;
                let initial_body_cap =
                    body_len.min(stream.len().saturating_mul(4).clamp(4096, MAX_PREALLOC));
                let mut image = Vec::with_capacity(ln_payload::HEADER_LEN + initial_body_cap);
                image.extend_from_slice(&bytes[..ln_payload::HEADER_LEN]);
                match codec {
                    ln_payload::Codec::Zlib => {
                        decompress_zlib_into(stream, &mut image, body_len)?;
                    }
                    ln_payload::Codec::Zstd => decompress_zstd_into(stream, &mut image, body_len)?,
                    ln_payload::Codec::Lz4 => decompress_lz4_into(stream, &mut image, body_len)?,
                }
                if image.len() != total_len {
                    return Err(PayloadFailure::Corrupt(format!(
                        "payload inflated to {} bytes, expected {total_len}",
                        image.len()
                    )));
                }
                // Clear both FLAG_COMPRESSED (bit 0) and the 2-bit codec id (bits 1..=2).
                let flags = u16::from_le_bytes([image[10], image[11]])
                    & !(ln_payload::FLAG_COMPRESSED | (0b11 << 1));
                image[10..12].copy_from_slice(&flags.to_le_bytes());
                &*Box::leak(image.into_boxed_slice())
            }
            Err(error) => return Err(PayloadFailure::Corrupt(error.to_string())),
        };

        let payload = match ln_payload::Payload::parse(image) {
            Ok(ln_payload::Parsed::Image(payload)) => payload,
            Ok(ln_payload::Parsed::Compressed { .. }) => {
                return Err(PayloadFailure::Corrupt(
                    "a decompressed payload still says it is compressed".to_owned(),
                ))
            }
            Err(error) => return Err(PayloadFailure::Corrupt(error.to_string())),
        };

        payload
            .check_engine(&ln_engine::engine_stamp_parsed())
            .map_err(|error| PayloadFailure::Abi(error.to_string()))?;

        *self.payload.borrow_mut() = Some(Rc::new(PayloadImage { payload }));
        Ok(())
    }

    /// The payload, when this process was compiled.
    pub fn payload(&self) -> Option<Rc<PayloadImage>> {
        self.payload.borrow().clone()
    }

    /// Resolve `import.meta.resolve(specifier)` in compiled mode.
    ///
    /// Returns `Ok(Some(url))` when the importer lives in the payload, matching compiled-mode
    /// `import` resolution. Returns `Ok(None)` in normal mode or when `base` is an unbundled
    /// plugin loaded from disk, letting the caller fall back to filesystem resolution.
    pub(crate) fn resolve_meta_in_payload<'js>(
        &self,
        ctx: &js::Ctx<'js>,
        base: &str,
        specifier: &str,
    ) -> js::Result<Option<String>> {
        let Some(payload) = self.payload() else {
            return Ok(None);
        };
        if self.resolved.borrow().contains_key(base) {
            return Ok(None);
        }
        resolve_in_payload(ctx, self, &payload, base, specifier).map(Some)
    }

    /// Install the engine's module loader. Called once, before the bootstrap runs.
    pub fn install(self: &Rc<Self>, engine: &Engine) {
        engine.set_module_loader(
            EsmResolver {
                state: self.clone(),
            },
            EsmLoader {
                state: self.clone(),
            },
        );
    }
}

struct EsmResolver {
    state: Rc<ModuleRuntime>,
}

impl js::loader::Resolver for EsmResolver {
    fn resolve<'js>(
        &mut self,
        ctx: &js::Ctx<'js>,
        base: &str,
        name: &str,
        _attributes: Option<js::loader::ImportAttributes<'js>>,
    ) -> js::Result<String> {
        if let Some(payload) = self.state.payload() {
            if !self.state.resolved.borrow().contains_key(base) {
                return resolve_in_payload(ctx, &self.state, &payload, base, name);
            }
        }

        match self
            .state
            .resolver
            .resolve(name, Path::new(base), Kind::Import)
        {
            Ok(Resolution::Builtin(builtin)) => Ok(format!("node:{builtin}")),
            Ok(Resolution::Onde(module)) => Ok(format!("onde:{module}")),
            Ok(resolution @ Resolution::File { .. }) => {
                let path = resolution.path().expect("file resolution has a path");
                let canonical = file_url::path_to_file_url(path);
                self.state
                    .resolved
                    .borrow_mut()
                    .insert(canonical.clone(), resolution);
                Ok(canonical)
            }
            Err(failure) => Err(throw_node_error(ctx, failure.code, &failure.message)),
        }
    }
}

struct EsmLoader {
    state: Rc<ModuleRuntime>,
}

impl js::loader::Loader for EsmLoader {
    fn load<'js>(
        &mut self,
        ctx: &js::Ctx<'js>,
        name: &str,
        _attributes: Option<js::loader::ImportAttributes<'js>>,
    ) -> js::Result<js::Module<'js, js::module::Declared>> {
        let resolution = self.state.resolved.borrow().get(name).cloned();

        if let Some(payload) = self.state.payload() {
            if resolution.is_none() {
                return load_from_payload(ctx, &payload, name);
            }
        }

        if let Some(resolution) = resolution {
            return match resolution {
                Resolution::Builtin(builtin) => load_builtin(ctx, name, builtin),
                Resolution::Onde(module) => {
                    let canonical = format!("onde:{module}");
                    load_builtin(ctx, name, &canonical)
                }
                Resolution::File { path, format } => match format {
                    Format::CommonJs => load_cjs_facade(ctx, name, &path, self.state.permit()),
                    Format::Json => load_json_module(ctx, name, &path, self.state.permit()),
                    Format::Module => load_esm_module(ctx, name, &path, self.state.permit()),
                    Format::Native => Err(throw_node_error(
                        ctx,
                        "ERR_DLOPEN_FAILED",
                        &format!(
                            "Cannot load native addon '{}': onde does not support N-API modules",
                            path.display()
                        ),
                    )),
                },
            };
        }

        // A name can reach the loader without passing through our resolver: entry evaluation
        // uses `Module::declare`, and QuickJS may ask for `node:` names directly. Both cases are
        // handled here from the name alone.
        if let Some(builtin) = name.strip_prefix("node:") {
            return load_builtin(ctx, name, builtin);
        }
        if name.starts_with("onde:") {
            return load_builtin(ctx, name, name);
        }
        let path = file_url::file_url_to_path(name)
            .map_err(|message| throw_node_error(ctx, "ERR_INVALID_FILE_URL_PATH", &message))?;
        load_esm_module(ctx, name, &path, self.state.permit())
    }
}

/// Compiled mode: resolve a specifier against the payload's key table.
///
/// There is no disk and no `node_modules`. Builtins resolve to `node:` names; relative and
/// absolute specifiers resolve inside the table; everything else is `ERR_MODULE_NOT_FOUND` with
/// both the importer and the key that was tried, because a compiled app's most common failure is
/// a dependency the bundler left unresolved.
fn resolve_in_payload<'js>(
    ctx: &js::Ctx<'js>,
    state: &ModuleRuntime,
    image: &PayloadImage,
    base: &str,
    specifier: &str,
) -> js::Result<String> {
    if let Some(onde) = ln_modules::builtin::lookup_onde(specifier) {
        return Ok(format!("onde:{onde}"));
    }
    if specifier.starts_with("onde:plugin/") {
        if let Some(result) = state.resolver.resolve_plugin_only(specifier, Kind::Import) {
            return record_plugin_resolution(ctx, state, result);
        }
    }
    if ln_modules::builtin::is_onde_prefixed(specifier) {
        return Err(throw_node_error(
            ctx,
            "ERR_UNKNOWN_BUILTIN_MODULE",
            &format!("No such built-in module: {specifier}"),
        ));
    }
    if let Some(builtin) = ln_modules::builtin::lookup(specifier) {
        return Ok(format!("node:{builtin}"));
    }
    if let Some(name) = ln_modules::builtin::strip_prefix(specifier) {
        return Err(throw_node_error(
            ctx,
            "ERR_UNKNOWN_BUILTIN_MODULE",
            &format!("No such built-in module: node:{name}"),
        ));
    }

    let base_key = payload_key(base);
    let Some(key) = ln_payload::resolve_key(base_key, specifier) else {
        // Bare or scoped specifiers can resolve to an unbundled plugin staged alongside the app.
        if let Some(result) = state.resolver.resolve_plugin_only(specifier, Kind::Import) {
            return record_plugin_resolution(ctx, state, result);
        }
        return Err(missing_payload_module(ctx, specifier, base_key, None));
    };
    if image.payload.contains(&key) {
        Ok(payload_url(&key))
    } else {
        Err(missing_payload_module(ctx, specifier, base_key, Some(&key)))
    }
}

fn record_plugin_resolution<'js>(
    ctx: &js::Ctx<'js>,
    state: &ModuleRuntime,
    result: Result<Resolution, ln_modules::ResolveFailure>,
) -> js::Result<String> {
    match result {
        Ok(resolution @ Resolution::File { .. }) => {
            let path = resolution.path().expect("file resolution has a path");
            let canonical = file_url::path_to_file_url(path);
            state
                .resolved
                .borrow_mut()
                .insert(canonical.clone(), resolution);
            Ok(canonical)
        }
        Ok(Resolution::Builtin(builtin)) => Ok(format!("node:{builtin}")),
        Ok(Resolution::Onde(module)) => Ok(format!("onde:{module}")),
        Err(failure) => Err(throw_node_error(ctx, failure.code, &failure.message)),
    }
}

fn missing_payload_module<'js>(
    ctx: &js::Ctx<'js>,
    specifier: &str,
    importer: &str,
    key: Option<&str>,
) -> js::Error {
    let mut message = format!("Cannot find module '{specifier}' imported from {importer}");
    match key {
        Some(key) => {
            message.push_str(&format!("\n  the payload has no module with key '{key}'"));
        }
        None => message.push_str(
            "\n  a compiled app has no node_modules: only builtins and payload keys resolve",
        ),
    }
    throw_node_error(ctx, "ERR_MODULE_NOT_FOUND", &message)
}

/// Compiled mode: load one payload module by its canonical name.
fn load_from_payload<'js>(
    ctx: &js::Ctx<'js>,
    image: &PayloadImage,
    name: &str,
) -> js::Result<js::Module<'js, js::module::Declared>> {
    // QuickJS asks for `node:` and `onde:` names directly (import statements in bytecode are not
    // re-resolved through the resolver), so the builtin paths have to exist here too.
    if let Some(builtin) = name.strip_prefix("node:") {
        return load_builtin(ctx, name, builtin);
    }
    if name.starts_with("onde:") {
        return load_builtin(ctx, name, name);
    }

    let key = payload_key(name);
    let entry = image
        .payload
        .get(key)
        .ok_or_else(|| missing_payload_module(ctx, name, name, Some(key)))?;

    match entry.kind {
        ln_payload::Kind::Bytecode => {
            // SAFETY: `entry.body` is module bytecode from a payload whose engine identity was
            // checked in `set_payload`, and whose structural invariants were checked by
            // `ln_payload`. QuickJS reads it in place (`JS_READ_OBJ_ROM_DATA`), which is why the
            // payload is `'static`.
            let module = unsafe { js::Module::load(ctx.clone(), entry.body) }?;
            match module.name::<String>() {
                Ok(actual) if actual != name => {
                    return Err(throw_node_error(
                        ctx,
                        "ERR_INVALID_MODULE_SPECIFIER",
                        &format!(
                            "payload module '{key}' is named '{actual}' in its bytecode, but the \
                             table looks it up as '{name}'"
                        ),
                    ))
                }
                Ok(_) => {}
                Err(error) => return Err(error),
            }
            meta_payload(ctx, &module, name, key)?;
            Ok(module)
        }
        ln_payload::Kind::Source => {
            let source = std::str::from_utf8(entry.body).map_err(|_| {
                throw_node_error(
                    ctx,
                    "ERR_INVALID_MODULE_SPECIFIER",
                    &format!("payload module '{key}' is not UTF-8"),
                )
            })?;
            let source = ln_engine::strip_source_prefix(source);
            let module = js::Module::declare(ctx.clone(), name, source)?;
            meta_payload(ctx, &module, name, key)?;
            Ok(module)
        }
    }
}

/// `import.meta` for a payload module: names from the key table, not filesystem paths.
fn meta_payload<'js>(
    ctx: &js::Ctx<'js>,
    module: &js::Module<'js, js::module::Declared>,
    url: &str,
    key: &str,
) -> js::Result<()> {
    let meta = module.meta()?;
    meta.set("url", url)?;
    meta.set("filename", key)?;
    meta.set("dirname", ln_payload::dirname(key))?;
    meta.set("main", false)?;
    meta.set("resolve", ln_engine::meta_resolve_function(ctx, url)?)?;
    Ok(())
}

/// Decode a zlib payload body.
///
/// Feature-gated separately from `node:zlib`: `onde` does not execute payloads, so it can leave
/// the inflater out; a compiled app keeps it through `ln-embed`'s `zlib-payload` default.
#[cfg(feature = "zlib-payload")]
fn decompress_zlib_into(
    stream: &[u8],
    out: &mut Vec<u8>,
    body_len: usize,
) -> Result<(), PayloadFailure> {
    ln_zlib::decompress_into(ln_zlib::Format::Zlib, stream, out, body_len)
        .map_err(|error| PayloadFailure::Corrupt(format!("cannot inflate zlib payload: {error}")))
}

#[cfg(not(feature = "zlib-payload"))]
fn decompress_zlib_into(
    _stream: &[u8],
    _out: &mut Vec<u8>,
    _body_len: usize,
) -> Result<(), PayloadFailure> {
    Err(PayloadFailure::Corrupt(
        "this payload is zlib-compressed, but this runtime was built without the zlib payload \
         decoder; rebuild the app with `--compress none` or `--compress zstd`, or link a runtime \
         that enables the `zlib-payload` feature"
            .to_owned(),
    ))
}

/// Decode a zstd payload body.
///
/// Feature-gated: zstd is the one decoder that is not already in the image, so a runtime built
/// without it must say so rather than fail halfway through `JS_ReadObject`.
#[cfg(feature = "zstd")]
fn decompress_zstd_into(
    stream: &[u8],
    out: &mut Vec<u8>,
    body_len: usize,
) -> Result<(), PayloadFailure> {
    use std::io::Read as _;

    let decoder = zstd::stream::read::Decoder::new(stream).map_err(|error| {
        PayloadFailure::Corrupt(format!("cannot start the zstd decoder: {error}"))
    })?;
    // One byte past the promised length, so an over-long stream is detected rather than truncated.
    decoder
        .take(body_len as u64 + 1)
        .read_to_end(out)
        .map_err(|error| {
            PayloadFailure::Corrupt(format!("cannot inflate zstd payload: {error}"))
        })?;
    Ok(())
}

#[cfg(not(feature = "zstd"))]
fn decompress_zstd_into(
    _stream: &[u8],
    _out: &mut Vec<u8>,
    _body_len: usize,
) -> Result<(), PayloadFailure> {
    Err(PayloadFailure::Corrupt(
        "this payload is zstd-compressed, but this runtime was built without the zstd decoder; \
         rebuild the app with `--compress zlib` or link a runtime that has it"
            .to_owned(),
    ))
}

/// Decode an LZ4 raw-block payload body into `out`, growing progressively up to `body_len` so a
/// corrupt header claiming a huge `total_len` for a tiny stream never triggers a huge allocation.
fn decompress_lz4_into(
    stream: &[u8],
    out: &mut Vec<u8>,
    body_len: usize,
) -> Result<(), PayloadFailure> {
    let start = out.len();
    let mut cap = body_len.min(stream.len().saturating_mul(4).max(4096));
    loop {
        out.resize(start + cap, 0);
        match lz4_flex::block::decompress_into(stream, &mut out[start..]) {
            Ok(written) => {
                out.truncate(start + written);
                return Ok(());
            }
            Err(lz4_flex::block::DecompressError::OutputTooSmall { .. }) if cap < body_len => {
                cap = cap.saturating_mul(2).min(body_len);
            }
            Err(error) => {
                out.truncate(start);
                return Err(PayloadFailure::Corrupt(format!(
                    "cannot inflate lz4 payload: {error}"
                )));
            }
        }
    }
}

/// The `file:///<key>` form of a payload key.
fn payload_url(key: &str) -> String {
    format!("file:///{key}")
}

/// The key a canonical module name refers to.
fn payload_key(name: &str) -> &str {
    name.strip_prefix("file:///").unwrap_or(name)
}

fn load_builtin<'js>(
    ctx: &js::Ctx<'js>,
    canonical: &str,
    builtin: &str,
) -> js::Result<js::Module<'js, js::module::Declared>> {
    if !has_builtin(builtin) && builtin != "process" {
        let message = builtin_unavailable_message(builtin)
            .unwrap_or_else(|| format!("No such built-in module: {canonical}"));
        return Err(throw_node_error(
            ctx,
            "ERR_UNKNOWN_BUILTIN_MODULE",
            &message,
        ));
    }

    // Load the CJS implementation now so the facade can export its names. This runs during
    // linking, which is legal: the builtin sources are synchronous and side-effect free.
    let mut lines = String::new();
    let names: js::Array = call_global(ctx, "__ln_builtin_export_names", (canonical.to_owned(),))?;
    for name in names.iter::<String>() {
        let name = name?;
        // Underscore-prefixed helpers are onde internals, not part of the builtin's API.
        if name == "default"
            || name == "__esModule"
            || name.starts_with('_')
            || !is_identifier(&name)
        {
            continue;
        }
        lines.push_str(&format!("export const {name} = ns.{name};\n"));
    }

    let source = format!(
        "const ns = __ln_builtin_exports({});\nexport default ns;\n{lines}",
        js_string_literal(canonical)
    );
    let module = js::Module::declare(ctx.clone(), canonical, source)?;
    meta(ctx, &module, canonical, None)?;
    Ok(module)
}

fn load_cjs_facade<'js>(
    ctx: &js::Ctx<'js>,
    canonical: &str,
    path: &Path,
    permit: &ln_io::Permit,
) -> js::Result<js::Module<'js, js::module::Declared>> {
    let source = read_source(ctx, path, Class::Source, permit)?;
    let mut lines = String::new();
    for name in ln_modules::scan_named_exports(&source) {
        lines.push_str(&format!("export const {name} = ns.{name};\n"));
    }

    // `default` is the whole `module.exports`, exactly like Node's ESM↔CJS interop.
    let facade = format!(
        "const ns = __ln_cjs_namespace({});\nexport default ns;\n{lines}",
        js_string_literal(&path.display().to_string())
    );
    let module = js::Module::declare(ctx.clone(), canonical, facade)?;
    meta(ctx, &module, canonical, Some(path))?;
    Ok(module)
}

fn load_json_module<'js>(
    ctx: &js::Ctx<'js>,
    canonical: &str,
    path: &Path,
    permit: &ln_io::Permit,
) -> js::Result<js::Module<'js, js::module::Declared>> {
    // Node's JSON loader tolerates a UTF-8 BOM; `JSON.parse` does not.
    let text = read_source(ctx, path, Class::Data, permit)?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let literal = js_string_literal(text);
    let source = format!("const data = JSON.parse({literal});\nexport default data;\n");
    let module = js::Module::declare(ctx.clone(), canonical, source)?;
    meta(ctx, &module, canonical, Some(path))?;
    Ok(module)
}

fn load_esm_module<'js>(
    ctx: &js::Ctx<'js>,
    canonical: &str,
    path: &Path,
    permit: &ln_io::Permit,
) -> js::Result<js::Module<'js, js::module::Declared>> {
    let source = read_source(ctx, path, Class::Source, permit)?;
    let module = js::Module::declare(ctx.clone(), canonical, source)?;
    meta(ctx, &module, canonical, Some(path))?;
    Ok(module)
}

/// Set `import.meta` for a loaded module.
fn meta<'js>(
    ctx: &js::Ctx<'js>,
    module: &js::Module<'js, js::module::Declared>,
    url: &str,
    path: Option<&Path>,
) -> js::Result<()> {
    let meta = module.meta()?;
    meta.set("url", url)?;
    if let Some(path) = path {
        meta.set("filename", path.display().to_string())?;
        if let Some(parent) = path.parent() {
            meta.set("dirname", parent.display().to_string())?;
        }
    }
    meta.set("main", false)?;
    meta.set("resolve", ln_engine::meta_resolve_function(ctx, url)?)?;
    Ok(())
}

/// How a read is classified (ADR-0011 §5.4.1).
///
/// `Source` is code the interpreter must load — CJS, ESM, builtins, the entry — and is exempt from
/// `fs.read` because the result is executed, not returned. `Data` is returned to the program (JSON
/// and other data modules) and requires the grant.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Class {
    Source,
    Data,
}

/// The only place the runtime reads a file outside an `Op`.
///
/// `Source` reads the path as given (the entry may legitimately be a symlink). `Data` resolves the
/// path first, checks `fs.read` against the resolved path, and opens *that* path with `O_NOFOLLOW`,
/// so what was checked is what is read.
pub(crate) fn read_class(
    path: &Path,
    class: Class,
    permit: &ln_io::Permit,
) -> Result<String, NodeError> {
    let target = match class {
        Class::Source => path.to_path_buf(),
        Class::Data => {
            let resolved = fs::canonicalize(path).map_err(|error| read_error(&error, path))?;
            permit.check(&Request::Path {
                capability: Capability::FsRead,
                resolved: &resolved,
            })?;
            resolved
        }
    };
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        if class == Class::Data {
            // The check above validated this exact resolved path; O_NOFOLLOW stops the final
            // component from becoming a symlink between the check and the open.
            options.custom_flags(libc::O_NOFOLLOW);
        }
    }
    let mut file = options
        .open(&target)
        .map_err(|error| read_error(&error, &target))?;
    let mut text = String::new();
    file.read_to_string(&mut text)
        .map_err(|error| read_error(&error, &target))?;
    Ok(text)
}

fn read_error(error: &std::io::Error, path: &Path) -> NodeError {
    match error.raw_os_error() {
        Some(errno) => NodeError::from_errno(errno, "open", Some(path)),
        // A non-UTF-8 module is Node's `EINVAL` reading, not an unknown OS failure.
        None => NodeError::new(
            "EINVAL",
            format!("EINVAL: invalid UTF-8, open '{}'", path.display()),
        ),
    }
}

fn read_source<'js>(
    ctx: &js::Ctx<'js>,
    path: &Path,
    class: Class,
    permit: &ln_io::Permit,
) -> js::Result<String> {
    read_class(path, class, permit).map_err(|error| throw_node_error_value(ctx, &error))
}

fn call_global<'js, A, R>(ctx: &js::Ctx<'js>, name: &str, args: A) -> js::Result<R>
where
    A: js::function::IntoArgs<'js>,
    R: js::FromJs<'js>,
{
    let function: js::Function = ctx.globals().get(name)?;
    function.call(args)
}

/// JSON.stringify a string, producing a JavaScript string literal with correct escaping.
fn js_string_literal(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".to_owned())
}

fn is_identifier(name: &str) -> bool {
    let mut chars = name.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() || first == '_' || first == '$' => {}
        _ => return false,
    }
    chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '$')
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The registry and the embedded sources must not drift: an entry in `BUILTINS` without an
    /// `include_str!` arm resolves as a builtin and then fails at load time.
    #[test]
    fn every_builtin_has_an_embedded_source() {
        for name in ln_modules::BUILTINS {
            // A build without a module's feature lists the name for the resolver's error
            // message but deliberately has no source for it.
            let gated = match *name {
                "sqlite" => !cfg!(feature = "node-sqlite"),
                "zlib" => !cfg!(feature = "node-zlib"),
                "crypto" => !cfg!(feature = "node-crypto"),
                "net" | "http" | "dns" => !cfg!(feature = "node-net"),
                "tls" | "https" => !cfg!(feature = "node-tls"),
                _ => false,
            };
            if gated {
                continue;
            }
            assert!(
                has_builtin(name),
                "BUILTINS lists {name} but modules::builtin_asset has no arm for it"
            );
        }
    }

    /// The `onde:` namespace has its own drift check: it is not in `BUILTINS`, so the loop above
    /// would not notice a missing source arm.
    #[test]
    fn onde_modules_have_an_embedded_source_when_enabled() {
        if cfg!(feature = "ffi") {
            assert!(
                has_builtin("onde:ffi"),
                "the ffi feature is on but modules::builtin_asset has no arm for onde:ffi"
            );
            assert_eq!(ln_modules::lookup_builtin("ffi"), None);
            assert_eq!(
                ln_modules::builtin::lookup_onde("onde:ffi"),
                Some("ffi"),
                "the resolver and the source arm must agree on the canonical name"
            );
        }
        assert!(has_builtin("onde:loop"));
        assert!(has_builtin("onde:lz4"));
        assert!(has_builtin("onde:plugin"));
        if cfg!(feature = "zstd") {
            assert!(
                has_builtin("onde:zstd"),
                "the zstd feature is on but modules::builtin_asset has no arm for onde:zstd"
            );
            assert_eq!(ln_modules::lookup_builtin("zstd"), None);
            assert_eq!(
                ln_modules::builtin::lookup_onde("onde:zstd"),
                Some("zstd"),
                "the resolver and the source arm must agree on the canonical name"
            );
        }
    }

    /// `internal/errors` is the shared JS error vocabulary: embedded and reachable from the
    /// virtual tree, but not part of the public builtin namespace.
    #[test]
    fn internal_errors_is_reachable_without_being_public() {
        assert!(has_builtin("internal/errors"));
        assert_eq!(ln_modules::lookup_builtin("internal/errors"), None);
    }

    #[test]
    fn internal_bytes_is_reachable_without_being_public() {
        assert!(has_builtin("internal/bytes"));
        assert_eq!(ln_modules::lookup_builtin("internal/bytes"), None);
    }

    #[test]
    fn disabled_message_names_the_module_and_feature() {
        let message = disabled_builtin_message("sqlite", "node-sqlite");
        assert!(message.contains("node:sqlite"));
        assert!(message.contains("`node-sqlite` feature"));
        assert!(message.contains("not enabled in this build"));
        assert!(message.contains("--features node-sqlite"));
        assert!(message.contains("--no-default-features"));
    }

    #[test]
    fn data_reads_are_gated_and_source_reads_are_not() {
        let dir = tempfile::tempdir().expect("tempdir");
        let data = dir.path().join("secret.json");
        std::fs::write(&data, "{}").expect("write");
        let source = dir.path().join("module.js");
        std::fs::write(&source, "module.exports = 1;").expect("write");

        let denied = ln_io::Permit::new(ln_perm::Policy::deny_all());
        let error = read_class(&data, Class::Data, &denied).expect_err("denied");
        assert_eq!(error.code, "ERR_ACCESS_DENIED");
        assert!(read_class(&source, Class::Source, &denied).is_ok());

        let allowed = ln_io::Permit::new(ln_perm::Policy::any());
        assert!(read_class(&data, Class::Data, &allowed).is_ok());

        // A missing file is ENOENT, not a denial: the check runs after resolution.
        let missing = dir.path().join("missing.json");
        let error = read_class(&missing, Class::Data, &denied).expect_err("missing");
        assert_eq!(error.code, "ENOENT");
    }

    #[test]
    fn internal_fs_is_reachable_without_being_public() {
        assert!(has_builtin("internal/fs"));
        assert_eq!(ln_modules::lookup_builtin("internal/fs"), None);
        assert_eq!(ln_modules::lookup_builtin("fs"), Some("fs"));
        assert_eq!(
            ln_modules::lookup_builtin("node:fs/promises"),
            Some("fs/promises")
        );
    }

    #[test]
    fn corrupt_huge_total_len_does_not_oom_on_compressed_payload() {
        // Build a valid minimal uncompressed image, then forge a compressed header with a huge
        // `total_len` and tiny LZ4 stream.
        let mut builder =
            ln_payload::Builder::new(&ln_engine::engine_stamp_parsed()).expect("builder");
        builder
            .push("entry.js", ln_payload::Kind::Source, b"export default 1;\n")
            .expect("push");
        builder.set_entry("entry.js").expect("entry");
        let mut raw = builder.build().expect("build");

        // Set FLAG_COMPRESSED | LZ4 (codec = 2 -> bits 0b101 = 5), and total_len = u32::MAX.
        let flags: u16 = ln_payload::FLAG_COMPRESSED | ((ln_payload::Codec::Lz4.id()) << 1);
        raw[10..12].copy_from_slice(&flags.to_le_bytes());
        raw[32..36].copy_from_slice(&u32::MAX.to_le_bytes());
        raw.truncate(ln_payload::HEADER_LEN + 8);

        let leaked: &'static [u8] = Box::leak(raw.into_boxed_slice());
        let runtime =
            ModuleRuntime::with_plugin_roots(".", Vec::new(), ln_io::Permit::unconfined());
        let err = runtime
            .set_payload(leaked)
            .expect_err("must reject huge total_len");
        assert!(matches!(err, PayloadFailure::Corrupt(_)));
    }

    #[test]
    fn lz4_decompression_clears_codec_flag_bits_and_handles_high_ratio() {
        let mut builder =
            ln_payload::Builder::new(&ln_engine::engine_stamp_parsed()).expect("builder");
        // Highly repetitive source (> 10x compression ratio) exercises progressive buffer growth.
        let repetitive = format!("// {}\nexport const x = 1;\n", "a".repeat(64 * 1024));
        builder
            .push("entry.js", ln_payload::Kind::Source, repetitive.as_bytes())
            .expect("push");
        builder.set_entry("entry.js").expect("entry");
        let image = builder.build().expect("build");
        let compressed = ln_payload::compress(&image, ln_payload::Codec::Lz4, |body| {
            Ok(lz4_flex::block::compress(body))
        })
        .expect("compress lz4");

        let leaked: &'static [u8] = Box::leak(compressed.into_boxed_slice());
        let runtime =
            ModuleRuntime::with_plugin_roots(".", Vec::new(), ln_io::Permit::unconfined());
        runtime.set_payload(leaked).expect("lz4 payload loads");
        let image = runtime.payload().expect("payload present");
        assert_eq!(
            image.payload.header().flags,
            0,
            "compressed and codec bits must all be cleared after decompression"
        );
    }
}
