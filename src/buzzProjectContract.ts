import type { Lang } from "./i18n";

export const DEFAULT_BUZZ_RELAY_URL = "ws://localhost:3000";

const BUZZ_CHANNEL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isBuzzChannelId(input: unknown): boolean {
  return typeof input === "string" && BUZZ_CHANNEL_UUID_RE.test(input.trim());
}

export interface BuzzChannelSummary {
  channelId: string;
  name: string;
  description: string | null;
}

export function normalizeBuzzRelayUrl(input: unknown): string {
  const raw = typeof input === "string" && input.trim()
    ? input.trim()
    : DEFAULT_BUZZ_RELAY_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Buzz relay URL이 유효하지 않습니다.");
  }
  if (url.protocol === "http:") url.protocol = "ws:";
  else if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error("Buzz relay URL은 http(s):// 또는 ws(s):// 이어야 합니다.");
  }
  if (url.username || url.password) {
    throw new Error("Buzz relay URL에 인증정보를 넣지 마세요.");
  }
  if (url.search) throw new Error("Buzz relay URL에 query 값을 넣지 마세요.");
  if (url.hash) throw new Error("Buzz relay URL에 fragment 값을 넣지 마세요.");
  const normalizedPath = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${normalizedPath}`;
}

export function normalizeBuzzChannelId(input: unknown): string {
  const value = typeof input === "string" ? input.trim() : "";
  if (!isBuzzChannelId(value)) {
    throw new Error("Buzz channel ID는 UUID 형식이어야 합니다.");
  }
  return value.toLocaleLowerCase();
}

export function normalizeBuzzChannelName(input: unknown): string {
  const value = typeof input === "string"
    ? input.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim()
    : "";
  if (!value) throw new Error("Buzz 채널 이름이 필요합니다.");
  return Array.from(value).slice(0, 64).join("");
}

export function buildBuzzChannelCreateArgs(input: {
  name: unknown;
  description: unknown;
}): string[] {
  const name = normalizeBuzzChannelName(input.name);
  const description = typeof input.description === "string"
    ? input.description.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 240)
    : "";
  return [
    "channels", "create",
    "--name", name,
    "--type", "stream",
    "--visibility", "open",
    "--description", description,
  ];
}

function channelFromUnknown(value: unknown): BuzzChannelSummary | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const rawId = row.channel_id ?? row.channelId ?? row.id;
  let channelId: string;
  try {
    channelId = normalizeBuzzChannelId(rawId);
  } catch {
    return null;
  }
  const name = typeof row.name === "string" && row.name.trim()
    ? normalizeBuzzChannelName(row.name)
    : channelId;
  const description = typeof row.description === "string" && row.description.trim()
    ? row.description.trim()
    : null;
  return { channelId, name, description };
}

export function parseBuzzChannelListOutput(output: unknown): BuzzChannelSummary[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof output === "string" ? output : "");
  } catch {
    throw new Error("Buzz channel 목록 응답이 JSON이 아닙니다.");
  }
  const rows = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).channels)
      ? (parsed as { channels: unknown[] }).channels
      : null;
  if (!rows) throw new Error("Buzz channel 목록 응답 형식이 올바르지 않습니다.");
  return rows.map(channelFromUnknown).filter((item): item is BuzzChannelSummary => item !== null);
}

export function parseBuzzChannelCreateOutput(output: unknown): { channelId: string; accepted: boolean } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof output === "string" ? output : "");
  } catch {
    throw new Error("Buzz channel 생성 응답이 JSON이 아닙니다.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Buzz channel 생성 응답 형식이 올바르지 않습니다.");
  }
  const row = parsed as Record<string, unknown>;
  try {
    return {
      channelId: normalizeBuzzChannelId(row.channel_id ?? row.channelId),
      accepted: row.accepted === true,
    };
  } catch {
    throw new Error("Buzz channel 생성 응답에 유효한 channel_id가 없습니다.");
  }
}

/**
 * Why 「에포트 자동」 does not reach a Buzz channel (2026-12-13, read from the installed Buzz.app 0.5.20, read-only):
 * the channel's agents are run by the Buzz app itself (`buzz-acp`, an Agent Client Protocol pool it starts), not by a CLI
 * AgentsToZ starts, so there is no AgentsToZ CLI host and no start flag to pass. Their effort is a per-agent setting Buzz
 * saves (`persist_agent_effort_level`) and applies once when a session is created (`session/set_config_option`
 * thought_level) — a saved default for every channel of that agent, not a session-only choice, so the desktop-effort
 * picker path does not apply either. The Buzz dialog says this instead of staying silent.
 */
export const BUZZ_EFFORT_NOTE: Readonly<Record<Lang, string>> = {
  ko: "에포트 자동 조절은 Buzz 채널에 적용되지 않습니다. 채널의 에이전트는 Buzz 앱이 직접 실행하고, 강도는 Buzz 앱의 에이전트 설정에 저장된 값(세션을 시작할 때 한 번 적용)을 따릅니다. 아젠투지는 그 설정을 바꾸지 않습니다.",
  en: "Automatic effort does not apply to Buzz channels. The Buzz app runs the channel's agents itself, and they use the effort saved in that agent's settings in Buzz (applied once when a session starts). AgentsToZ does not change that setting.",
  ja: "推論レベルの自動調整は Buzz チャンネルには適用されません。チャンネルのエージェントは Buzz アプリが自分で実行し、Buzz のエージェント設定に保存されたレベル（セッション開始時に一度だけ適用）を使います。AgentsToZ はその設定を変更しません。",
  "zh-CN": "自动调整推理强度不适用于 Buzz 频道。频道中的智能体由 Buzz 应用自行运行，使用 Buzz 中该智能体设置里保存的强度（在会话开始时应用一次）。AgentsToZ 不会更改该设置。",
  es: "El esfuerzo automático no se aplica a los canales de Buzz. La app Buzz ejecuta ella misma los agentes del canal, que usan el esfuerzo guardado en la configuración de ese agente en Buzz (se aplica una vez al iniciar una sesión). AgentsToZ no cambia esa configuración.",
  fr: "L’effort automatique ne s’applique pas aux canaux Buzz. L’app Buzz exécute elle-même les agents du canal, qui utilisent l’effort enregistré dans les réglages de cet agent dans Buzz (appliqué une fois au début d’une session). AgentsToZ ne modifie pas ce réglage.",
  de: "Der automatische Denkaufwand gilt nicht für Buzz-Kanäle. Die Buzz-App führt die Agenten des Kanals selbst aus, und sie nutzen den in den Einstellungen dieses Agenten in Buzz gespeicherten Denkaufwand (einmal beim Start einer Sitzung angewendet). AgentsToZ ändert diese Einstellung nicht.",
};
