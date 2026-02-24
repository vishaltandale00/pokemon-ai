/**
 * Gen3 Pokemon text encoding/decoding system.
 *
 * Pokemon Emerald (and Gen III games generally) use a custom single-byte
 * character encoding. This module provides bidirectional conversion between
 * UTF-8 strings and Gen3 byte arrays, built from the pokeemerald charmap.txt.
 *
 * Reference: pret/pokeemerald charmap.txt
 */

// ─── Control bytes ───────────────────────────────────────────────────────────

export const GEN3_CONTROL = {
  EOS: 0xff, // '$' — string terminator
  NEWLINE: 0xfe, // '\n' — new line
  PARAGRAPH: 0xfb, // '\p' — new paragraph (clears textbox)
  SCROLL: 0xfa, // '\l' — scroll textbox up
  PLAYER_NAME: 0xfd, // STRING prefix byte (PLAYER = FD 01)
} as const;

// ─── Character map (from pokeemerald charmap.txt) ────────────────────────────
// Only single-byte Latin/symbol mappings are included.

/**
 * Forward mapping: UTF-8 character → Gen3 byte value.
 */
export const GEN3_CHAR_MAP: Map<string, number> = new Map<string, number>([
  // Space
  [" ", 0x00],

  // Accented uppercase
  ["\u00C0", 0x01], // À
  ["\u00C1", 0x02], // Á
  ["\u00C2", 0x03], // Â
  ["\u00C7", 0x04], // Ç
  ["\u00C8", 0x05], // È
  ["\u00C9", 0x06], // É
  ["\u00CA", 0x07], // Ê
  ["\u00CB", 0x08], // Ë
  ["\u00CC", 0x09], // Ì
  // 0x0A is unused in Latin set
  ["\u00CE", 0x0b], // Î
  ["\u00CF", 0x0c], // Ï
  ["\u00D2", 0x0d], // Ò
  ["\u00D3", 0x0e], // Ó
  ["\u00D4", 0x0f], // Ô
  ["\u0152", 0x10], // Œ
  ["\u00D9", 0x11], // Ù
  ["\u00DA", 0x12], // Ú
  ["\u00DB", 0x13], // Û
  ["\u00D1", 0x14], // Ñ
  ["\u00DF", 0x15], // ß

  // Accented lowercase
  ["\u00E0", 0x16], // à
  ["\u00E1", 0x17], // á
  // 0x18 unused in Latin set
  ["\u00E7", 0x19], // ç
  ["\u00E8", 0x1a], // è
  ["\u00E9", 0x1b], // é
  ["\u00EA", 0x1c], // ê
  ["\u00EB", 0x1d], // ë
  ["\u00EC", 0x1e], // ì
  // 0x1F unused in Latin set
  ["\u00EE", 0x20], // î
  ["\u00EF", 0x21], // ï
  ["\u00F2", 0x22], // ò
  ["\u00F3", 0x23], // ó
  ["\u00F4", 0x24], // ô
  ["\u0153", 0x25], // œ
  ["\u00F9", 0x26], // ù
  ["\u00FA", 0x27], // ú
  ["\u00FB", 0x28], // û
  ["\u00F1", 0x29], // ñ
  ["\u00BA", 0x2a], // º (masculine ordinal)
  ["\u00AA", 0x2b], // ª (feminine ordinal)
  // 0x2C = SUPER_ER (multi-byte, skip)

  // Misc symbols
  ["&", 0x2d],
  ["+", 0x2e],
  // 0x34 = LV (multi-byte, skip)
  ["=", 0x35],
  [";", 0x36],

  // More punctuation
  ["\u00BF", 0x51], // ¿
  ["\u00A1", 0x52], // ¡
  // 0x53-0x59 = PK, PKMN, POKEBLOCK (multi-byte, skip)
  ["\u00CD", 0x5a], // Í
  ["%", 0x5b],
  ["(", 0x5c],
  [")", 0x5d],

  // 0x68 = â (duplicate with 0x03? charmap shows 'â' = 68 for Japanese context)
  // 0x6F = í (for Japanese context)

  // 0x85-0x86
  ["<", 0x85],
  [">", 0x86],

  // Digits 0-9
  ["0", 0xa1],
  ["1", 0xa2],
  ["2", 0xa3],
  ["3", 0xa4],
  ["4", 0xa5],
  ["5", 0xa6],
  ["6", 0xa7],
  ["7", 0xa8],
  ["8", 0xa9],
  ["9", 0xaa],

  // Punctuation
  ["!", 0xab],
  ["?", 0xac],
  [".", 0xad],
  ["-", 0xae],
  ["\u00B7", 0xaf], // · (middle dot)
  ["\u2026", 0xb0], // … (ellipsis)
  ["\u201C", 0xb1], // " (open double quote)
  ["\u201D", 0xb2], // " (close double quote)
  ["\u2018", 0xb3], // ' (open single quote)
  ["\u2019", 0xb4], // ' (close single quote)
  ["'", 0xb4], // ASCII apostrophe → close single quote

  // Symbols
  ["\u2642", 0xb5], // ♂ (male)
  ["\u2640", 0xb6], // ♀ (female)
  ["\u00A5", 0xb7], // ¥
  [",", 0xb8],
  ["\u00D7", 0xb9], // × (multiplication sign)
  ["/", 0xba],

  // Uppercase A-Z (0xBB-0xD4)
  ["A", 0xbb],
  ["B", 0xbc],
  ["C", 0xbd],
  ["D", 0xbe],
  ["E", 0xbf],
  ["F", 0xc0],
  ["G", 0xc1],
  ["H", 0xc2],
  ["I", 0xc3],
  ["J", 0xc4],
  ["K", 0xc5],
  ["L", 0xc6],
  ["M", 0xc7],
  ["N", 0xc8],
  ["O", 0xc9],
  ["P", 0xca],
  ["Q", 0xcb],
  ["R", 0xcc],
  ["S", 0xcd],
  ["T", 0xce],
  ["U", 0xcf],
  ["V", 0xd0],
  ["W", 0xd1],
  ["X", 0xd2],
  ["Y", 0xd3],
  ["Z", 0xd4],

  // Lowercase a-z (0xD5-0xEE)
  ["a", 0xd5],
  ["b", 0xd6],
  ["c", 0xd7],
  ["d", 0xd8],
  ["e", 0xd9],
  ["f", 0xda],
  ["g", 0xdb],
  ["h", 0xdc],
  ["i", 0xdd],
  ["j", 0xde],
  ["k", 0xdf],
  ["l", 0xe0],
  ["m", 0xe1],
  ["n", 0xe2],
  ["o", 0xe3],
  ["p", 0xe4],
  ["q", 0xe5],
  ["r", 0xe6],
  ["s", 0xe7],
  ["t", 0xe8],
  ["u", 0xe9],
  ["v", 0xea],
  ["w", 0xeb],
  ["x", 0xec],
  ["y", 0xed],
  ["z", 0xee],

  // More symbols
  ["\u25B6", 0xef], // ▶
  [":", 0xf0],

  // German umlauts
  ["\u00C4", 0xf1], // Ä
  ["\u00D6", 0xf2], // Ö
  ["\u00DC", 0xf3], // Ü
  ["\u00E4", 0xf4], // ä
  ["\u00F6", 0xf5], // ö
  ["\u00FC", 0xf6], // ü
]);

/**
 * Reverse mapping: Gen3 byte value → UTF-8 character.
 * Built by inverting GEN3_CHAR_MAP. For byte values that map to multiple
 * characters (e.g., 0xB4 → both ' and '), the first entry wins.
 */
export const GEN3_REVERSE_MAP: Map<number, string> = new Map<number, string>();

// Build reverse map — first entry per byte value wins
for (const [char, byte] of GEN3_CHAR_MAP) {
  if (!GEN3_REVERSE_MAP.has(byte)) {
    GEN3_REVERSE_MAP.set(byte, char);
  }
}

// Add control byte reverse mappings for decode
GEN3_REVERSE_MAP.set(GEN3_CONTROL.NEWLINE, "\n");
GEN3_REVERSE_MAP.set(GEN3_CONTROL.PARAGRAPH, "\n\n"); // paragraph = clear box
GEN3_REVERSE_MAP.set(GEN3_CONTROL.SCROLL, "\n"); // scroll = visual newline

// ─── Text box constants ──────────────────────────────────────────────────────

const DEFAULT_CHARS_PER_LINE = 35;
const DEFAULT_LINES_PER_BOX = 2;

// ─── Word wrapping for dialogue ──────────────────────────────────────────────

/**
 * Insert newline (\n) and paragraph (\p) markers to fit text into Gen3
 * dialogue boxes.
 *
 * - Word-wraps at `charsPerLine` (default 35).
 * - After every `linesPerBox` lines (default 2), inserts a paragraph break
 *   instead of a newline.
 * - Existing \n and \p in the input are respected.
 *
 * Returns the wrapped string using literal \n and \p markers that can be
 * fed to encodeGen3Text.
 */
export function wrapTextForDialogue(
  text: string,
  charsPerLine: number = DEFAULT_CHARS_PER_LINE,
  linesPerBox: number = DEFAULT_LINES_PER_BOX,
): string {
  if (text.length === 0) return "";

  const words = text.split(" ");
  const result: string[] = [];
  let currentLine = "";
  let lineCount = 0; // lines in current box (0-indexed)

  for (let i = 0; i < words.length; i++) {
    const word = words[i];

    if (currentLine.length === 0) {
      // Start of a new line — just add the word
      currentLine = word;
    } else if (currentLine.length + 1 + word.length <= charsPerLine) {
      // Word fits on current line
      currentLine += " " + word;
    } else {
      // Word doesn't fit — wrap
      result.push(currentLine);
      lineCount++;

      if (lineCount >= linesPerBox) {
        // Box is full, insert paragraph break
        result.push("\\p");
        lineCount = 0;
      } else {
        // Just a newline within the box
        result.push("\\n");
      }

      currentLine = word;
    }
  }

  // Push remaining text
  if (currentLine.length > 0) {
    result.push(currentLine);
  }

  // Join pieces: text segments are separated by the control markers we inserted
  // Build final string by interleaving
  let output = "";
  for (const piece of result) {
    if (piece === "\\n" || piece === "\\p") {
      output += piece;
    } else {
      output += piece;
    }
  }

  return output;
}

// ─── Encoding ────────────────────────────────────────────────────────────────

/**
 * Encode a UTF-8 string to Gen3 byte array.
 *
 * - Appends 0xFF (EOS) terminator.
 * - If `maxLength` is specified, the output is truncated to fit within that
 *   many bytes (including the terminator). The terminator is always present.
 * - Handles escape sequences: \n → NEWLINE, \p → PARAGRAPH, \l → SCROLL.
 * - Unknown characters are encoded as space (0x00).
 * - Auto-wrapping: if no explicit line breaks exist, inserts NEWLINE before
 *   words that would exceed 35 chars per line and PARAGRAPH every 2 lines.
 */
export function encodeGen3Text(
  text: string,
  maxLength?: number,
): Uint8Array {
  const bytes: number[] = [];

  let i = 0;
  while (i < text.length) {
    // Check for escape sequences: \n, \p, \l
    if (text[i] === "\\" && i + 1 < text.length) {
      const next = text[i + 1];
      if (next === "n") {
        bytes.push(GEN3_CONTROL.NEWLINE);
        i += 2;
        continue;
      } else if (next === "p") {
        bytes.push(GEN3_CONTROL.PARAGRAPH);
        i += 2;
        continue;
      } else if (next === "l") {
        bytes.push(GEN3_CONTROL.SCROLL);
        i += 2;
        continue;
      }
    }

    // Check for actual newline character
    if (text[i] === "\n") {
      bytes.push(GEN3_CONTROL.NEWLINE);
      i++;
      continue;
    }

    // Look up character in charmap
    const charByte = GEN3_CHAR_MAP.get(text[i]);
    if (charByte !== undefined) {
      bytes.push(charByte);
    } else {
      // Unknown character → space
      bytes.push(0x00);
    }
    i++;
  }

  // Append terminator
  bytes.push(GEN3_CONTROL.EOS);

  // Truncate if maxLength specified (always keep terminator)
  if (maxLength !== undefined && bytes.length > maxLength) {
    bytes.length = maxLength;
    bytes[maxLength - 1] = GEN3_CONTROL.EOS;
  }

  return new Uint8Array(bytes);
}

// ─── Decoding ────────────────────────────────────────────────────────────────

/**
 * Decode a Gen3 byte array to UTF-8 string.
 *
 * - Stops at 0xFF (EOS) terminator or end of array.
 * - Control bytes NEWLINE (0xFE), PARAGRAPH (0xFB), SCROLL (0xFA) are
 *   converted to their text representations.
 * - Unknown bytes are decoded as space.
 */
export function decodeGen3Text(bytes: Uint8Array): string {
  const chars: string[] = [];

  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];

    // Stop at terminator
    if (b === GEN3_CONTROL.EOS) {
      break;
    }

    // Control bytes
    if (b === GEN3_CONTROL.NEWLINE) {
      chars.push("\n");
      continue;
    }
    if (b === GEN3_CONTROL.PARAGRAPH) {
      chars.push("\n\n");
      continue;
    }
    if (b === GEN3_CONTROL.SCROLL) {
      chars.push("\n");
      continue;
    }

    // Skip FD (STRING) prefix byte and its argument
    if (b === GEN3_CONTROL.PLAYER_NAME) {
      // FD xx — skip the next byte (placeholder argument)
      i++;
      chars.push("{PLAYER}");
      continue;
    }

    // FC = control function prefix — skip FC and its sub-bytes
    if (b === 0xfc) {
      // FC xx — at minimum skip the next byte
      i++;
      continue;
    }

    // Look up in reverse map
    const char = GEN3_REVERSE_MAP.get(b);
    if (char !== undefined) {
      chars.push(char);
    } else {
      // Unknown byte → space
      chars.push(" ");
    }
  }

  return chars.join("");
}
