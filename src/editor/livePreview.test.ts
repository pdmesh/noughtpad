import { describe, expect, it } from "vitest";
import { attachmentPath, fileKind, INLINE_MATH, listIndent } from "./livePreview";

const matches = (s: string) => [...s.matchAll(INLINE_MATH)].map((m) => m[1]);

describe("inline math detection", () => {
  it("finds TeX between single dollars", () => {
    expect(matches("Energy $E = mc^2$ and $x$.")).toEqual(["E = mc^2", "x"]);
  });
  it("ignores prices and escaped or display dollars", () => {
    expect(matches("It costs $5 and $10 today")).toEqual([]);
    expect(matches("a \\$x$ b")).toEqual([]);
    expect(matches("$$x$$")).toEqual([]);
    expect(matches("$ spaced $")).toEqual([]);
  });
});

describe("listIndent", () => {
  it("widens for nesting, long numbers and checkboxes", () => {
    expect(listIndent(1, "-")).toBe(1.5);
    expect(listIndent(2, "-")).toBe(3);
    expect(listIndent(1, "10.")).toBe(2.25);
    expect(listIndent(1, "-", true)).toBe(1.75);
  });
});

describe("attachmentPath", () => {
  it("recognises links to attached files", () => {
    expect(attachmentPath("attachments/2026-12/Q3%20report.pdf")).toBe("attachments/2026-12/Q3 report.pdf");
    expect(attachmentPath("<attachments/a.md>")).toBe("attachments/a.md");
    expect(attachmentPath("https://example.com/a.pdf")).toBeNull();
    expect(attachmentPath("attachments/../../secret")).toBeNull();
  });
  it("picks an icon family from the extension", () => {
    expect(fileKind("PDF")).toBe("pdf");
    expect(fileKind("xlsx")).toBe("sheet");
    expect(fileKind("weird")).toBe("file");
  });
});
