// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * A zip writer, for a jobset destination of type `archive`.
 *
 * Upstream's archive handler wraps wxWidgets' zip stream. `common/` has no
 * compressor and the engine has no wxWidgets, so the handler takes a zip
 * function (`common/jobs/jobs_output.ts`) and this is the engine's: the ZIP
 * container is written here and the compression is Node's own
 * `zlib.deflateRawSync`, which is the same DEFLATE every zip reader implements.
 *
 * Deliberately small: one entry per file, no directories of their own (a zip
 * reader derives them from the paths), no encryption, no zip64. A fabrication
 * set is megabytes, not gigabytes, and a jobset that needed 4 GB entries would
 * be the first thing to fail loudly rather than silently.
 *
 * The timestamps come from a `Date` the caller passes, so a test can pin them
 * and two runs of the same jobset produce byte-identical archives.
 */
import { crc32, deflateRawSync } from 'node:zlib';

/** One file to put in the archive. */
export interface ZipEntry {
  /** The path inside the archive, with `/` separators. */
  path: string;
  bytes: Uint8Array;
}

/** MS-DOS date and time, which is what a zip header carries. */
function dosDateTime(aWhen: Date): { time: number; date: number } {
  const time =
    (aWhen.getHours() << 11) | (aWhen.getMinutes() << 5) | Math.floor(aWhen.getSeconds() / 2);
  const date =
    ((aWhen.getFullYear() - 1980) << 9) | ((aWhen.getMonth() + 1) << 5) | aWhen.getDate();
  return { time, date };
}

function writeU16(aOut: number[], aValue: number): void {
  aOut.push(aValue & 0xff, (aValue >>> 8) & 0xff);
}

function writeU32(aOut: number[], aValue: number): void {
  aOut.push(aValue & 0xff, (aValue >>> 8) & 0xff, (aValue >>> 16) & 0xff, (aValue >>> 24) & 0xff);
}

/**
 * Build a zip of `aEntries`.
 *
 * Every entry is DEFLATE-compressed unless that makes it bigger, in which case
 * it is stored — the same choice a zip writer makes when a file is already
 * compressed, and the reason a set of Gerbers is not inflated by 10 %.
 */
export function createZip(aEntries: readonly ZipEntry[], aWhen: Date = new Date()): Uint8Array {
  const { time, date } = dosDateTime(aWhen);
  const encoder = new TextEncoder();
  const out: number[] = [];
  const central: number[] = [];

  for (const entry of aEntries) {
    const name = encoder.encode(entry.path.replace(/\\/g, '/'));
    const raw = entry.bytes;
    const deflated = deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const data = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw) >>> 0;
    const offset = out.length;

    writeU32(out, 0x04034b50); // local file header
    writeU16(out, 20); // version needed
    writeU16(out, 0); // flags
    writeU16(out, method);
    writeU16(out, time);
    writeU16(out, date);
    writeU32(out, crc);
    writeU32(out, data.length);
    writeU32(out, raw.length);
    writeU16(out, name.length);
    writeU16(out, 0); // extra field length
    out.push(...name);
    out.push(...data);

    writeU32(central, 0x02014b50); // central directory header
    writeU16(central, 20); // version made by
    writeU16(central, 20); // version needed
    writeU16(central, 0); // flags
    writeU16(central, method);
    writeU16(central, time);
    writeU16(central, date);
    writeU32(central, crc);
    writeU32(central, data.length);
    writeU32(central, raw.length);
    writeU16(central, name.length);
    writeU16(central, 0); // extra
    writeU16(central, 0); // comment
    writeU16(central, 0); // disk number
    writeU16(central, 0); // internal attributes
    writeU32(central, 0); // external attributes
    writeU32(central, offset);
    central.push(...name);
  }

  const centralOffset = out.length;
  out.push(...central);

  writeU32(out, 0x06054b50); // end of central directory
  writeU16(out, 0); // this disk
  writeU16(out, 0); // disk with the directory
  writeU16(out, aEntries.length);
  writeU16(out, aEntries.length);
  writeU32(out, central.length);
  writeU32(out, centralOffset);
  writeU16(out, 0); // comment length

  return Uint8Array.from(out);
}

/** The zip function `JOBS_OUTPUT_ARCHIVE` expects. */
export function zipOutputs(aFiles: readonly { path: string; bytes?: Uint8Array }[]): Uint8Array {
  return createZip(
    aFiles.map((file) => ({ path: file.path, bytes: file.bytes ?? new Uint8Array(0) })),
  );
}
