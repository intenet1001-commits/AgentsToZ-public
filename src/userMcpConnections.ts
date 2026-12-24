export const USER_MCP_PATH = '/api/agent-runtime/user-mcp';

const prefix = 'atz_user_';
const connectorName = /^[a-z][a-z0-9_-]{0,39}$/;
const tokenVariable = /^[A-Z][A-Z0-9_]{0,79}$/;

export interface UserMcpConnection {
  name: string;
  url: string;
  bearerVariable?: string;
  active: boolean;
}

type ConnectionInput = { name: string; url: string; bearerVariable?: string };
type ConnectionRequest = { operation: 'list' } | ({ operation: 'add' | 'remove' } & ConnectionInput);
type ConnectionList = { connections: UserMcpConnection[] };
type CommandResult = { exitCode: number; stdout: string };

function endpoint(value: unknown): string {
  const invalidAddress = 'MCP 서버의 HTTPS 주소를 입력하세요.';
  if (typeof value !== 'string' || !value.length || value.length > 2048 || /[\x00-\x20\x7f]/.test(value)) {
    throw Error(invalidAddress);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw Error(invalidAddress);
  }
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const hasSecretQuery = [...url.searchParams.keys()].some(name => /token|secret|password|api[_-]?key|signature/i.test(name));
  if ((!loopback && url.protocol !== 'https:') || url.username || url.password || url.hash || hasSecretQuery) {
    throw Error('인증 정보를 뺀 HTTPS 주소를 입력하세요. 같은 기기의 테스트 서버는 HTTP 주소도 사용할 수 있습니다.');
  }
  return url.href;
}

function parse(value: unknown): ConnectionRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Error('MCP 연결 요청을 확인하세요.');
  }
  const { operation, name, url, bearerVariable } = value as Record<string, unknown>;
  const keys = Object.keys(value);
  if (operation === 'list' && keys.length === 1) return { operation };
  if (operation !== 'add' && operation !== 'remove') throw Error('MCP 연결 요청을 확인하세요.');

  const allowedKeys = operation === 'add' ? ['operation', 'name', 'url', 'bearerVariable'] : ['operation', 'name', 'url'];
  if (keys.some(key => !allowedKeys.includes(key))) throw Error('MCP 연결 요청을 확인하세요.');
  if (typeof name !== 'string' || !connectorName.test(name)) {
    throw Error('MCP 이름은 영문 소문자로 시작하고 소문자·숫자·하이픈·밑줄을 사용하세요.');
  }
  if (bearerVariable !== undefined && (typeof bearerVariable !== 'string' || !tokenVariable.test(bearerVariable))) {
    throw Error('토큰 환경 변수는 대문자로 시작하고 대문자·숫자·밑줄을 사용하세요.');
  }
  return {
    operation,
    name,
    url: endpoint(url),
    ...(typeof bearerVariable === 'string' ? { bearerVariable } : {}),
  };
}

function installed(stdout: string): ConnectionList & { names: Set<string> } {
  const invalidList = 'Codex의 MCP 설정을 읽지 못했습니다.';
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    throw Error(invalidList);
  }
  if (!Array.isArray(value)) throw Error(invalidList);

  const names = new Set<string>();
  const connections: UserMcpConnection[] = [];
  for (const row of value) {
    if (typeof row?.name !== 'string') continue;
    names.add(row.name);
    if (!row.name.startsWith(prefix) || row.transport?.type !== 'streamable_http') continue;
    const name = row.name.slice(prefix.length);
    if (!connectorName.test(name)) continue;

    try {
      const variable = row.transport.bearer_token_env_var;
      connections.push({
        name,
        url: endpoint(row.transport.url),
        active: row.enabled === true,
        ...(typeof variable === 'string' && tokenVariable.test(variable) ? { bearerVariable: variable } : {}),
      });
    } catch {
      // Existing configurations may contain credentials. Keep them out of this list.
    }
  }
  return { names, connections };
}

/** Only reserved, user-configured HTTP connections are written through Codex's native CLI. */
export class UserMcpConnections {
  #tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly run: (args: string[]) => Promise<CommandResult>) {}

  perform(value: unknown): Promise<ConnectionList> {
    const request = parse(value);
    const work = this.#tail.then(async () => {
      const current = await this.#read();
      if (request.operation === 'list') return { connections: current.connections };

      const name = prefix + request.name;
      const existing = current.connections.find(row => row.name === request.name);
      if (request.operation === 'add') {
        if (existing?.active && existing.url === request.url && existing.bearerVariable === request.bearerVariable) {
          return { connections: current.connections };
        }
        if (current.names.has(name)) throw Error('같은 이름의 연결이 이미 있습니다. 다른 이름을 입력하세요.');
        const args = ['mcp', 'add', name, '--url', request.url];
        if (request.bearerVariable) args.push('--bearer-token-env-var', request.bearerVariable);
        await this.#execute(args);
      } else {
        if (!existing || existing.url !== request.url) throw Error('연결이 변경됐습니다. 목록을 새로고침하세요.');
        await this.#execute(['mcp', 'remove', name]);
      }

      const after = await this.#read();
      const applied = after.connections.find(row => row.name === request.name);
      const verified = request.operation === 'remove'
        ? !after.names.has(name)
        : applied?.active && applied.url === request.url && applied.bearerVariable === request.bearerVariable;
      if (!verified) throw Error('Codex 설정의 적용 결과를 확인하지 못했습니다. 목록을 새로고침하세요.');
      return { connections: after.connections };
    });
    this.#tail = work.catch(() => undefined);
    return work;
  }

  async #execute(args: string[]) {
    const result = await this.run(args).catch(() => {
      throw Error('Codex에 MCP 설정을 요청하지 못했습니다.');
    });
    if (result.exitCode !== 0) throw Error('Codex가 MCP 설정을 적용하지 못했습니다.');
    return result.stdout;
  }

  async #read() {
    return installed(await this.#execute(['mcp', 'list', '--json']));
  }
}
