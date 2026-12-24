import {expect, test} from 'bun:test';
import {routineRunsBefore} from '../src/AgentsToZBotRoutinesPanel';

test('the routine form says how many times a repeat runs before its end date (persona audit P8)', () => {
  expect(routineRunsBefore({first: '2026-12-17T09:00', repeat: 'daily', until: '2026-12-23'})?.count).toBe(7);
  expect(routineRunsBefore({first: '2026-12-17T09:00', repeat: 'weekly', until: '2026-12-31'})?.count).toBe(3);
  expect(routineRunsBefore({first: '2026-12-17T09:00', repeat: 'daily', until: '2026-12-10'})).toBeNull();
});
