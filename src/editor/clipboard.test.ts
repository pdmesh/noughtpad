import { describe, expect, it } from "vitest";
import { attachmentLink, blockInsert, extensionFor, fileRole } from "./clipboard";
import { openableUrl } from "../components/MetaStrip";

describe("extensionFor", () => {
  it("maps image types to file extensions", () => {
    expect(extensionFor(new File([], "a", { type: "image/png" }))).toBe("png");
    expect(extensionFor(new File([], "a", { type: "image/jpeg" }))).toBe("jpg");
    expect(extensionFor(new File([], "a", { type: "image/svg+xml" }))).toBe("svg");
    expect(extensionFor(new File([], "shot.gif", { type: "" }))).toBe("gif");
  });
  it("takes other files' extension from their name", () => {
    expect(extensionFor(new File([], "Report.PDF", { type: "application/pdf" }))).toBe("pdf");
    expect(extensionFor(new File([], "a.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }))).toBe("docx");
    expect(extensionFor(new File([], "README", { type: "" }))).toBe("bin");
    expect(extensionFor(new File([], "art.psd", { type: "image/vnd.adobe.photoshop" }))).toBe("psd");
  });
});

describe("fileRole", () => {
  it("draws pictures, turns Mermaid files into diagrams and attaches the rest", () => {
    expect(fileRole(new File([], "a.png", { type: "image/png" }))).toBe("image");
    expect(fileRole(new File([], "a.svg", { type: "image/svg+xml" }))).toBe("image");
    expect(fileRole(new File([], "flow.mmd", { type: "" }))).toBe("diagram");
    expect(fileRole(new File([], "notes.md", { type: "text/markdown" }))).toBe("attachment");
    expect(fileRole(new File([], "a.pdf", { type: "application/pdf" }))).toBe("attachment");
    expect(fileRole(new File([], "copied.tiff", { type: "image/tiff" }))).toBe("image");
    expect(fileRole(new File([], "art.psd", { type: "image/vnd.adobe.photoshop" }))).toBe("attachment");
  });
});

describe("attachmentLink", () => {
  it("escapes the name and encodes the path", () => {
    expect(attachmentLink("Q3 [draft].pdf", "attachments/2026-12/Q3 -draft.pdf")).toBe(
      "[Q3 \\[draft\\].pdf](attachments/2026-12/Q3%20-draft.pdf)",
    );
  });
});

describe("openableUrl", () => {
  it("offers http(s) and bare domains", () => {
    expect(openableUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(openableUrl("example.com/page")).toBe("https://example.com/page");
    expect(openableUrl(" http://localhost:3000 ")).toBe("http://localhost:3000/");
  });
  it("refuses anything else", () => {
    expect(openableUrl("")).toBeNull();
    expect(openableUrl("not a url")).toBeNull();
    expect(openableUrl("javascript:alert(1)")).toBeNull();
    expect(openableUrl("file:///etc/passwd")).toBeNull();
    expect(openableUrl("notes")).toBeNull();
  });
});

describe("blockInsert", () => {
  const place = (doc: string, from: number, to = from, links = ["![](a.png)"]) => {
    const b = blockInsert(doc, from, to, links);
    return { text: doc.slice(0, b.from) + b.insert + doc.slice(b.to), cursor: b.cursor };
  };

  it("gives an image pasted mid-line a paragraph of its own", () => {
    expect(place("Alpha line.\n\nBeta.", 5).text).toBe("Alpha\n\n![](a.png)\n\nline.\n\nBeta.");
    expect(place("Alpha line.\n\nBeta.", 6).text).toBe("Alpha\n\n![](a.png)\n\nline.\n\nBeta.");
  });

  it("adds no extra blank lines where they already are", () => {
    expect(place("One.\n\nTwo.", 6).text).toBe("One.\n\n![](a.png)\n\nTwo.");
    expect(place("", 0).text).toBe("![](a.png)\n");
  });

  it("separates several images instead of putting them side by side", () => {
    expect(place("Text.", 5, 5, ["![](a.png)", "![](b.png)"]).text).toBe("Text.\n\n![](a.png)\n\n![](b.png)\n");
  });

  it("leaves the cursor on a fresh line at the end of the note", () => {
    const r = place("Text.", 5);
    expect(r.cursor).toBe(r.text.length);
  });

  it("leaves the cursor just after the image mid-note", () => {
    const r = place("One.\n\nTwo.", 6);
    expect(r.text.slice(0, r.cursor)).toBe("One.\n\n![](a.png)");
  });
});
