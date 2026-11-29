//! The Embedded Seek Index, ESI v1 (decision 0065): where a seekable Deflate entry can be decoded from.
//!
//! A seekable entry is an ordinary ZIP method-8 entry whose single raw Deflate stream was written with a
//! `Z_FULL_FLUSH` after every `2^interval_log2` bytes of input, except after the last. A full flush ends the
//! current block, emits an empty stored block (so the next block starts on a byte boundary) and empties the
//! compressor's dictionary (so nothing after it refers to anything before it). Restart point *k* (1 ≤ k ≤ count) is
//! therefore at uncompressed offset `k · 2^interval_log2`, and decoding can start at its compressed offset with an
//! empty window. The index only records those compressed offsets.
//!
//! The record lives in the entry's **central directory** extra field, ID `0x4345` ("EC"), so that it is written at
//! the end, when the offsets are known, and every ZIP reader that does not know it skips it. Its payload:
//!
//! | Offset | Size | Field |
//! |---|---|---|
//! | 0 | 4 | `"ESI"` and the version byte `0x01` |
//! | 4 | 1 | flags: bit 0 = dictionary-free restart points (must be set); no other bit is defined in v1 |
//! | 5 | 1 | `interval_log2`, 16 to 30 |
//! | 6 | 4 | `count` (u32 LE) = `max(0, ceil(usize / 2^interval_log2) − 1)` |
//! | 10 | 8 | the entry's compressed size (u64 LE) |
//! | 18 | 4 | the entry's CRC-32 (u32 LE) |
//! | 22 | … | `count` unsigned LEB128 deltas: offset *k* = sum of the first *k*; each ≥ 1, each offset < csize |
//! | end − 4 | 4 | CRC-32 of every payload byte before it |
//!
//! The index is advisory. It is never a source of truth for the entry's size, method, CRC or identity: it must agree
//! with the central record, and a reader that rejects it reads the entry as any other Deflate entry. Its checksum
//! only shows that the record is intact, not that the stream is what it says.

/// The extra field ID: "EC" in little-endian order.
pub const ESI_EXTRA_ID: u16 = 0x4345;
/// `"ESI"` followed by the version.
pub const ESI_V1_MAGIC: [u8; 4] = *b"ESI\x01";
/// Restart points are full flushes: each one decodes without a preset dictionary.
pub const ESI_FLAG_DICTIONARY_FREE: u8 = 0x01;
pub const MIN_INTERVAL_LOG2: u8 = 16;
pub const MAX_INTERVAL_LOG2: u8 = 30;
/// 4 MiB: the assessment's measured overhead is −0.08 % to +0.02 % on the real fixtures.
pub const DEFAULT_INTERVAL_LOG2: u8 = 22;
/// Fixed fields (22 bytes) and the trailing checksum (4).
pub const ESI_FIXED_BYTES: usize = 26;
/// A central record's extra field is at most 65,535 bytes in all. The writer adds no record but ZIP64 (at most 4 + 24
/// bytes) and this one (4 bytes of header), so this is the largest payload that always fits.
pub const ESI_MAX_PAYLOAD_BYTES: usize = 65_535 - 28 - 4;
/// The longest LEB128 delta a reader accepts: 7 groups, 49 bits.
const MAX_VARINT_BYTES: usize = 7;

/// The most compressed bytes one segment of `interval` uncompressed bytes may take: an incompressible input in stored
/// blocks costs 5 bytes per 65,535, and a flush or block switch a few more. The bound is deliberately generous (0.1 %
/// and 64 KiB) so that any conforming encoder fits; a reader refuses a segment beyond it.
pub fn max_compressed_segment_bytes(interval: u64) -> u64 {
    interval + interval / 1024 + 65_536
}

fn varint_len(mut value: u64) -> usize {
    let mut length = 1;
    while value >= 0x80 {
        value >>= 7;
        length += 1;
    }
    length
}

/// The number of restart points of an entry of `size` bytes at `2^interval_log2`.
pub fn restart_count(size: u64, interval_log2: u8) -> u64 {
    let interval = 1u64 << interval_log2;
    size.div_ceil(interval).saturating_sub(1)
}

/// The largest payload an index of an entry of `size` bytes at `2^interval_log2` can need, whatever the data.
pub fn payload_upper_bound(size: u64, interval_log2: u8) -> u64 {
    let interval = 1u64 << interval_log2;
    let per_point = varint_len(max_compressed_segment_bytes(interval)) as u64;
    ESI_FIXED_BYTES as u64 + restart_count(size, interval_log2).saturating_mul(per_point)
}

/// The restart interval for a Deflate entry of `size` bytes, or `None` when it gets no restart points: below one
/// default interval (it would have no point but the start), or so large that no interval up to 1 GiB fits the extra
/// field. An interval is chosen before compressing, from the size alone, as the smallest power of two from 4 MiB up
/// whose worst-case index fits: the index is never truncated, and is never found too large afterwards.
pub fn interval_for(size: u64) -> Option<u8> {
    if size < 1u64 << DEFAULT_INTERVAL_LOG2 {
        return None;
    }
    (DEFAULT_INTERVAL_LOG2..=MAX_INTERVAL_LOG2)
        .find(|&log2| payload_upper_bound(size, log2) <= ESI_MAX_PAYLOAD_BYTES as u64)
}

/// The payload of an ESI v1 record. `points` are the compressed offsets of restart points 1 to count.
pub fn encode(interval_log2: u8, compressed_size: u64, crc32: u32, points: &[u64]) -> Vec<u8> {
    let mut payload = Vec::with_capacity(ESI_FIXED_BYTES + points.len() * 4);
    payload.extend_from_slice(&ESI_V1_MAGIC);
    payload.push(ESI_FLAG_DICTIONARY_FREE);
    payload.push(interval_log2);
    payload.extend_from_slice(&(points.len() as u32).to_le_bytes());
    payload.extend_from_slice(&compressed_size.to_le_bytes());
    payload.extend_from_slice(&crc32.to_le_bytes());
    let mut previous = 0u64;
    for &point in points {
        let mut delta = point - previous;
        previous = point;
        loop {
            let byte = (delta & 0x7f) as u8;
            delta >>= 7;
            if delta == 0 {
                payload.push(byte);
                break;
            }
            payload.push(byte | 0x80);
        }
    }
    let check = crc32fast_hash(&payload);
    payload.extend_from_slice(&check.to_le_bytes());
    payload
}

/// What an ESI record says, once it has been checked against its entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeekIndex {
    pub interval_log2: u8,
    /// Compressed offsets of restart points 1 to count.
    pub points: Vec<u64>,
}

/// Why a record cannot be used. None of these makes the entry itself unreadable.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EsiProblem {
    /// Another version: optional metadata this reader does not know.
    Unsupported(&'static str),
    /// A v1 record that is damaged or does not describe this entry.
    Malformed(&'static str),
}

/// Checks a v1 payload against the entry the central directory describes, rule by rule.
pub fn validate(
    payload: &[u8],
    compressed_size: u64,
    uncompressed_size: u64,
    crc32: u32,
) -> Result<SeekIndex, EsiProblem> {
    use EsiProblem::{Malformed, Unsupported};
    if payload.len() < 4 || payload[..3] != ESI_V1_MAGIC[..3] {
        return Err(Malformed("not a seek index"));
    }
    if payload[3] != ESI_V1_MAGIC[3] {
        return Err(Unsupported("another version"));
    }
    if payload.len() < ESI_FIXED_BYTES {
        return Err(Malformed("truncated"));
    }
    let body = &payload[..payload.len() - 4];
    let stored = u32::from_le_bytes(payload[payload.len() - 4..].try_into().expect("4 bytes"));
    if crc32fast_hash(body) != stored {
        return Err(Malformed("checksum"));
    }
    let flags = payload[4];
    if flags & ESI_FLAG_DICTIONARY_FREE == 0 {
        return Err(Unsupported("restart points need a dictionary"));
    }
    if flags & !ESI_FLAG_DICTIONARY_FREE != 0 {
        return Err(Unsupported("unknown flags"));
    }
    let interval_log2 = payload[5];
    if !(MIN_INTERVAL_LOG2..=MAX_INTERVAL_LOG2).contains(&interval_log2) {
        return Err(Malformed("interval out of range"));
    }
    let count = u64::from(u32::from_le_bytes(
        payload[6..10].try_into().expect("4 bytes"),
    ));
    let csize = u64::from_le_bytes(payload[10..18].try_into().expect("8 bytes"));
    let crc = u32::from_le_bytes(payload[18..22].try_into().expect("4 bytes"));
    if csize != compressed_size || crc != crc32 {
        return Err(Malformed("describes another entry"));
    }
    if count != restart_count(uncompressed_size, interval_log2) {
        return Err(Malformed("restart point count"));
    }
    // Each delta takes at least one byte: a count the payload cannot hold is refused before anything is allocated.
    if count > (body.len() - 22) as u64 {
        return Err(Malformed("truncated"));
    }
    let interval = 1u64 << interval_log2;
    let max_segment = max_compressed_segment_bytes(interval);
    let mut points = Vec::with_capacity(count as usize);
    let mut at = 22;
    let mut previous = 0u64;
    for _ in 0..count {
        let mut delta = 0u64;
        let mut shift = 0;
        let mut length = 0;
        loop {
            if at >= body.len() {
                return Err(Malformed("truncated"));
            }
            let byte = body[at];
            at += 1;
            length += 1;
            if length > MAX_VARINT_BYTES {
                return Err(Malformed("delta too long"));
            }
            delta |= u64::from(byte & 0x7f) << shift;
            shift += 7;
            if byte & 0x80 == 0 {
                if byte == 0 && length > 1 {
                    return Err(Malformed("delta not minimal"));
                }
                break;
            }
        }
        if delta == 0 {
            return Err(Malformed("offsets not increasing"));
        }
        if delta > max_segment {
            return Err(Malformed("segment too large"));
        }
        let offset = previous
            .checked_add(delta)
            .ok_or(Malformed("offset overflow"))?;
        if offset >= compressed_size {
            return Err(Malformed("offset beyond the entry"));
        }
        points.push(offset);
        previous = offset;
    }
    if at != body.len() {
        return Err(Malformed("trailing bytes"));
    }
    if compressed_size - previous > max_segment {
        return Err(Malformed("segment too large"));
    }
    Ok(SeekIndex {
        interval_log2,
        points,
    })
}

/// The ESI record among a central extra field's records: `Ok(None)` when there is none, an error when there are several
/// (which one is meant cannot be decided) or the field is not well formed.
pub fn find_in_extra(extra: &[u8]) -> Result<Option<&[u8]>, EsiProblem> {
    let mut found = None;
    let mut at = 0;
    while at + 4 <= extra.len() {
        let id = u16::from_le_bytes([extra[at], extra[at + 1]]);
        let size = usize::from(u16::from_le_bytes([extra[at + 2], extra[at + 3]]));
        let end = at + 4 + size;
        if end > extra.len() {
            return Err(EsiProblem::Malformed("extra field truncated"));
        }
        if id == ESI_EXTRA_ID {
            if found.is_some() {
                return Err(EsiProblem::Malformed("more than one seek index"));
            }
            found = Some(&extra[at + 4..end]);
        }
        at = end;
    }
    Ok(found)
}

/// The whole extra-field record (ID, size and payload) for a payload that fits.
pub fn extra_record(payload: &[u8]) -> Option<Vec<u8>> {
    if payload.len() > ESI_MAX_PAYLOAD_BYTES {
        return None;
    }
    let mut record = Vec::with_capacity(4 + payload.len());
    record.extend_from_slice(&ESI_EXTRA_ID.to_le_bytes());
    record.extend_from_slice(&(payload.len() as u16).to_le_bytes());
    record.extend_from_slice(payload);
    Some(record)
}

fn crc32fast_hash(bytes: &[u8]) -> u32 {
    let mut hasher = flate2::Crc::new();
    hasher.update(bytes);
    hasher.sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1024 * 1024;

    /// The same vector the API's `disk-seekable.test.ts` checks its encoder against, computed independently.
    #[test]
    fn encodes_the_shared_vector() {
        let payload = encode(22, 4_100_000, 0xdead_beef, &[1000, 2500, 2501, 4_000_000]);
        assert_eq!(
            crate::packaging::hex(&payload),
            "45534901011604000000a08f3e0000000000efbeaddee807dc0b01bbfef301478c7e34"
        );
    }

    #[test]
    fn round_trips_and_checks_every_field() {
        let points = [1_000, 2_500, 2_501, 4_000_000];
        let size = 5 * 4 * MIB - 1;
        let payload = encode(22, 4_100_000, 0xdead_beef, &points);
        let index = validate(&payload, 4_100_000, size, 0xdead_beef).unwrap();
        assert_eq!(index.points, points);
        assert_eq!(index.interval_log2, 22);
        assert_eq!(
            validate(&payload, 4_100_001, size, 0xdead_beef),
            Err(EsiProblem::Malformed("describes another entry"))
        );
        assert_eq!(
            validate(&payload, 4_100_000, size, 1),
            Err(EsiProblem::Malformed("describes another entry"))
        );
        assert_eq!(
            validate(&payload, 4_100_000, size + 2, 0xdead_beef),
            Err(EsiProblem::Malformed("restart point count"))
        );
    }

    #[test]
    fn counts_have_no_trailing_empty_segment() {
        assert_eq!(restart_count(4 * MIB, 22), 0);
        assert_eq!(restart_count(4 * MIB + 1, 22), 1);
        assert_eq!(restart_count(8 * MIB, 22), 1);
        assert_eq!(restart_count(0, 22), 0);
    }

    #[test]
    fn refuses_damaged_records() {
        let payload = encode(22, 1_000, 7, &[]);
        let mut wrong = payload.clone();
        wrong[5] ^= 1;
        assert_eq!(
            validate(&wrong, 1_000, 4 * MIB, 7),
            Err(EsiProblem::Malformed("checksum"))
        );
        let mut version = payload.clone();
        version[3] = 2;
        assert!(matches!(
            validate(&version, 1_000, 4 * MIB, 7),
            Err(EsiProblem::Unsupported(_))
        ));
        assert!(validate(&payload[..10], 1_000, 4 * MIB, 7).is_err());
        let beyond = encode(22, 1_000, 7, &[1_000]);
        assert_eq!(
            validate(&beyond, 1_000, 8 * MIB, 7),
            Err(EsiProblem::Malformed("offset beyond the entry"))
        );
    }

    #[test]
    fn chooses_an_interval_whose_worst_case_fits() {
        assert_eq!(interval_for(4 * MIB - 1), None);
        assert_eq!(interval_for(4 * MIB), Some(22));
        // 4 bytes a point at 4 MiB: 16,369 points, 16,370 segments.
        let limit_4 = 16_370 * 4 * MIB;
        assert_eq!(interval_for(limit_4), Some(22));
        assert_eq!(interval_for(limit_4 + 1), Some(23));
        assert!(payload_upper_bound(limit_4, 22) <= ESI_MAX_PAYLOAD_BYTES as u64);
        assert!(payload_upper_bound(limit_4 + 1, 22) > ESI_MAX_PAYLOAD_BYTES as u64);
        // Beyond what 1 GiB segments can index (about 16 TiB with 5-byte deltas), there is no index.
        assert_eq!(interval_for(u64::MAX / 2), None);
    }

    #[test]
    fn finds_one_record_and_refuses_two() {
        let record = extra_record(&encode(22, 10, 1, &[])).unwrap();
        let mut extra = vec![0x99, 0x99, 2, 0, 1, 2];
        extra.extend_from_slice(&record);
        assert!(find_in_extra(&extra).unwrap().is_some());
        extra.extend_from_slice(&record);
        assert!(find_in_extra(&extra).is_err());
        assert_eq!(find_in_extra(&[]).unwrap(), None);
    }
}
