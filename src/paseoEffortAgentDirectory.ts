import type {PaseoAgent, PaseoAgentListOptions, PaseoAgentListResult} from '@getpaseo/client';
import {PASEO_AGENT_ID} from './livePaseoDesktop';

const PAGE_SIZE = 200;
const PAGE_LIMIT = 3;
type ReadPage = (options: PaseoAgentListOptions) => Promise<Pick<PaseoAgentListResult, 'entries' | 'pageInfo'>>;

/** A partial directory cannot establish that a title or provider session is unique. */
export async function readPaseoEffortAgents(readPage: ReadPage, current: () => boolean): Promise<PaseoAgent[] | null> {
  const agents: PaseoAgent[] = [];
  const agentIds = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < PAGE_LIMIT && current(); page++) {
    const {entries, pageInfo} = await readPage({
      filter: {includeArchived: false, includeBackground: false, includeInternal: false},
      // A message arriving during the read should not change a conversation's order.
      sort: [{key: 'created_at', direction: 'desc'}],
      page: {limit: PAGE_SIZE, cursor},
    });
    if (!current() || !pageInfo || entries.length > PAGE_SIZE) return null;
    for (const {agent} of entries) {
      if (!PASEO_AGENT_ID.test(agent.id) || agentIds.has(agent.id)) return null;
      agentIds.add(agent.id);
      if (!agent.archivedAt && !agent.internal && !agent.background) agents.push(agent);
    }
    if (pageInfo.hasMore === false) return agents;
    const nextCursor = pageInfo.nextCursor;
    if (!entries.length || !nextCursor || cursors.has(nextCursor)) return null;
    cursors.add(nextCursor);
    cursor = nextCursor;
  }
  return null;
}
