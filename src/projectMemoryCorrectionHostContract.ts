import type {CorrectionRelatednessCounts} from './projectMemoryCorrectionOutcome';

export interface CorrectionTaskExposure {
 memoryId:string;contextHash:string;sourceWithheld:boolean;
 /** The outcome protocol the relatedness counts were taken for; absent on exposures recorded before it existed. */
 protocolVersion?:number;
 /** relatedness: query-term counts only (never the terms) — the task text must not enter the durable receipt. */
 entries:{entryKey:string;contentVersionHash:string;reportIds:string[];relatedness?:CorrectionRelatednessCounts}[];
}
/**
 * The ordinary memory entries the host delivered with one submission (src/projectMemoryTaskOutcome.ts). A separate
 * receipt from `CorrectionTaskExposure`, so the correction-outcome protocol and its readers never see it. Ids and
 * version hashes only — never task or memory text.
 */
export interface TaskMemoryExposure {
 memoryId:string;contextHash:string;protocolVersion:number;
 entries:{entryKey:string;contentVersionHash:string}[];
}
export interface CorrectionTaskGuidance {text:string;exposure:CorrectionTaskExposure;validate():void}
/** What the host appends to one whole-request submission: corrections, related memory, or both — each with its receipt. */
export interface ProjectTaskGuidance {
 text:string;exposure?:CorrectionTaskExposure;memoryExposure?:TaskMemoryExposure;memoryTitles?:readonly string[];validate():void;
 /** The same guidance without the memory part (null when nothing else is left), for a request that would not fit with it. */
 withoutMemory?():ProjectTaskGuidance|null;
}
