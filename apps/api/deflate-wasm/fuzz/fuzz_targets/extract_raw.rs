//! Robustness fuzzing of the engine's extract ABI and state machine (M3): arbitrary priming bits and values,
//! arbitrary windows, arbitrary input and output sizes, and calls in any order. Nothing may panic, abort, loop forever
//! or touch memory it should not (AddressSanitizer); every status is one the ABI defines, and no call reports more
//! consumed or produced than it was given room for.
#![no_main]

use libfuzzer_sys::fuzz_target;

#[path = "../../src/lib.rs"]
#[allow(dead_code)]
mod engine;

const STATUSES: [i32; 9] = [0, 1, 2, -1, -2, -3, -4, -5, -6];

fuzz_target!(|data: &[u8]| {
    if data.len() < 8 {
        return;
    }
    let bits = (data[0] % 9) as u32; // 8 is out of range on purpose
    let value = data[1] as u32;
    let dict_len = (u16::from_le_bytes([data[2], data[3]]) as usize).min(data.len() - 8);
    let ops = data[4];
    let capacity = 1 + u16::from_le_bytes([data[5], data[6]]) as usize % 70_000;
    let dict = &data[8..8 + dict_len];
    let input = &data[8 + dict_len..];

    // A call out of order is refused, never acted on.
    let mut info = [0u64; 9];
    if ops & 1 != 0 {
        // SAFETY: valid pointers.
        let rc = unsafe { engine::dz_extract_run(input.as_ptr(), input.len() as u32, info.as_mut_ptr().cast(), 0) };
        assert!(rc == -4 || STATUSES.contains(&rc));
    }
    // SAFETY: valid slice.
    let rc = unsafe { engine::dz_extract_begin(bits, value, dict.as_ptr(), dict.len() as u32) };
    assert!(STATUSES.contains(&rc), "begin: {rc}");
    if rc != 0 {
        assert!(bits > 7 || value >> bits != 0 || dict.len() > 32 * 1024 || rc == -5, "begin refused: {rc}");
        engine::dz_end();
        return;
    }
    let mut output = vec![0u8; capacity];
    let mut at = 0usize;
    for round in 0..256 {
        let step = if ops & 2 != 0 { 1 + (round * 7919) % 3000 } else { input.len() };
        let slice = &input[at.min(input.len())..(at + step).min(input.len())];
        // SAFETY: valid input slice and output buffer of `capacity` bytes.
        let rc = unsafe {
            engine::dz_extract_run(slice.as_ptr(), slice.len() as u32, output.as_mut_ptr(), capacity as u32)
        };
        assert!(STATUSES.contains(&rc), "run: {rc}");
        let mut info = [0u64; 4];
        // SAFETY: 4 aligned u64 values.
        assert_eq!(unsafe { engine::dz_extract_info(info.as_mut_ptr()) }, 0);
        assert!(info[0] <= slice.len() as u64, "consumed {} of {}", info[0], slice.len());
        assert!(info[1] <= capacity as u64, "produced {} into {}", info[1], capacity);
        assert!(info[3] >= info[1] && info[2] >= info[0]);
        at += info[0] as usize;
        if rc != 0 || (info[0] == 0 && info[1] == 0 && at >= input.len()) {
            break;
        }
    }
    if ops & 4 != 0 {
        // A build call while extracting is refused.
        // SAFETY: valid pointers.
        assert_eq!(unsafe { engine::dz_build_feed(input.as_ptr(), 0) }, -4);
        assert_eq!(unsafe { engine::dz_build_info(info.as_mut_ptr()) }, -4);
    }
    engine::dz_end();
    // After the end, everything is refused until a new begin.
    assert_eq!(unsafe { engine::dz_extract_info([0u64; 4].as_mut_ptr()) }, -4);
});
