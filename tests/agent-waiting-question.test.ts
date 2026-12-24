import {expect,test} from 'bun:test';
import {observedWaitingQuestion,waitingQuestionKind,waitingQuestionNotice} from '../src/agentWaitingQuestion';

test('screens are named by what they wait for',()=>{
 expect(waitingQuestionKind('Hooks need review / 12 hooks are new or changed. / 2. Trust all and continue')).toBe('hooks');
 expect(waitingQuestionKind('Do you trust the files in this folder? 1. Yes, proceed')).toBe('folder-trust');
 expect(waitingQuestionKind('Please log in to continue')).toBe('login');
 expect(waitingQuestionKind('Allow command? 1. Yes 2. No')).toBe('approval');
 expect(waitingQuestionKind('Pick a model › 1. gpt 2. other')).toBe('question');
});

test('only an observation that says it waits carries a question, bounded and on one line',()=>{
 expect(observedWaitingQuestion({output:'x'})).toBeNull();
 expect(observedWaitingQuestion({awaitingAnswer:true,question:'   '})).toBeNull();
 expect(observedWaitingQuestion({awaitingAnswer:true,question:'a\n\nb'})).toBe('a b');
 expect(observedWaitingQuestion({awaitingAnswer:true,question:'x'.repeat(500)})!.length).toBe(300);
});

test('the notice names the session and leaves the answer to the person',()=>{
 const notice=waitingQuestionNotice('노래 · Codex','Hooks need review');
 expect(notice).toBe('노래 · Codex · 훅 신뢰 확인을 기다려요 — 워크룸 화면에서 직접 답하거나 번호를 말해 주세요.');
});
