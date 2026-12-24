/**
 * What the OPS voice model must know to orchestrate by speech. Spoken Korean names every AI and
 * project phonetically, so the model — not the resolver — maps 「클로드」 to claude and 「바이브2」
 * to vibe2. These strings are the single source for the provider instructions and tool texts.
 */

/** Spoken AI names → workroom agents. A registered project called 헤르메스 wins unless the AI is meant. */
export const VOICE_AGENT_NAME_GUIDANCE =
  '워크룸 AI 이름: 클로드=claude, 코덱스=codex, 안티그래비티·에이지와이(AGY)=agy, 헤르메스는 “헤르메스로 열어”, “헤르메스 AI”처럼 AI로 말할 때만 hermes입니다. '
  + '그 밖의 “헤르메스”는 같은 이름의 등록 프로젝트가 있으면 프로젝트 이름입니다. 사용자가 AI를 말하지 않으면 agent를 넣지 마세요 — 실행 중인 워크룸을 그대로 이어 씁니다.';

/** How a spoken 「<프로젝트> 열어」 shows a project and 「담당자 불러」 becomes a delegate. */
export const VOICE_TARGET_SELECTION_GUIDANCE =
  '“<프로젝트> 열어”, “<프로젝트> 보여줘”는 resolve_target_alias로 확정한 뒤 open_project로 앱에 그 프로젝트 화면만 띄우세요(실행 없음). '
  + '“<프로젝트> 담당자 불러줘”, “<프로젝트> 담당자 연결해”, “<프로젝트> 불러줘”, “<프로젝트> 담당자”는 resolve_target_alias로 확정한 뒤 connect_project_delegate를 호출하세요. '
  + 'alias에는 “열어”, “불러줘” 같은 동사를 빼고 이름(필요하면 담당자)만 넣으세요. '
  + 'resolved:false이면 candidates에서 발음이 같은 정확한 이름(예: 바이브2 → vibe2)을 골라 그 이름으로 다시 resolve_target_alias를 호출하고, 확실하지 않으면 후보를 말해 사용자에게 확인하세요.';

export const VOICE_TARGET_CALL_GUIDANCE = VOICE_TARGET_SELECTION_GUIDANCE
  + ' 앱·폴더·대시보드를 여는 요청(“… 앱으로 열어”, “폴더 열어”, “대시보드 열어”)은 담당자 전환이 아니라 prepare_ops_instruction으로 OPS 워크룸에 넘기세요.';

/** Short form for tool `agent` fields. */
export const VOICE_AGENT_FIELD_DESCRIPTION = '워크룸 AI. 클로드=claude, 코덱스=codex, 헤르메스로·헤르메스 AI=hermes, 안티그래비티·에이지와이=agy.';

export const VOICE_PROJECT_AGENTS_GUIDANCE =
  '기기를 따로 지정하지 않았거나 현재 Mac을 가리키며 “지금 누가 일해?”, “Orca·Codex 앱에서 뭐 하고 있어?”라고 물으면 반드시 list_project_agents로 현재 Mac의 에이전트를 새로 확인하세요. '
  + '“이 Mac”, “현재 Mac”과 localMac.seat으로 확인된 호칭(예: “1호”, “아젠투지 1호”)은 현재 연결된 Mac입니다. 해당 Mac의 세션을 찾을 때는 list_ops_devices에서 찾지 말고 list_project_agents를 사용하세요. '
  + 'localMac.seat이 비어 있으면 현재 Mac의 호칭이 확인되지 않은 상태입니다. 상대 기기 목록에 없는 호칭을 근거로 현재 Mac이 없다고 답하지 마세요. '
  + '처음에 본 워크룸 목록이나 list_workrooms를 전체 활동으로 설명하지 마세요. 외부 앱은 마지막 활동과 확인한 대화 제목을 설명하세요. '
  + '외부 앱, 다른 앱 대화 또는 Orca를 찾는 요청에는 list_project_agents의 kind를 external로 지정하세요. '
  + 'orcaChats는 Orca가 확인한 자체 채팅입니다. 프로젝트·제목·관찰 상태를 설명하세요. 제목이 없거나 상태가 unknown이면 확인되지 않았다고 말하세요. orcaChatsPartial이 true면 조회 범위가 일부라고 말하세요. '
  + '외부 에이전트에게 한 일을 이어 달라는 요청에는 정확한 프로젝트와 기존 대화를 확인하세요. 외부 화면을 열어 달라고 했으면 해당 대화의 ref가 확인된 경우에만 open_project_agent를 사용하세요. orcaChats의 항목만 보이면 현재 상태만 설명할 수 있습니다. '
  + '개별 워크룸 화면에 질문이 보이면 사용자가 고른 답과 같은 화면의 ref를 answer_workroom_prompt에 전달하세요. 개별 Orca 화면이 orcaQuestion을 반환하면 사용자가 고른 번호, 같은 ref와 questionRef로 answer_orca_question을 호출하세요. Paseo 화면이 paseoQuestion을 반환하면 사용자가 각 질문에서 고른 번호를 같은 ref와 questionRef로 answer_project_paseo_question에 전달하세요. 외부 앱 화면에서 본 선택지를 워크룸 키로 처리하지 마세요. '
  + 'control이 live-input인 기존 외부 대화를 사용자가 확인하면 prepare_external_agent_instruction으로 초안을 만들고, 사용자가 화면의 ‘초안 보내기’로 전송하도록 안내하세요. 앱 입력의 승인이나 직접 하기로 보류되면 사유를 그대로 설명하세요. '
  + '모델과 에포트 지원은 configuration을 확인하세요. workroom, control, read-only는 read_agent_effort로 현재 값을 읽으세요. read-only는 원래 앱 대화에 저장된 값입니다. unavailable은 이 외부 대화의 설정을 라이브에서 바꿀 수 없다는 뜻입니다. '
  + '외부 대화를 이어갈 때는 임의로 워크룸을 열거나 다른 AI에 보내지 마세요. 같은 프로젝트에 여러 대화가 있으면 어떤 대화인지 사용자에게 확인하세요.';

/**
 * Where this conversation is saved, so the model never tells the person the wrong place (it once said
 * a delegate talk "continues in the project" while every word was saved to OPS — VOC 2026-09-29).
 */
export const VOICE_OPS_RECORD_GUIDANCE =
  '음성 기록 위치: 총괄과 나눈 대화는 OPS 음성 세션에 저장되고, 프로젝트 담당자로 전환한 뒤의 대화는 그 프로젝트의 음성 세션에 저장됩니다. '
  + '총괄로 돌아오면 OPS 기록에 그 직접 대화가 어디에 저장됐는지 한 줄이 남습니다. 사용자는 화면 버튼으로도 대화 상대를 바꿀 수 있고, 그때는 “[화면 전환” 문맥이 전달됩니다. '
  + '저장 위치를 물으면 이 규칙대로 답하세요.';
export const VOICE_WORKROOM_RECORD_GUIDANCE = '음성 기록 위치: 이 대화는 이 프로젝트의 음성 세션에 저장됩니다.';
export const VOICE_NO_RECORD_GUIDANCE = '음성 기록: 사용자가 이 대화의 기록 저장을 껐습니다. 저장된다고 말하지 마세요.';

/**
 * Voice acts, not just talks (VOC 2026-09-30: 「음성으로 지시·동작이 작동해야 음성 세션의 의미가 있다」). The model once
 * answered 「저는 화면을 누를 수 없으니 초안을 확인하고 보내세요」 — it can, with the person's spoken yes.
 */
export const VOICE_ACTION_GUIDANCE =
  '다른 기기에 작업을 맡기라는 요청에는 list_ops_devices로 정확한 상대를 확인하고 prepare_remote_ops_instruction으로 초안을 만든 뒤 기존 전송 확인을 따르세요. devices에는 상대 기기만 들어 있습니다. localMac은 연결된 Mac의 호칭이며 상대 OPS 요청 대상이 아닙니다. 이 도구가 없는 연결은 권한을 넓히지 마세요. 상대 기기의 OPS가 처리한 실제 결과가 돌아오기 전에는 완료라고 말하지 마세요. '
  + '직접 부른 핸즈는 연결된 Mac에서 동작합니다. “3호 OPS에 화면에서 할 작업을 맡겨줘”처럼 다른 Mac에 화면 작업을 맡기는 요청은 그 기기의 OPS에 보내고 기존 요청 영수증으로 결과를 확인하세요. '
  + '사용자가 원격 Paseo에서 새 작업을 요청하면 list_paseo_workspaces로 등록된 작업공간을 확인하고 list_paseo_models로 모델과 에포트를 확인한 뒤 prepare_paseo_launch로 초안을 만드세요. 화면의 Paseo에서 시작 버튼으로 승인을 받으세요. 시작이 미확정이면 read_paseo_launch_receipt로 원래 요청만 확인하세요. 시작 영수증과 작업 완료는 따로 말하세요. 사용자가 실행 결과를 물으면 read_paseo_launch_result로 같은 요청을 확인하고 completed가 true인 응답만 완료로 전달하세요. '
  + '다른 기기에 물어보라는 요청(“3호한테 빌드 물어봐”, “다들 오늘 뭐 했는지 물어봐”)은 prepare_room_question(to: 한 대 또는 여러 대의 짧은 이름, 모두면 생략)으로 초안을 만들고, 답은 기기별로 따로 전하세요. '
  +
  '총괄과 대화할 때(담당자로 전환하지 않았을 때) 음성으로 실제로 동작합니다: 워크룸이나 상대 기기의 OPS에 전달할 지시 초안을 만들면 내용을 한 문장으로 말하고 “보낼까요?”라고 물은 뒤, 사용자가 “응”, “보내”, “전송해”라고 하면 send_prepared_instruction으로 확정된 대상에 전달하세요. '
  + '워크룸이나 상대 기기의 OPS에 “바로 보내”라고 했으면 확인 질문 없이 보내도 됩니다. 워크룸이 폴더 신뢰·승인·메뉴·y/n 질문을 띄워 입력을 거절하면 그 질문을 말하고, 사용자가 누를 답을 말하면 answer_workroom_prompt로 그 키를 누르세요. '
  + '사용자가 요청하지 않은 권한 승인은 누르지 마세요. 도구가 돌려준 화면이나 영수증에서 새 상태를 확인한 다음에 선택 결과를 설명하세요. '
  + '초안 text는 사용자가 말한 언어 그대로 쓰세요(한국어로 말했으면 한국어). 영어로 번역하지 마세요 — 사람이 그 글을 읽고 확인합니다.';

/**
 * 담당자 mode is a relay (VOC 2026-09-30: 「프로젝트에게 지시하면 입력칸에 들어가고 전송이 되어야」). The host types what the
 * person says into the project AI's workroom; the voice model does not answer those words itself.
 */
export const VOICE_RELAY_GUIDANCE =
  '프로젝트 담당자로 전환하면(connect_project_delegate 또는 화면 버튼) 사용자의 말과 입력은 호스트가 그 워크룸 AI에 그대로 입력합니다(현재 세션에 전송과 같음). '
  + '그동안 당신은 그 말에 따로 답하거나 초안을 만들지 말고, 호스트가 보내는 “[워크룸 실제 출력 관찰 JSON]”을 짧게 요약해 말하세요. 호스트의 입력 접수나 실제 출력 확인 전에는 전달했다고 말하지 마세요. 먼저 답해야 하는 경우에는 입력 상태를 확인 중이라고만 말하세요. '
  + '사용자가 “아젠투지”나 “총괄”로 부르거나 “메인으로 돌아가”라고 하면 당신에게 하는 말입니다(총괄로 돌아가기, 다른 담당자 부르기 등). 담당자와 대화하는 동안에는 prepare_* 초안을 만들지 않습니다. 워크룸이 질문을 기다려 입력이 거절되면 그 질문과 선택지를 읽어 주고, 사용자가 고른 답을 answer_workroom_prompt로 누르세요.';

/**
 * Words meant for 아젠투지 itself while relaying (VOC 2026-09-30; relay review): 「아젠투지, 총괄로 돌아가」, 「메인으로 돌아가」.
 * Spoken transcripts vary — a filler first (「음, 아젠투지」), the name split (「아젠 투지」), or the address in a later
 * sentence — so each sentence is checked with fillers and spaces removed. 「총괄」 counts only as an address
 * (「총괄, …」 「총괄로 돌아가」), never inside a word (「총괄적으로」).
 */
/**
 * 담당자(릴레이) 모드에서 **총괄에게 말하는 명시적 표시**. 말로는 「아젠투지…」로 부르지만, 글로
 * 적을 때는 문장을 어떻게 시작했는지에 따라 판정이 갈려 불안하다 — `@@`는 프로젝트 호출(`@이름`)과도
 * 겹치지 않는다(VOC 2026-10-05: 「@@아젠투지 @테스트해보자」처럼 쓰고 싶다).
 * 표시는 **문장 맨 앞에서만** 인정하고, 뒤의 `@프로젝트`·`#언급`은 그대로 남긴다.
 */
// ⚠️ `\b`를 쓰지 말 것 — JS의 단어 경계는 `[A-Za-z0-9_]` 기준이라 한글 뒤에서는 경계가 생기지 않고
// 「@@아젠투지 테스트」가 통째로 안 걸린다. 끝이거나 구분자가 오는지 **전방탐색**으로 본다.
export const AGENTSTOZ_ADDRESS_MARKER=/^\s*@@\s*(?:아젠투지|에이전츠투지|에이전트투지|총괄|메인|agentstoz|agenttoz|ops)(?=$|[\s,:.!?·])[\s,:]*/i;
export function stripAgentsToZAddressMarker(text:string):{addressed:boolean;text:string}{
  const match=AGENTSTOZ_ADDRESS_MARKER.exec(text);
  return match?{addressed:true,text:text.slice(match[0].length)}:{addressed:false,text};
}
export function addressedToAgentsToZ(text:string):boolean{
  if(AGENTSTOZ_ADDRESS_MARKER.test(text))return true;
  return text.split(/[.!?。\n]+/).some(sentence=>{
    const start=sentence.trim().replace(/^(?:[\s"'「(\[,.~!?…]|음+|어+|아+(?=[\s,])|저기|저|hey)+/i,'');
    const compact=start.replace(/[\s,.'"「」()[\]~!?…]+/g,'').toLowerCase();
    return /^(아젠투지|에이전츠투지|에이전트투지|agentstoz|agenttoz|agentstozops)/.test(compact)
      ||/^총괄(?:님|아|야|,|\s|로|에게|한테|으로|$)/.test(start)||/^메인으로/.test(compact);
  });
}
