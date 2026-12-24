/**
 * Words the phone's 아젠투지봇 screen uses to say whose bots these are (persona audit 2026-12-16, P4).
 *
 * On the phone, 「이 기기」 is the phone itself — but the bots live and run on the connected Mac. So the entry and the screen
 * name that Mac with the name the phone already has (`status.hostName`), and fall back to 「Mac」 when no name came in.
 * Browser-safe, no reads.
 */
const macName=(hostName:string|null|undefined)=>{
  const name=typeof hostName==='string'?hostName.replace(/\s+/g,' ').trim():'';
  return name||'Mac';
};

/** 「1호의 봇」 — the phone's entry and the bot list's heading. */
export function remoteBotsLabel(hostName:string|null|undefined):string{
  return `${macName(hostName)}의 봇`;
}

/** One line under the heading: where the listed bots run. */
export function remoteBotsHostLine(hostName:string|null|undefined):string{
  return `이 봇들은 「${macName(hostName)}」에서 실행됩니다.`;
}

/**
 * The empty list, with the next step (docs/claude/mcp-ops.md, mobile bot chat; src/mobileBotChatHost.ts `controlId`): a bot is
 * listed when the phone has the bot-chat permission and the bot's project — a general bot's project is the OPS project.
 */
export function remoteBotsEmptyText(hostName:string|null|undefined):string{
  const mac=macName(hostName);
  return `${mac}에서 이 휴대폰에 허용된 봇이 없습니다. ${mac}의 「화면 등록」 또는 「QR 연결 관리」에서 이 휴대폰에 아젠투지봇 대화 권한과 봇의 프로젝트를 허용하세요. 범용 봇은 OPS 프로젝트를 허용해야 보입니다.`;
}

/**
 * A send whose outcome is unknown (the answer was lost): only a check is offered, never a resend — the Mac may have it.
 * (Same-ID rule, CLAUDE.md: an unknown outcome is not sent again automatically.)
 */
export const BOT_SEND_UNKNOWN_TEXT='Mac이 받았는지 아직 모릅니다. 다시 보내지 말고 「전송 결과 확인」으로 먼저 확인하세요.';

/**
 * The Mac answered that it has no record of that request yet. Only now is 「같은 요청 다시 보내기」 offered, and it carries the
 * original request ID: the Mac writes one request ID once (src/agentstozBotConversations.ts `send`), so a late original and the
 * resend do not become two messages.
 */
export const BOT_SEND_MISSING_TEXT='Mac에 아직 이 전송 기록이 없습니다. 「같은 요청 다시 보내기」는 처음과 같은 요청 번호로 보내므로 Mac에 두 번 기록되지 않습니다.';
