/**
 * Tests for Gen3 text encoding/decoding.
 *
 * Byte values are derived from pokeemerald charmap.txt:
 *   A=0xBB, B=0xBC, ..., Z=0xD4
 *   a=0xD5, b=0xD6, ..., z=0xEE
 *   0=0xA1, ..., 9=0xAA
 *   EOS=0xFF, NEWLINE=0xFE, PARAGRAPH=0xFB, SCROLL=0xFA
 */

import { describe, it, expect } from "vitest";
import {
  encodeGen3Text,
  decodeGen3Text,
  GEN3_CHAR_MAP,
  GEN3_REVERSE_MAP,
  GEN3_CONTROL,
  wrapTextForDialogue,
} from "./gen3-text";

// ─── Sanity checks on the charmap ────────────────────────────────────────────

describe("GEN3_CHAR_MAP", () => {
  it("maps uppercase A-Z to 0xBB-0xD4", () => {
    for (let i = 0; i < 26; i++) {
      const letter = String.fromCharCode(65 + i); // A-Z
      expect(GEN3_CHAR_MAP.get(letter)).toBe(0xbb + i);
    }
  });

  it("maps lowercase a-z to 0xD5-0xEE", () => {
    for (let i = 0; i < 26; i++) {
      const letter = String.fromCharCode(97 + i); // a-z
      expect(GEN3_CHAR_MAP.get(letter)).toBe(0xd5 + i);
    }
  });

  it("maps digits 0-9 to 0xA1-0xAA", () => {
    for (let i = 0; i < 10; i++) {
      expect(GEN3_CHAR_MAP.get(String(i))).toBe(0xa1 + i);
    }
  });

  it("maps space to 0x00", () => {
    expect(GEN3_CHAR_MAP.get(" ")).toBe(0x00);
  });
});

describe("GEN3_REVERSE_MAP", () => {
  it("reverses uppercase letters", () => {
    expect(GEN3_REVERSE_MAP.get(0xbb)).toBe("A");
    expect(GEN3_REVERSE_MAP.get(0xd4)).toBe("Z");
  });

  it("reverses lowercase letters", () => {
    expect(GEN3_REVERSE_MAP.get(0xd5)).toBe("a");
    expect(GEN3_REVERSE_MAP.get(0xee)).toBe("z");
  });

  it("reverses space", () => {
    expect(GEN3_REVERSE_MAP.get(0x00)).toBe(" ");
  });
});

describe("GEN3_CONTROL", () => {
  it("has correct control byte values from charmap.txt", () => {
    expect(GEN3_CONTROL.EOS).toBe(0xff);
    expect(GEN3_CONTROL.NEWLINE).toBe(0xfe);
    expect(GEN3_CONTROL.PARAGRAPH).toBe(0xfb);
    expect(GEN3_CONTROL.SCROLL).toBe(0xfa);
    expect(GEN3_CONTROL.PLAYER_NAME).toBe(0xfd);
  });
});

// ─── Encoding tests ──────────────────────────────────────────────────────────

describe("encodeGen3Text", () => {
  it("encodes 'HELLO' to correct bytes (H=0xC2, E=0xBF, L=0xC6, L=0xC6, O=0xC9)", () => {
    const result = encodeGen3Text("HELLO");
    expect(Array.from(result)).toEqual([0xc2, 0xbf, 0xc6, 0xc6, 0xc9, 0xff]);
  });

  it("encodes 'hello' to correct lowercase bytes", () => {
    const result = encodeGen3Text("hello");
    // h=0xDC, e=0xD9, l=0xE0, l=0xE0, o=0xE3
    expect(Array.from(result)).toEqual([0xdc, 0xd9, 0xe0, 0xe0, 0xe3, 0xff]);
  });

  it("encodes empty string to just [0xFF] (terminator only)", () => {
    const result = encodeGen3Text("");
    expect(Array.from(result)).toEqual([0xff]);
  });

  it("encodes digits correctly", () => {
    const result = encodeGen3Text("42");
    // '4'=0xA5, '2'=0xA3
    expect(Array.from(result)).toEqual([0xa5, 0xa3, 0xff]);
  });

  it("encodes mixed case, digits, and punctuation", () => {
    const result = encodeGen3Text("Hi!");
    // H=0xC2, i=0xDD, !=0xAB
    expect(Array.from(result)).toEqual([0xc2, 0xdd, 0xab, 0xff]);
  });

  it("encodes spaces as 0x00", () => {
    const result = encodeGen3Text("A B");
    expect(Array.from(result)).toEqual([0xbb, 0x00, 0xbc, 0xff]);
  });

  it("encodes unknown characters as space (0x00)", () => {
    // Characters like ~ @ # $ are not in the Gen3 charmap
    const result = encodeGen3Text("A~B");
    expect(Array.from(result)).toEqual([0xbb, 0x00, 0xbc, 0xff]);
  });

  it("encodes escape sequence \\n as NEWLINE (0xFE)", () => {
    const result = encodeGen3Text("Hi\\nBye");
    // H=0xC2, i=0xDD, NEWLINE=0xFE, B=0xBC, y=0xED, e=0xD9
    expect(Array.from(result)).toEqual([
      0xc2, 0xdd, 0xfe, 0xbc, 0xed, 0xd9, 0xff,
    ]);
  });

  it("encodes escape sequence \\p as PARAGRAPH (0xFB)", () => {
    const result = encodeGen3Text("Hi\\pBye");
    expect(Array.from(result)).toEqual([
      0xc2, 0xdd, 0xfb, 0xbc, 0xed, 0xd9, 0xff,
    ]);
  });

  it("encodes escape sequence \\l as SCROLL (0xFA)", () => {
    const result = encodeGen3Text("Hi\\lBye");
    expect(Array.from(result)).toEqual([
      0xc2, 0xdd, 0xfa, 0xbc, 0xed, 0xd9, 0xff,
    ]);
  });

  it("encodes actual newline character as NEWLINE", () => {
    const result = encodeGen3Text("Hi\nBye");
    expect(Array.from(result)).toEqual([
      0xc2, 0xdd, 0xfe, 0xbc, 0xed, 0xd9, 0xff,
    ]);
  });

  it("truncates with maxLength and always includes terminator", () => {
    // 'HELLO' → [0xC2, 0xBF, 0xC6, 0xC6, 0xC9, 0xFF] = 6 bytes
    const result = encodeGen3Text("HELLO", 4);
    expect(result.length).toBe(4);
    expect(result[result.length - 1]).toBe(0xff); // terminator present
    // Should be [0xC2, 0xBF, 0xC6, 0xFF]
    expect(Array.from(result)).toEqual([0xc2, 0xbf, 0xc6, 0xff]);
  });

  it("maxLength=1 produces just the terminator", () => {
    const result = encodeGen3Text("HELLO", 1);
    expect(Array.from(result)).toEqual([0xff]);
  });

  it("maxLength larger than encoded length does not truncate", () => {
    const result = encodeGen3Text("Hi", 100);
    expect(Array.from(result)).toEqual([0xc2, 0xdd, 0xff]);
  });

  it("encodes punctuation correctly", () => {
    const result = encodeGen3Text("A.B,C?D!");
    expect(Array.from(result)).toEqual([
      0xbb, // A
      0xad, // .
      0xbc, // B
      0xb8, // ,
      0xbd, // C
      0xac, // ?
      0xbe, // D
      0xab, // !
      0xff, // EOS
    ]);
  });
});

// ─── Decoding tests ──────────────────────────────────────────────────────────

describe("decodeGen3Text", () => {
  it("decodes 'HELLO' bytes back to string", () => {
    const bytes = new Uint8Array([0xc2, 0xbf, 0xc6, 0xc6, 0xc9, 0xff]);
    expect(decodeGen3Text(bytes)).toBe("HELLO");
  });

  it("decodes lowercase bytes", () => {
    const bytes = new Uint8Array([0xdc, 0xd9, 0xe0, 0xe0, 0xe3, 0xff]);
    expect(decodeGen3Text(bytes)).toBe("hello");
  });

  it("stops at 0xFF terminator", () => {
    // Bytes after 0xFF should be ignored
    const bytes = new Uint8Array([0xc2, 0xdd, 0xff, 0xbb, 0xbc, 0xbd]);
    expect(decodeGen3Text(bytes)).toBe("Hi");
  });

  it("handles missing terminator (reads to end of array)", () => {
    const bytes = new Uint8Array([0xc2, 0xdd]);
    expect(decodeGen3Text(bytes)).toBe("Hi");
  });

  it("decodes NEWLINE (0xFE) as newline character", () => {
    const bytes = new Uint8Array([0xc2, 0xdd, 0xfe, 0xbc, 0xed, 0xd9, 0xff]);
    expect(decodeGen3Text(bytes)).toBe("Hi\nBye");
  });

  it("decodes PARAGRAPH (0xFB) as double newline", () => {
    const bytes = new Uint8Array([0xc2, 0xdd, 0xfb, 0xbc, 0xed, 0xd9, 0xff]);
    expect(decodeGen3Text(bytes)).toBe("Hi\n\nBye");
  });

  it("decodes SCROLL (0xFA) as newline", () => {
    const bytes = new Uint8Array([0xc2, 0xdd, 0xfa, 0xbc, 0xed, 0xd9, 0xff]);
    expect(decodeGen3Text(bytes)).toBe("Hi\nBye");
  });

  it("decodes unknown bytes as space", () => {
    // 0xF7 is not mapped to anything
    const bytes = new Uint8Array([0xbb, 0xf7, 0xbc, 0xff]);
    expect(decodeGen3Text(bytes)).toBe("A B");
  });

  it("decodes empty array to empty string", () => {
    const bytes = new Uint8Array([]);
    expect(decodeGen3Text(bytes)).toBe("");
  });

  it("decodes just terminator to empty string", () => {
    const bytes = new Uint8Array([0xff]);
    expect(decodeGen3Text(bytes)).toBe("");
  });

  it("decodes digits", () => {
    const bytes = new Uint8Array([0xa1, 0xa2, 0xa3, 0xff]);
    expect(decodeGen3Text(bytes)).toBe("012");
  });
});

// ─── Roundtrip tests ─────────────────────────────────────────────────────────

describe("encode/decode roundtrip", () => {
  const roundtrip = (text: string) =>
    decodeGen3Text(encodeGen3Text(text));

  it("round-trips uppercase text", () => {
    expect(roundtrip("PIKACHU")).toBe("PIKACHU");
  });

  it("round-trips lowercase text", () => {
    expect(roundtrip("pikachu")).toBe("pikachu");
  });

  it("round-trips mixed case", () => {
    expect(roundtrip("Pikachu")).toBe("Pikachu");
  });

  it("round-trips with digits", () => {
    expect(roundtrip("Route 101")).toBe("Route 101");
  });

  it("round-trips with punctuation", () => {
    expect(roundtrip("Hello, world!")).toBe("Hello, world!");
  });

  it("round-trips complex string", () => {
    expect(roundtrip("BULBASAUR used Tackle!")).toBe(
      "BULBASAUR used Tackle!",
    );
  });

  it("round-trips with special punctuation", () => {
    expect(roundtrip("A-B.C?D!")).toBe("A-B.C?D!");
  });

  it("round-trips empty string", () => {
    expect(roundtrip("")).toBe("");
  });

  it("round-trips spaces", () => {
    expect(roundtrip("A B C")).toBe("A B C");
  });
});

// ─── wrapTextForDialogue tests ───────────────────────────────────────────────

describe("wrapTextForDialogue", () => {
  it("returns empty string for empty input", () => {
    expect(wrapTextForDialogue("")).toBe("");
  });

  it("does not wrap short text that fits on one line", () => {
    const short = "Hello there!";
    expect(wrapTextForDialogue(short)).toBe(short);
  });

  it("wraps long text at word boundaries within 35 chars", () => {
    // Construct text that needs wrapping
    const text = "This is a long sentence that will definitely not fit on a single line";
    const wrapped = wrapTextForDialogue(text);

    // Verify no line segment exceeds 35 chars
    const segments = wrapped.split(/\\[np]/);
    for (const segment of segments) {
      expect(segment.length).toBeLessThanOrEqual(35);
    }
  });

  it("inserts \\n for line breaks within a text box", () => {
    // Text that needs exactly 2 lines (fits in one box, needs one \\n)
    const text = "This is line one and it is pretty long here";
    const wrapped = wrapTextForDialogue(text);
    expect(wrapped).toContain("\\n");
  });

  it("inserts \\p for paragraph breaks every 2 lines", () => {
    // Text long enough to need more than 2 lines → should have \\p
    const text =
      "First line of text goes here and then Second line of text continues here and then Third line starts a new paragraph";
    const wrapped = wrapTextForDialogue(text);
    expect(wrapped).toContain("\\p");
  });

  it("respects custom charsPerLine", () => {
    const text = "Hello World";
    // With only 6 chars per line, "Hello" fits but "Hello World" doesn't
    const wrapped = wrapTextForDialogue(text, 6);
    expect(wrapped).toContain("\\n");
  });

  it("respects custom linesPerBox", () => {
    // With 10 chars/line, 1 line/box: every wrap is a paragraph break
    const text = "Hello there friend";
    const wrapped = wrapTextForDialogue(text, 10, 1);
    expect(wrapped).toContain("\\p");
    expect(wrapped).not.toContain("\\n");
  });

  it("handles single long word correctly", () => {
    const text = "Supercalifragilisticexpialidocious is a word";
    const wrapped = wrapTextForDialogue(text);
    // The long word exceeds 35 chars but since it's a single word it must go on its line
    expect(wrapped).toContain("Supercalifragilisticexpialidocious");
  });
});

// ─── Control character preservation ──────────────────────────────────────────

describe("control character preservation in encode/decode", () => {
  it("preserves \\n through encode/decode", () => {
    const encoded = encodeGen3Text("Line1\\nLine2");
    expect(encoded).toContain(0xfe); // NEWLINE byte is present
    const decoded = decodeGen3Text(encoded);
    expect(decoded).toContain("\n");
  });

  it("preserves \\p through encode/decode", () => {
    const encoded = encodeGen3Text("Box1\\pBox2");
    expect(encoded).toContain(0xfb); // PARAGRAPH byte is present
    const decoded = decodeGen3Text(encoded);
    expect(decoded).toContain("\n\n"); // paragraph decoded as double newline
  });

  it("preserves \\l through encode/decode", () => {
    const encoded = encodeGen3Text("Scroll\\lUp");
    expect(encoded).toContain(0xfa); // SCROLL byte is present
    const decoded = decodeGen3Text(encoded);
    expect(decoded).toContain("\n");
  });
});
