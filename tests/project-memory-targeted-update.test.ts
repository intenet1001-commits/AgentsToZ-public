import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  extractProjectMemorySection,
  projectMemoryMonthSectionTitle,
  replaceProjectMemorySection,
  selectProjectMemoryUpdateSection,
} from "../project-memory-server";
import { splitMemoryDocument } from "../src/projectMemoryDocument";

const document = `# Project Core Memory

**Last Updated**: 2026-08-18

## Key Decisions

### Keep data
<!-- memory-entry-id:111111111111111111111111 -->

Decision body.

## Recurring Issues

### Slow full rewrite
<!-- memory-entry-id:222222222222222222222222 -->

Issue body.
`;

describe("targeted project-memory updates", () => {
  test("session evidence selects the relevant note before an unrelated overweight note", () => {
    const title = selectProjectMemoryUpdateSection(
      splitMemoryDocument(document),
      "세션 기억이 오래 걸리다가 타임아웃으로 실패한 원인을 확인했다",
      "Key Decisions",
    );

    expect(title).toBe("Recurring Issues");
  });

  test("an overweight note is selected when there is no routing evidence", () => {
    expect(selectProjectMemoryUpdateSection(
      splitMemoryDocument(document),
      "",
      "Key Decisions",
    )).toBe("Key Decisions");
  });

  // 2026-12-11: every December save on this repository's DEV memory went to Contested Entries, because its keyword
  // (conflict, 충돌, 불확실) appears in almost every development transcript, and new findings were buried there.
  const customTitled = `# Project Core Memory

**Last Updated**: 2026-12-11

## 공통기억의 주제·UX·MCP 계약

### 공통기억은 여러 프로젝트가 함께 쓰는 주제이며 정리 실행은 OPS가 맡는다
<!-- memory-entry-id:333333333333333333333333 -->

Body.

## Workroom 영속 대화와 복구

### 휴대폰에서 워크룸 대화를 이어 열 때 원래 세션을 복구한다
<!-- memory-entry-id:444444444444444444444444 -->

Body.

## Contested Entries

### Gates fire on the wrong signal
<!-- memory-entry-id:555555555555555555555555 -->

Disputed body.
`;

  test("conflict words in a transcript do not send new findings to Contested Entries", () => {
    const evidence = "git merge conflict를 풀고, 워크룸 영속 대화를 휴대폰에서 복구하는 경로를 고쳤다. 충돌 원인이 불확실했다.";
    expect(selectProjectMemoryUpdateSection(splitMemoryDocument(customTitled), evidence, "Contested Entries"))
      .toBe("Workroom 영속 대화와 복구");
  });

  test("an over-budget Contested Entries is never the compaction target for a session save", () => {
    expect(selectProjectMemoryUpdateSection(splitMemoryDocument(customTitled), "", "Contested Entries"))
      .toBe("공통기억의 주제·UX·MCP 계약");
    expect(selectProjectMemoryUpdateSection(splitMemoryDocument(customTitled), "공통기억 정리를 OPS 워크룸으로 보냈다", null))
      .toBe("공통기억의 주제·UX·MCP 계약");
  });

  test("with no fitting section, findings go to the month's 작업 기록, created on first use", () => {
    const sections = splitMemoryDocument(customTitled);
    const month = projectMemoryMonthSectionTitle("2026-12-11");
    expect(month).toBe("2026-12 작업 기록");
    expect(selectProjectMemoryUpdateSection(sections, "Tavily 키 순서를 고쳤다. 충돌 없음.", "Contested Entries", month)).toBe(month);
    const next = replaceProjectMemorySection(customTitled, month,
      `## ${month}\n\n### Tavily 키는 순서대로 넘긴다\n\nBody.\n\n`, "2026-12-11", {appendIfMissing: true});
    expect(splitMemoryDocument(next).map(section => section.title))
      .toEqual([null, "공통기억의 주제·UX·MCP 계약", "Workroom 영속 대화와 복구", "Contested Entries", month]);
    expect(next).toContain("Disputed body.\n\n## 2026-12 작업 기록");
    // Only the month bucket may be created; any other missing title is still an error.
    expect(() => replaceProjectMemorySection(customTitled, "Unknown", "## Unknown\n\n", "2026-12-11")).toThrow();
  });

  test("a memory with only Contested Entries still has somewhere to write", () => {
    const only = "# Project Core Memory\n\n## Contested Entries\n\n### One\n<!-- memory-entry-id:666666666666666666666666 -->\n\nBody.\n";
    expect(selectProjectMemoryUpdateSection(splitMemoryDocument(only), "충돌", null)).toBe("Contested Entries");
  });

  test("accepts exactly one requested section and rejects a whole-document rewrite", () => {
    const section = extractProjectMemorySection(
      "SESSION: 느린 전체 재생성을 노트 단위 갱신으로 바꿨다.\n\n## Recurring Issues\n\nUpdated.\n",
      "Recurring Issues",
    );
    expect(section).toBe("## Recurring Issues\n\nUpdated.\n\n");

    expect(() => extractProjectMemorySection(
      "## Recurring Issues\n\nUpdated.\n\n## Key Decisions\n\nUnexpected.\n",
      "Recurring Issues",
    )).toThrow(/섹션 하나만/);
  });

  test("replaces only the selected note and updates the generated preamble date", () => {
    const next = replaceProjectMemorySection(
      document,
      "Recurring Issues",
      "## Recurring Issues\n\n### Fast local update\n<!-- memory-entry-id:222222222222222222222222 -->\n\nUpdated.\n",
      "2026-08-19",
    );

    expect(next).toContain("**Last Updated**: 2026-08-19");
    expect(next).toContain("### Keep data\n<!-- memory-entry-id:111111111111111111111111 -->\n\nDecision body.");
    expect(next).toContain("### Fast local update");
    expect(next).not.toContain("Issue body.");
  });

  test("large-memory path sends one section and Claude receives the prompt on stdin", () => {
    const source = readFileSync(join(import.meta.dir, "..", "project-memory-server.ts"), "utf8");
    const runner = source.slice(source.indexOf("async function runProjectMemoryAgent"), source.indexOf("export function extractSessionNarrative"));
    const updater = source.slice(source.indexOf("export function prepareProjectMemoryUpdate"), source.indexOf("\nfunction loadPortalConfig"));

    expect(runner).toContain('[resolveAgentBin("claude"), "--safe-mode", "-p", "--no-session-persistence", "--tools", "", "--strict-mcp-config"]');
    expect(runner).toContain("300_000,\n      prompt,");
    expect(runner).not.toContain('.codex-memory-');
    expect(runner).not.toContain('"-o"');
    expect(runner).toContain('return projectMemoryAgentOutput(agent,result);');
    expect(runner).not.toContain('result.stderr.trim()');
    expect(updater).toContain("return ONLY the complete updated section");
    expect(updater).toContain("projectUpdateContext(root)");
    expect(updater).toContain("replaceProjectMemorySection(");
  });

  test("the UI makes a long-running save observable against its timeout", () => {
    const panel = readFileSync(join(import.meta.dir, "..", "src", "ProjectMemoryPanel.tsx"), "utf8");

    expect(panel).toContain("busyElapsedSeconds");
    expect(panel).toContain("세션 기억 중… ${busyElapsedLabel} / 최대 05:00");
  });
});
