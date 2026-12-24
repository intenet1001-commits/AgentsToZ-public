export type GitHubRepositoryVisibility = "private" | "public";

/**
 * GitHub repository names are limited to ASCII letters, digits, `.`, `-`, and `_`.
 * Keep a readable ASCII portion when one exists; otherwise use the stable local
 * project id so a Korean-only project still gets a valid, predictable name.
 */
export function githubRepositoryNameFromProject(input: {
  projectName?: unknown;
  folderName?: unknown;
  projectId: string;
}): string {
  const source = [input.folderName, input.projectName]
    .find(value => typeof value === "string" && value.trim()) as string | undefined;
  const ascii = (source ?? "")
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/[-._]{2,}/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 100);
  if (ascii) return ascii;
  const suffix = input.projectId.replace(/[^A-Za-z0-9]/g, "").slice(0, 12).toLowerCase();
  return `project-${suffix || "local"}`.slice(0, 100);
}

export function githubRepositoryCreateArgs(input: {
  repositoryName: string;
  folderPath: string;
  visibility: GitHubRepositoryVisibility;
}): string[] {
  return [
    "repo",
    "create",
    input.repositoryName,
    `--${input.visibility}`,
    "--source",
    input.folderPath,
    "--remote",
    "origin",
    "--push",
  ];
}

/**
 * 기기 백업용 저장소 생성 (설계 §2.2 「새 저장소 생성」): the same repository and `origin` remote, but **no `--push`**.
 * `--push` sends the default branch straight away with no secret scan; a backup sends only hidden refs, through the
 * scanned push path (src/deviceBackupPush.ts), after the person confirmed the repository and its visibility.
 * Tests build the argv only — nothing here runs `gh`.
 */
export function githubRepositoryCreateArgsWithoutPush(input: {
  repositoryName: string;
  folderPath: string;
  visibility: GitHubRepositoryVisibility;
}): string[] {
  if (input.visibility !== "private" && input.visibility !== "public") throw new Error("저장소 공개 범위를 직접 고르세요.");
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(input.repositoryName) || /^\.+$/.test(input.repositoryName)) throw new Error("저장소 이름을 확인하세요.");
  const args = githubRepositoryCreateArgs(input).filter(arg => arg !== "--push");
  if (args.includes("--push")) throw new Error("백업용 저장소 생성에는 --push를 쓰지 않습니다.");
  return args;
}
