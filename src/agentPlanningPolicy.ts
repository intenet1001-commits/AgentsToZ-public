export const AGENT_PLANNING_POLICY = `## Planning in hours

- When asked for a work plan, use hours for the schedule and estimated effort. Use minutes for steps that take less than an hour.
- Put steps in execution order and give each a duration and an observable outcome. Show which steps can run in parallel. Give a total elapsed-time estimate or range that accounts for those parallel steps and any known waits.
- Label uncertain estimates and identify dependencies that can change them. Honor dates, time units, or a different format that the person explicitly requests.`;
