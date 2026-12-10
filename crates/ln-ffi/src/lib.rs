//! FFI for onde's `onde:ffi`, engine-free.
//!
//! This crate owns everything that must be exactly right about the C ABI — `dlopen` handles,
//! `ffi_type` trees, struct layout, call frames, closures and `errno` — and nothing about
//! JavaScript. The host (`crates/ln-runtime/src/host/ffi.rs`) converts values; `js/lib/ffi.js`
//! owns the public API and the inference rules. Keeping the split there is what makes the unsafe
//! part testable without an engine (`cargo test -p ln-ffi`).
//!
//! # The three unsafe claims
//!
//! 1. **A symbol address is valid while its [`Library`] is alive.** The host never calls a closed
//!    handle; `js/lib/ffi.js` throws `ERR_FFI_CLOSED` first.
//! 2. **An argument buffer is at least `sizeof(type)` and correctly aligned.** [`call::invoke`]
//!    owns the arena and computes both from the registered [`TypeTable`] entry.
//! 3. **A callback's `user_data` outlives the trampoline.** [`closure::Closure`] boxes it and
//!    frees it only on `close()`, after which C must not call the pointer again.
//!
//! Layout is not an unsafe claim: it is libffi's `ffi_get_struct_offsets` answer for the target
//! ABI, checked against a compiled C oracle on both CI platforms.

// The supported platform set is a compile-time fact here, not a documentation claim. A build for
// an untested OS or ABI mapping stops with a clear message instead of guessing.
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
compile_error!("ln-ffi currently supports macOS and Linux; see docs/ffi-plan.md §13");

mod call;
mod closure;
mod errno;
mod error;
mod library;
mod raw;
mod types;

pub use call::{contains_inline_array, encode_return, invoke, prepare, Plan};
pub use closure::Closure;
pub use errno::{last_errno, set_errno};
pub use error::{Error, Result};
pub use library::{Declaration, Library, MAX_PLANS_PER_SYMBOL};
pub use types::{read_in, write_in, AbiClass, Type, TypeEntry, TypeTable, Value};

/// `sizeof` and `_Alignof` for a registered type, for `typeInfo`.
pub fn type_info(entry: &TypeEntry) -> (usize, usize) {
    (entry.bytes, entry.align)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn int(bits: u16, signed: bool) -> Type {
        Type::Int { bits, signed }
    }

    #[test]
    fn scalar_sizes_are_the_lp64_ones() {
        let table = TypeTable::new();
        let i32_id = table.register(int(32, true)).unwrap();
        let i64_id = table.register(int(64, true)).unwrap();
        let f64_id = table.register(Type::F64).unwrap();
        let ptr_id = table.register(Type::Pointer(None)).unwrap();
        assert_eq!(table.get(i32_id).unwrap().bytes, 4);
        assert_eq!(table.get(i64_id).unwrap().bytes, 8);
        assert_eq!(table.get(f64_id).unwrap().bytes, 8);
        assert_eq!(
            table.get(ptr_id).unwrap().bytes,
            std::mem::size_of::<usize>()
        );
        assert_eq!(
            table.get(ptr_id).unwrap().align,
            std::mem::align_of::<usize>()
        );
    }

    #[test]
    fn struct_layout_asks_libffi() {
        let table = TypeTable::new();
        let u8_id = table.register(int(8, false)).unwrap();
        let i32_id = table.register(int(32, true)).unwrap();
        let f64_id = table.register(Type::F64).unwrap();
        let ptr_id = table.register(Type::Pointer(None)).unwrap();

        // char, int32, double, void*
        let struct_id = table
            .define_struct(&[u8_id, i32_id, f64_id, ptr_id])
            .unwrap();
        let entry = table.get(struct_id).unwrap();
        // The exact offsets are the C oracle's job; these are the LP64 invariants every target
        // in scope shares, and they catch a transposed offset array.
        assert_eq!(entry.offsets[0], 0);
        assert!(entry.offsets[1] >= 4);
        assert!(entry.offsets[2] >= 8);
        assert_eq!(entry.offsets[2] % 8, 0);
        assert!(entry.bytes >= 24);
        assert_eq!(entry.align, 8);
    }

    #[test]
    fn inline_array_is_a_repeated_struct() {
        let table = TypeTable::new();
        let u8_id = table.register(int(8, false)).unwrap();
        let array_id = table
            .register(Type::Array {
                of: u8_id,
                count: 8,
            })
            .unwrap();
        let entry = table.get(array_id).unwrap();
        assert_eq!(entry.bytes, 8);
        assert_eq!(entry.align, 1);
        assert_eq!(entry.offsets, vec![0, 1, 2, 3, 4, 5, 6, 7]);
    }

    #[test]
    fn identical_scalar_types_are_interned() {
        let table = TypeTable::new();
        let a = table.register(int(32, true)).unwrap();
        let b = table.register(int(32, true)).unwrap();
        assert_eq!(a, b);
    }

    #[test]
    fn plans_refuse_arrays_by_value() {
        let table = TypeTable::new();
        let u8_id = table.register(int(8, false)).unwrap();
        let array_id = table
            .register(Type::Array {
                of: u8_id,
                count: 4,
            })
            .unwrap();
        let error = prepare(&table, &[array_id], 0, None).err().unwrap();
        assert_eq!(error.code, "ERR_FFI_UNSUPPORTED_LAYOUT");

        // The same array as a struct field is a legal layout, but passing the struct by value is
        // refused for the reason in the plan: libffi's array emulation is documented for struct
        // members, not for arguments.
        let struct_id = table.define_struct(&[array_id]).unwrap();
        let error = prepare(&table, &[struct_id], 0, None).err().unwrap();
        assert_eq!(error.code, "ERR_FFI_UNSUPPORTED_LAYOUT");
    }

    #[test]
    fn abi_class_refinement_matches_the_table() {
        assert!(AbiClass::Pointer.refines(AbiClass::Pointer));
        assert!(AbiClass::Int(8).refines(AbiClass::Int(8)));
        assert!(!AbiClass::Int(64).refines(AbiClass::Int(32)));
        assert!(!AbiClass::Int(32).refines(AbiClass::Pointer));
        assert!(!AbiClass::F32.refines(AbiClass::F64));
        assert!(AbiClass::Void.refines(AbiClass::Void));
    }

    #[test]
    fn encode_return_widens_narrow_integers_to_ffi_arg_and_ffi_sarg() {
        let table = TypeTable::new();
        let cases: &[(u16, bool, Value, usize)] = &[
            (8, true, Value::Int(-1), (-1isize) as usize),
            (8, false, Value::UInt(0xff), 0xffusize),
            (16, true, Value::Int(-2), (-2isize) as usize),
            (16, false, Value::UInt(0x1234), 0x1234usize),
            (32, true, Value::Int(-3), (-3isize) as usize),
            (32, false, Value::UInt(0x89ab_cdef), 0x89ab_cdefusize),
        ];
        for (bits, signed, value, expected) in cases {
            let id = table.register(int(*bits, *signed)).unwrap();
            let entry = table.get(id).unwrap();
            let mut slot: usize = 0x5555_5555_5555_5555usize;
            unsafe {
                encode_return(&table, &entry, (&mut slot as *mut usize) as usize, value).unwrap();
            }
            assert_eq!(
                slot, *expected,
                "bits={bits} signed={signed} expected {expected:#x}, got {slot:#x}"
            );
        }
    }

    #[test]
    fn closure_narrow_integer_returns_round_trip_through_libffi() {
        let table = std::rc::Rc::new(TypeTable::new());
        let i8_id = table.register(int(8, true)).unwrap();
        let u8_id = table.register(int(8, false)).unwrap();
        let i16_id = table.register(int(16, true)).unwrap();
        let u16_id = table.register(int(16, false)).unwrap();
        let i32_id = table.register(int(32, true)).unwrap();
        let u32_id = table.register(int(32, false)).unwrap();

        let cases: &[(u32, Value)] = &[
            (i8_id, Value::Int(-42)),
            (u8_id, Value::Int(250)),
            (i16_id, Value::Int(-1000)),
            (u16_id, Value::Int(65000)),
            (i32_id, Value::Int(-123456)),
            (u32_id, Value::Int(0xffff_fffe_u32 as i64)),
        ];
        for (ret_id, expected) in cases {
            let value = expected.clone();
            let closure = Closure::new(
                table.clone(),
                &[],
                *ret_id,
                Box::new(move |_| value.clone()),
            )
            .unwrap();
            let plan = prepare(&table, &[], *ret_id, None).unwrap();
            let (got, _) = invoke(&plan, &table, closure.address(), &[]).unwrap();
            assert_eq!(got, *expected);
        }
    }

    #[test]
    fn closure_supports_reentrant_invocation_without_aliasing() {
        use std::cell::Cell;
        use std::rc::Rc;

        let table = Rc::new(TypeTable::new());
        let i32_id = table.register(int(32, true)).unwrap();
        let addr_cell = Rc::new(Cell::new(0usize));
        let addr_for_cb = addr_cell.clone();

        let closure = Closure::new(
            table.clone(),
            &[i32_id],
            i32_id,
            Box::new(move |args| {
                let n = match args[0] {
                    Value::Int(v) => v as i32,
                    _ => 0,
                };
                if n <= 1 {
                    return Value::Int(1);
                }
                let f: extern "C" fn(i32) -> i32 =
                    unsafe { std::mem::transmute(addr_for_cb.get()) };
                Value::Int((n * f(n - 1)) as i64)
            }),
        )
        .unwrap();
        addr_cell.set(closure.address());

        let plan = prepare(&table, &[i32_id], i32_id, None).unwrap();
        let (got, _) = invoke(&plan, &table, closure.address(), &[Value::Int(5)]).unwrap();
        assert_eq!(got, Value::Int(120));
    }

    #[test]
    fn read_in_and_write_in_reject_null_address_for_scalars_structs_and_arrays() {
        let table = TypeTable::new();
        let i32_id = table.register(int(32, true)).unwrap();
        let arr_id = table
            .register(Type::Array {
                of: i32_id,
                count: 2,
            })
            .unwrap();
        let struct_id = table.define_struct(&[i32_id, i32_id]).unwrap();

        for id in [i32_id, arr_id, struct_id] {
            let entry = table.get(id).unwrap();
            let err = unsafe { read_in(&table, &entry, 0) }.unwrap_err();
            assert_eq!(err.code, "ERR_FFI_INVALID_ADDRESS");
        }

        let i32_entry = table.get(i32_id).unwrap();
        let err = unsafe { write_in(&table, &i32_entry, 0, &Value::Int(1)) }.unwrap_err();
        assert_eq!(err.code, "ERR_FFI_INVALID_ADDRESS");

        let struct_entry = table.get(struct_id).unwrap();
        let err = unsafe {
            write_in(
                &table,
                &struct_entry,
                0,
                &Value::Struct(vec![Value::Int(1), Value::Int(2)]),
            )
        }
        .unwrap_err();
        assert_eq!(err.code, "ERR_FFI_INVALID_ADDRESS");
    }
}
