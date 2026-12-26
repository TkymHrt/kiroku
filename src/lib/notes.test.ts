import { parser } from "@lezer/markdown";
import { describe, expect, it, vi } from "vite-plus/test";
import { emptyNote, summarizeNote } from "./notes";

function summarize(body: string) {
  return summarizeNote({
    ...emptyNote(),
    body,
    id: "example",
    version: 1,
    createdAt: "2020-01-01T00:00:00Z",
    updatedAt: "2020-01-01T00:00:00Z",
    deletedAt: null,
  });
}

describe("note list summaries", () => {
  it("skips parsing documents without task markers while keeping the excerpt", () => {
    const parse = vi.spyOn(parser, "parse");
    try {
      const summary = summarize("# 見出し\n\n- **本文**\n" + "記録。".repeat(100_000));
      expect(parse).not.toHaveBeenCalled();
      expect(summary.excerpt.startsWith("見出し\n本文\n")).toBe(true);
      expect(summary).toMatchObject({ taskCount: 0, completedCount: 0 });
    } finally {
      parse.mockRestore();
    }
  });

  it.each([" ", "x", "X"])(
    "finds [%s] beyond the excerpt but ignores code and plain text",
    (marker) => {
      const summary = summarize(
        "例 [x]\n\n```\n- [x] example\n```\n\n" + "文章".repeat(500) + `\n\n1. [${marker}] 用事`,
      );
      expect(summary.taskCount).toBe(1);
      expect(summary.completedCount).toBe(marker === " " ? 0 : 1);
    },
  );
});
