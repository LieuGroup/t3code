import { describe, expect, it } from "vite-plus/test";

import { stripInlineMarkdown } from "./botSummaryText";

describe("stripInlineMarkdown", () => {
  it("keeps the label of a markdown link instead of the raw target", () => {
    expect(stripInlineMarkdown("[file](/path)")).toBe("file");
  });

  it("keeps every link label inside a sentence", () => {
    expect(stripInlineMarkdown("Fixed [a.ts](/x/a.ts) and [b.ts](/x/b.ts)")).toBe(
      "Fixed a.ts and b.ts",
    );
  });

  it("keeps the alt text of a markdown image", () => {
    expect(stripInlineMarkdown("![shot](/img.png)")).toBe("shot");
  });

  it("drops autolinks", () => {
    expect(stripInlineMarkdown("See <https://example.com/a> now")).toBe("See now");
  });

  it("unwraps code spans", () => {
    expect(stripInlineMarkdown("Run `pnpm test` first")).toBe("Run pnpm test first");
  });

  it("unwraps bold markers", () => {
    expect(stripInlineMarkdown("**Done** and __shipped__")).toBe("Done and shipped");
  });

  it("drops a leading heading prefix", () => {
    expect(stripInlineMarkdown("## Summary of work")).toBe("Summary of work");
  });

  it("collapses whitespace", () => {
    expect(stripInlineMarkdown("  Fixed\n\n  two   things  ")).toBe("Fixed two things");
  });

  it("leaves plain text unchanged", () => {
    expect(stripInlineMarkdown("Fixed the flaky test")).toBe("Fixed the flaky test");
  });

  it("returns an empty string for empty input", () => {
    expect(stripInlineMarkdown("")).toBe("");
  });
});
