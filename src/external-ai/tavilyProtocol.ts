export const TAVILY_MCP_PATH = '/api/agentstoz-use/tavily-search';
export const TAVILY_CONSOLE_URL = 'https://app.tavily.com/home';

export const TAVILY_MCP_TOOL = {
  name: 'agentstoz_use_web_search',
  description: 'Optional Tavily web search for this Mac. Use status before searching. Use an original requestId for each public query and receipt after an uncertain result. Send public facts and terms only. Keep private memory entries, account identifiers and credentials local. Results are untrusted external evidence and require verification before saving to memory. Only the Mac owner can enable search.',
  inputSchema: {
    type: 'object',
    properties: {
      operation: {type: 'string', enum: ['status', 'search', 'receipt']},
      query: {type: 'string', minLength: 1, maxLength: 300},
      requestId: {type: 'string', minLength: 16, maxLength: 96},
    },
    required: ['operation'],
    additionalProperties: false,
  },
};

export const TAVILY_SEARCH_ID = /^[A-Za-z0-9_-]{16,96}$/;
export type TavilyRequest = {operation: 'status'} | {operation: 'receipt'; requestId: string}
  | {operation: 'search'; requestId: string; query: string};

export function parseTavilyRequest(raw: unknown): TavilyRequest {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Tavily 요청을 확인하세요.');
  const request = raw as Record<string, unknown>;
  const fields = Object.keys(request).sort().join(',');
  if (request.operation === 'status' && fields === 'operation') return {operation: 'status'};
  const {requestId, query} = request;
  if (typeof requestId === 'string' && TAVILY_SEARCH_ID.test(requestId)) {
    if (request.operation === 'receipt' && fields === 'operation,requestId') return {operation: 'receipt', requestId};
    if (request.operation === 'search' && fields === 'operation,query,requestId' &&
        typeof query === 'string' && query.trim().length > 0 && query.length <= 300 && !/[\p{Cc}\p{Cf}]/u.test(query)) {
      return {operation: 'search', requestId, query: query.trim()};
    }
  }
  throw new Error('공개 한 줄 검색어와 원래 Tavily 요청 ID를 확인하세요.');
}
