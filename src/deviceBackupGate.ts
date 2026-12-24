/**
 * The one switch for GitHub in 기기 백업·이식, shared by the backup run (src/deviceBackupRun.ts) and the screen
 * (src/DeviceBackupPanel.tsx). Browser-safe: no imports, so the lazily loaded panel can read it.
 *
 * Design §8 step 0 — on a disposable private GitHub repository, a hidden ref is accepted, no ruleset blocks it, and no
 * Actions run or Vercel deployment follows — has not been measured (integration review F2). Until that measurement is
 * recorded in docs/claude/project-lifecycle.md, a GitHub remote is skipped at plan time and again at run time
 * (`GITHUB_REFS_UNMEASURED`), so only local (file://) remotes are sent. Turn this on only together with that record.
 */
export const DEVICE_BACKUP_GITHUB_REFS_MEASURED:boolean=false;

/**
 * Phase 2 (「내보내기」 on the old device → 「이식」 on the new one) moves GitHub repositories only: the importer refuses a
 * local repository, which another device cannot reach. So it opens with the same measurement (integration review F1,
 * 2026-12-07): while the gate is closed every backup holds only local remotes and no export could ever be read.
 */
export const DEVICE_TRANSPLANT_OPEN:boolean=DEVICE_BACKUP_GITHUB_REFS_MEASURED;
/**
 * The one sentence the panel shows while the transplant is closed: plain words for the person (RC review, 2026-12-07) —
 * not open yet in this version, why, and that nothing on their side needs fixing. No design-step or hidden-ref terms.
 */
export const DEVICE_TRANSPLANT_CLOSED_TEXT='이전 방식의 이식과 기록 내보내기는 닫혀 있으니 GitHub 백업 파일은 「새 기기 복원」에서 여세요.';

const GITHUB_REPO_KEY=/^github\.com\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
/**
 * Whether a finished backup's file could be imported on another device, so 「내보내기」 is worth offering. It mirrors the
 * importer (src/deviceTransplantManifestImport.ts, without `allowLocal`): an item that sent something (pushed, failed or
 * unknown) must name a GitHub repository or none, and at least one GitHub repository must have been pushed — a backup that
 * sent only local remotes is never offered. The server still checks on export; this only keeps a doomed button off screen.
 */
export function deviceBackupExportable(items:readonly {repoKey:string|null;result:{status:string}}[],open:boolean=DEVICE_TRANSPLANT_OPEN):boolean{
  if(!open)return false;
  const sent=items.filter(item=>item.result.status!=='skipped');
  return sent.every(item=>item.repoKey===null||GITHUB_REPO_KEY.test(item.repoKey))
    &&sent.some(item=>item.result.status==='pushed'&&item.repoKey!==null);
}
