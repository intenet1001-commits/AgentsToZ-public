/**
 * A project's Workroom sessions where the project is listed (M4 ⑦, 2026-12-05): a dot on the sidebar row and a line of
 * chips in the project detail, from the activity the main window already reads (src/projectActivityModel.ts). One press
 * opens that session's Workroom window — an open window is focused, not duplicated (src/workroomPopoutClient.ts).
 * Shows nothing for a project with no running session. This Mac only; no remote DTO.
 */
import {useEffect, useRef, useState} from 'react';
import {launchChoiceLabel} from './hermesVariants';
import {PROJECT_ACTIVITY_CHIPS, type ProjectActivityChip} from './projectActivityModel';
import './ProjectActivityLine.css';

const agentName = (agent: string) => { try { return launchChoiceLabel(agent); } catch { return agent; } };
const chipText = (chip: ProjectActivityChip) => `${agentName(chip.agent)}${chip.worktree ? ` · ${chip.worktree}` : ''} · ${chip.presentation.label}`;

/** The sidebar row's dot: the first session in look-at order, one press to open it. */
export function ProjectActivityDot({projectName, chips, onOpen}: {projectName: string; chips: readonly ProjectActivityChip[] | undefined; onOpen(chip: ProjectActivityChip): void}) {
  const top = chips?.[0];
  if (!top) return null;
  const waiting = chips.filter(chip => chip.state === 'needs-answer').length;
  return <button type="button" className="project-activity-dot" data-testid="sidebar-project-activity" data-tone={top.presentation.tone} data-session-id={top.sessionId}
    aria-label={`${projectName} 작업 세션 ${chips.length}개${waiting ? ` · 응답 필요 ${waiting}` : ''} — ${chipText(top)} 열기`}
    title={chips.map(chipText).join('\n')}
    onClick={event => { event.stopPropagation(); onOpen(top); }}>
    <span aria-hidden="true"/>{chips.length > 1 ? <small aria-hidden="true">{chips.length}</small> : null}
  </button>;
}

/**
 * The project detail's line: up to four chips in look-at order, the rest behind 「외 N」 — a button that shows them all here
 * (and hands the focus to the first one it revealed), so a keyboard or screen reader reaches every session too.
 */
export function ProjectActivityLine({chips, onOpen}: {chips: readonly ProjectActivityChip[] | undefined; onOpen(chip: ProjectActivityChip): void}) {
  const [all, setAll] = useState(false);
  const revealed = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (all) revealed.current?.focus({preventScroll: true}); }, [all]);
  if (!chips?.length) return null;
  const shown = all ? chips : chips.slice(0, PROJECT_ACTIVITY_CHIPS), more = chips.length - shown.length;
  return <div className="project-activity-line" data-testid="project-activity-line" role="group" aria-label={`이 프로젝트의 작업 세션 ${chips.length}개`}>
    {shown.map((chip, index) => <button key={chip.sessionId} ref={index === PROJECT_ACTIVITY_CHIPS ? revealed : undefined} type="button" className="project-activity-chip" data-testid="project-activity-chip"
      data-tone={chip.presentation.tone} data-session-id={chip.sessionId} title={`${chipText(chip)} — 워크룸 창으로 열기`} onClick={() => onOpen(chip)}>
      <span className="project-activity-chip-dot" aria-hidden="true"/>{chipText(chip)}
    </button>)}
    {more > 0 && <button type="button" className="project-activity-more" data-testid="project-activity-more" aria-expanded="false"
      aria-label={`외 ${more} · 나머지 작업 세션 보기`} title={chips.slice(shown.length).map(chipText).join('\n')} onClick={() => setAll(true)}>외 {more}</button>}
  </div>;
}
