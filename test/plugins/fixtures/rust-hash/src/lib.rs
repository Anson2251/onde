#![allow(clippy::missing_safety_doc)]

/// 64-bit FNV-1a hash of a byte slice, exported with the C ABI for the Rust `cdylib` plugin fixture.
#[no_mangle]
pub unsafe extern "C" fn rust_fnv1a(ptr: *const u8, len: usize) -> u64 {
    if ptr.is_null() || len == 0 {
        return 0xcbf2_9ce4_8422_2325;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in slice {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}
