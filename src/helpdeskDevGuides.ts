/** Reviewed product support learned in AgentsToZ DEV. Bundled into the FAQ and assistant prompt. */
const githubRecovery = {
  id: 'dev-github-recovery',
  question: 'GitHub 가입이나 로그인 화면에서 막혔어요',
  title: 'GitHub 홈에서 로그인 이어가기',
  text: 'GitHub 계정이 없으면 공식 가입 화면의 「Continue with Google」에서 가입할 Google 계정을 고르세요. GitHub 사용자 이름·국가·약관을 확인하고 계정을 만들면 대시보드에 새 사용자 이름이 표시됩니다. 이메일로도 가입할 수 있습니다. GitHub CLI 카드에 「설치 확인 · GitHub 연결 가능」이 표시되면 「GitHub 계정 연결」을 누르고 공식 화면에서 코드를 승인하세요. 앱에서 「GitHub 연결 확인」이 표시되는지 확인하세요. 아젠투지 브라우저에 GitHub 연결 오류가 나오면 오류 카드의 「GitHub 홈 열기」를 사용하세요. 「공식 화면인지 확인하지 못했습니다」가 보이면 공식 GitHub 화면을 연 뒤 헬프데스크에서 「현재 화면 다시 확인」을 누르세요. GitHub의 로그인과 본인 인증을 마친 뒤 헬프데스크에서 프로젝트의 연결 계정과 저장소를 확인하세요.',
  action: 'github',
  label: 'GitHub 가입·프로젝트 연결',
  source: 'docs/claude/helpdesk-assist.md',
} as const;

const helpdeskAiReply = {
  id: 'dev-helpdesk-ai-reply',
  question: '헬프데스크에서 AI 연결은 확인되는데 답변이 안 와요',
  title: '헬프데스크의 AI 연결과 답변 확인하기',
  text: '질문 아래에서 사용할 AI를 골라 「AI 연결 확인」을 누르세요. 「계정 연결 필요」가 나오면 「AI 연결하기」에서 공식 로그인을 완료합니다. 「연결 확인됨」이 나오면 짧은 사용법 질문을 보내고, 같은 질문 아래에 실제 AI 답변이 표시되는지 확인하세요. 답변이 실패하면 기존 질문이 보존됩니다. 연결을 다시 확인한 뒤에도 실패하면 비밀값을 뺀 오류와 앱 버전을 알려 주세요.',
  action: 'report',
  label: '오류 신고·개선 요청',
  source: 'docs/claude/helpdesk-assist.md',
} as const;

const mailSetup = {
  id: 'dev-mail-setup',
  question: 'Gmail·네이버 앱 비밀번호를 만들었는데 메일함 목록에 안 보여요',
  title: '발급한 앱 비밀번호로 메일함 등록하기',
  text: '선택 사항입니다. 메일함 등록과 앱 비밀번호는 AI가 인증 메일 코드를 혼자 읽어 로그인할 때만 필요하고, 사람이 직접 로그인하면 아젠투지 브라우저의 그 프로필에 로그인이 그대로 유지됩니다. 등록하려면 메일함 주소를 한 줄에 하나씩 적고 「하나씩 등록 시작」을 누르세요. Gmail은 Google 계정 선택 화면에서 등록할 주소를 선택하고, 네이버는 메일 설정에서 IMAP을 켠 뒤 해당 계정의 앱 비밀번호를 준비하세요. 이미 발급한 값이 있다면 「앱 비밀번호가 준비됐어요 → 보안 창에서 등록·연결 확인」으로 바로 진행합니다. 주소에 맞는 앱 비밀번호를 Mac 보안 창에 붙여넣으면 목록에서 저장 상태와 서버 연결 결과를 확인할 수 있습니다.',
  action: 'mail',
  label: '메일함 등록 도움받기',
  source: 'src/MailAccountsPanel.tsx',
} as const;

const autoReport = {
  id: 'dev-auto-report',
  question: '앱 오류를 개발자에게 자동으로 보내고 싶어요',
  title: '자동 오류 보고 켜기',
  text: '「개발자에게 로그 보내기」에서 「동의하고 자동 보고 켜기」를 한 번 누르세요. 이후 앱 오류가 발생하면 오류 종류, 코드 위치, 앱 빌드, 운영체제를 개발자에게 보냅니다. 같은 화면에서 끌 수 있습니다. 최근 로그 전체를 보내려면 직접 내용을 확인한 뒤 보내세요.',
  action: 'developer-log',
  label: '자동 오류 보고 설정 열기',
  source: 'docs/claude/voc-and-deploy.md',
} as const;

const memoryProjectImport = {
  id: 'dev-memory-project-import',
  question: '장기기억에서 프로젝트를 가져오고 싶어요',
  title: '장기기억과 함께 프로젝트 가져오기',
  text: '「프로젝트 추가 → 장기기억에서 가져오기」에서 이름이나 GitHub 주소로 장기기억을 찾으세요. GitHub 저장소가 연결된 장기기억과 작업 루트를 고른 뒤 「등록 상태·추가 계획 확인」을 누르세요. 저장소가 연결되지 않은 기억은 기존 등록 상태를 확인할 수 있습니다. 새로 가져오려면 원본 장기기억에 GitHub 주소를 연결한 뒤 프로젝트 추가를 다시 여세요. 등록 폴더를 확인하지 못했다면 Finder에서 그 폴더의 장기기억 설정 파일을 열 수 있는지 확인하세요. 클라우드에만 있는 파일을 내려받은 뒤 계획을 다시 확인하세요. 완료 후 프로젝트 목록에서 새 항목을 열고 기존 장기기억이 연결됐는지 확인하세요.',
  action: 'projects',
  label: '프로젝트 목록 열기',
  source: 'docs/claude/helpdesk-assist.md',
} as const;

const firstLocalProject = {
  id: 'dev-first-local-project',
  question: '새 Mac에서 Git 오류로 첫 프로젝트를 만들지 못했어요',
  title: 'Git 없이 첫 프로젝트 시작하기',
  text: '헬프데스크의 「처음 설치해요 → 로컬 프로젝트부터 시작」에서 폴더를 고르세요. 앞선 시도에서 폴더가 생겼다면 「기존 폴더 등록」에서 그 폴더를 골라 「Git 없이 등록」을 선택합니다. 폴더가 없다면 「새 폴더 만들기」에서 바로 만들 수 있습니다. 로컬에서 시작하려면 GitHub 주소를 비워두세요. 프로젝트 이름에 공백이 있어도 등록할 수 있습니다. 이름이 비슷한 폴더가 여러 개이면 선택 창에서 전체 경로를 확인하세요. 등록을 마치면 해당 프로젝트 화면이 열립니다. AI 하나를 연결한 뒤 「워크룸에서 작업」을 누르면 그 폴더에서 첫 작업을 시작할 수 있어요. Git이 필요한 작업은 헬프데스크의 「프로그램」에서 Apple 개발자 도구를 준비한 뒤 해당 프로젝트에서 이어가세요.',
  action: 'projects',
  label: '프로젝트 목록 열기',
  source: 'docs/user-guide/HELPDESK.md',
} as const;

const projectFolderAccess = {
  id: 'dev-project-folder-access',
  question: '터미널에서 프로젝트 폴더를 열 때 Operation not permitted가 떠요',
  title: 'Mac에서 프로젝트 폴더 접근 확인하기',
  text: 'Finder에서 등록한 폴더가 열리는지 확인하세요. 프로젝트가 데스크탑, 문서, 다운로드 등에 있으면 Mac의 「시스템 설정 → 개인정보 보호 및 보안 → 파일 및 폴더」를 여세요. 앱에서 오류가 나면 AgentsToZ, 터미널에서 오류가 나면 그 명령을 시작한 앱을 찾아 해당 위치의 접근을 확인하세요. 필요한 경우 그 위치만 허용하고 원래 프로젝트에서 같은 검사를 다시 실행하세요. 서비스의 실제 응답이나 CLI 상태가 표시되면 해당 검사가 끝난 것입니다.',
  action: 'projects',
  label: '프로젝트 목록 열기',
  source: 'docs/claude/helpdesk-assist.md',
} as const;

const projectGitLookup = {
  id: 'dev-project-git-lookup',
  question: 'Git에서 현재 프로젝트를 확인하지 못했습니다',
  title: '워크룸의 Git 프로젝트 다시 확인하기',
  text: '아젠투지 프로젝트 목록에서 등록된 폴더를 찾아 해당 워크룸 또는 터미널을 여세요. 그 폴더에서 git rev-parse --show-toplevel로 현재 경로를 확인하세요. 워크트리라면 git worktree list로 연결된 기본 폴더도 확인하세요. 경로가 맞고 Git 조회가 끝나면 원래 명령을 다시 실행하고 프로젝트에 연결된 CLI 계정으로 결과가 돌아오는지 확인하세요.',
  action: 'projects',
  label: '프로젝트 목록 열기',
  source: 'docs/platform-cli-accounts.md',
} as const;

const bookmarkLocalAndCloud = {
  id: 'dev-bookmark-local-and-cloud',
  question: '북마크 히스토리에 Supabase 설정이 없다고 나와요',
  title: '로컬 북마크와 클라우드 히스토리 사용하기',
  text: '「북마크 → 북마크 추가」에서 이름과 URL을 저장하면 목록과 검색에 바로 표시됩니다. 창이 좁을 때는 북마크 행 끝의 「⋯」를 눌러 고정, 수정, 삭제를 엽니다. 「히스토리」는 Supabase에 올린 북마크의 기록을 보여 줍니다. 「Supabase 설정이 없습니다」가 나오면 동기화 설정에서 사용할 프로젝트를 연결한 뒤 클라우드 올리기 기록을 확인하세요.',
  action: 'setup',
  label: 'Supabase 동기화 설정 열기',
  source: 'src/PortalManager.tsx',
} as const;

const remoteTeamsSetup = {
  id: 'dev-remote-teams-setup',
  question: 'Mac 두 대에서 원격 Teams 작업을 하려면 어떻게 등록하나요?',
  title: '원격 Teams 등록과 허용 프로젝트 확인하기',
  text: '보내는 기기와 받는 기기에서 「커뮤니티 입장·승인 → AgentsToZ Viewer 열기」를 누르세요. Viewer의 「커뮤니티 기기 등록·승인…」에서 「Teams 작업」을 선택해 등록하고 관리 기기의 승인을 받으세요. 받는 기기에서 「도구 및 설정 → 화면 공유·원격 접속 → Teams 원격 작업 허용 프로젝트」를 열고 「현재 허용 상태 다시 읽기」를 누르세요. 작업을 받을 프로젝트를 선택하고 저장하세요. 보내는 기기에서 Teams에 등록된 상대 기기와 허용 프로젝트가 모두 조회되는지 확인하세요. 두 기기의 Teams가 Git 비교를 지원하면, 에이전트에게 허용 프로젝트와 리더의 기준 커밋이 일치하는지, 시작을 막는 변경이 있는지 먼저 확인해 달라고 하세요. 지원을 확인하지 못하면 받는 기기의 앱 버전과 프로젝트 허용 상태를 확인하세요. 시험 작업을 맡겼다면 원래 요청에서 그 기기와 프로젝트의 완료 결과까지 확인하세요.',
  action: 'dialogue',
  label: '커뮤니티 입장·승인 열기',
  source: 'src/RemoteTeamsPermissions.tsx',
} as const;

const desktopChatEntry = {
  id: 'dev-desktop-chat-entry',
  question: '아젠투지 대화나 아젠투지봇은 어디서 열 수 있나요?',
  title: '사이드바에서 대화 열기',
  text: 'Mac이나 Windows 데스크톱 앱의 왼쪽 사이드바에서 「아젠투지 대화」를 열고 「이 기기의 봇」에서 봇을 선택하세요. 옆의 「아젠투지봇」도 같은 대화창을 엽니다. 봇 대화를 열어 둔 상태에서 다시 누르면 같은 대화와 초안이 표시됩니다. 새 봇은 「봇 만들기」에서 이름과 실행 설정을 선택해 만드세요. 만든 봇 이름이 같은 창에 나타나고 작성 칸이 열리면 대화를 시작할 수 있습니다. 기기별 방을 보고 돌아오면 같은 봇의 대화와 작성 중이던 글을 확인할 수 있습니다. 보내고 응답을 받지 못했다면 같은 봇의 「전송 결과 확인」을 누르세요. 창을 다시 연 뒤에도 이미 기록된 메시지가 있으면 원래 대화를 엽니다. 워크룸의 아젠투지 대화에서 응답이 끊겼다면 「같은 요청 다시 보내기」를 누르고 해당 방에서 메시지를 확인하세요. 대화 연결이 바뀌었으면 현재 방과 초안을 확인한 뒤 「이 방에서 새 전송 준비」를 선택하세요.',
  action: 'projects',
  label: '프로젝트 목록 열기',
  source: 'docs/claude/community.md',
} as const;

const communityEntry = {
  id: 'dev-community-entry',
  question: '각 기기에서 아젠투지 커뮤니티에 어떻게 입장하나요?',
  title: '이 기기에서 커뮤니티 입장하기',
  text: '같은 운영 프로필에 연결된 각 Mac 또는 Windows의 AgentsToZ 앱에서 「커뮤니티 입장·승인」을 여세요. 처음에는 Supabase 저장 동의를 체크하고 「아젠투지 대화 입장」을 누르세요. 이 기기의 아젠투지(OPS) 대화 등록과 입장이 이어서 진행됩니다. 「아젠투지 대화 참여 중」과 참여 기기 목록이 표시되면 입장한 것입니다. 화면 보기·OPS 수신·Teams를 설정할 때는 AgentsToZ Viewer의 기능 등록을 이용하세요.',
  action: 'dialogue',
  label: '커뮤니티 입장·승인 열기',
  source: 'docs/claude/community.md',
} as const;

const windowsTeamsReceiving = {
  id: 'dev-windows-teams-receiving',
  question: 'Windows에서 Teams 작업을 받으려면 어떻게 등록하나요?',
  title: 'Windows에서 OPS 수신 준비하기',
  text: '원격 컴퓨터 유즈는 macOS의 AgentsToZ Control에서 지원합니다. Windows에 작업을 맡길 때는 아젠투지 대화의 OPS 또는 Teams를 사용합니다. Windows 앱의 왼쪽 사이드바에서 「아젠투지 대화」를 여세요. 이전 버전에서는 「아젠투지 호출 → 음성 설정 → 아젠투지 대화」에서 열 수 있습니다. 「이 기기 → 이 PC의 OPS 수신 설정」에서 등록 상태를 확인하고 Viewer를 열 수 있습니다. 이 설정이나 Windows Viewer에서 상태를 읽지 못하면 같은 화면의 「다시 확인」을 누르세요. Viewer가 화면 보기 등록만 보여 주면 OPS 등록 요청이 필요합니다. 등록 화면이 열리면 「OPS 등록 요청」을 눌러 Windows Hello로 본인 확인을 마치세요. TPM 키 준비 권한 오류(0x80090010)가 표시되면 해당 수정이 포함된 서명 설치본으로 앱과 권한 서비스를 함께 업데이트한 뒤 같은 Viewer에서 「OPS 등록 요청」을 다시 확인하세요. Viewer에 표시된 승인 기한까지 관리 Mac의 AgentsToZ Viewer 또는 관리 휴대폰의 「커뮤니티 기기 승인」에서 해당 기기의 등록 요청을 여세요. 관리 기기가 코드 비교를 요청하면 두 화면의 등록 코드가 같은지 확인한 뒤 승인하세요. 같은 Windows Viewer에서 「OPS 수신 활성화」를 누르고 Windows Hello를 완료하세요. 승인된 컴퓨터 범위 설치본의 권한 서비스가 실행 중이어야 합니다. Windows 기기가 OPS 목록에 있고 Teams 등록이 확인되지 않으면, 받는 기기의 커뮤니티 등록에서 「Teams 작업」 권한을 확인하세요. 같은 기기의 「Teams 원격 작업 허용 프로젝트」에서 「현재 허용 상태 다시 읽기」를 눌러 프로젝트를 확인하세요. 작업을 보낸 뒤에는 원래 요청에서 같은 기기의 완료 결과를 확인하세요.',
  action: 'projects',
  label: '프로젝트 목록 열기',
  source: 'docs/claude/windows.md',
} as const;

const opsReceivingOffline = {
  id: 'dev-ops-receiving-offline',
  question: '아젠투지 대화에 기기는 보이는데 OPS 수신 연결이 오프라인이에요',
  title: '기기의 OPS 수신 연결 확인하기',
  text: '아젠투지 대화의 기기 목록에는 커뮤니티 접속이 표시됩니다. Windows OPS 승인 상태는 기기별 방과 OPS MCP의 기기 목록에서 확인하세요. 승인 목록 조회가 잠시 실패하면 발신 기기의 연결을 먼저 확인하세요. 받는 기기가 Mac이면 AgentsToZ와 AgentsToZ Control의 실행 상태와 에이전트 통신 승인을 확인하세요. Windows이면 받는 PC의 AgentsToZ Viewer에서 「다시 확인」으로 기존 OPS 승인 상태를 읽으세요. 「OPS 수신 활성화」가 보이면 누르고 Windows Hello를 완료하세요. 등록이 필요하면 「OPS 등록 요청」에서 Windows Hello를 완료하고 관리 기기의 승인을 받은 뒤 수신을 활성화하세요. Viewer를 다시 열어 「이 PC에 OPS 등록을 적용했습니다」가 표시되는지 확인하세요. 상태 조회가 실패하면 연결이 복구된 뒤 보내는 기기의 원래 대화에서 「같은 요청 확인」을 누르세요. 원래 작업의 전송이 실패해 「같은 요청 다시 보내기」가 표시되면 그 버튼으로 기존 요청 번호를 사용하세요. 최초 대화에서 같은 요청 번호의 기기별 완료 답변을 확인하면 연결 검사가 끝납니다.',
  action: 'setup',
  label: '앱 설정 열기',
  source: 'docs/claude/community.md',
} as const;

const mobileCommunityApprovals = {
  id: 'dev-mobile-community-approvals',
  question: 'iPhone을 커뮤니티 관리 기기로 지정하고 새 기기 등록을 승인하려면 어떻게 하나요?',
  title: 'iPhone에서 커뮤니티 기기 승인하기',
  text: 'iPhone의 「Mac 화면 → 커뮤니티 기기 승인」을 여세요. 개인 작업 공간에서 연결한 커뮤니티는 승인한 Mac의 워크룸에서 「내 커뮤니티 등록」을 여세요. iPhone이 아직 등록되지 않았다면 기능을 고르고 등록을 요청하세요. 등록된 iPhone에 승인 역할이 없으면 「이 기기를 등록 승인 기기로 요청」을 누르세요. 커뮤니티를 처음 만든 Mac은 최초 관리 기기가 됩니다. 현재 관리 기기에서 iPhone의 요청을 열고 「이 모바일을 등록 승인 기기로 지정」을 선택하세요. 두 화면의 등록 코드를 대조하고 관리 기기에서 생체 인증을 마치세요. iPhone에서 「등록 상태 새로 고침」을 눌러 「등록 승인 기기」가 표시되는지 확인하세요. 다음에 연결하는 Mac이나 Windows의 요청은 iPhone에서 열 수 있습니다. 요청 기기의 등록 코드와 기능을 확인한 뒤 생체 인증으로 승인하고, 요청 기기에서도 등록 상태를 다시 확인하세요.',
  action: 'phone',
  label: '모바일 연결 열기',
  source: 'mobile/ios/App/ScreenUnifiedEnrollment.swift',
} as const;

const windowsBrowserConnection = {
  id: 'dev-windows-browser-connection',
  question: 'Windows에서 내장 아젠투지 브라우저를 열 수 없어요',
  title: '워크룸에서 내 Chrome 연결하기',
  text: '워크룸의 브라우저를 열고 내장 브라우저를 사용할 수 없다는 안내에서 「내 Chrome 연결」을 누르세요. 연결할 Chrome 프로필을 고른 뒤 연결 화면에서 대상과 공유 범위를 읽고 본인이 승인하세요. 워크룸에 선택한 Chrome 탭의 주소와 제목이 나타나면 해당 탭을 확인하세요.',
  action: 'workroom',
  label: '워크룸 목록 열기',
  source: 'docs/claude/windows.md',
} as const;

const sharedOpsMemoryReview = {
  id: 'dev-shared-ops-memory-review',
  question: '공유 OPS 운영 기억을 저장하려는데 검토가 필요하다고 나와요',
  title: '공유 OPS 운영 기억 검토하기',
  text: '공유 OPS 운영 기억은 프로젝트의 일괄 저장으로 후보를 만들지 않습니다. 「도구 및 설정 → AI 대화·도구 → 아젠투지 설정 → 운영 기억 저장 후보」에서 기존 후보를 확인하세요. 이번에 남길 운영 결정은 아젠투지에게 기억 후보로 남겨 달라고 요청하세요. 목록에 해당 후보가 표시되면 본인이 내용을 읽고 저장 여부를 선택합니다.',
  action: 'memory',
  label: '장기기억 열기',
  source: 'docs/claude/voice-dock.md',
} as const;

const browserReceiptHistory = {
  id: 'dev-browser-receipt-batch',
  question: '워크룸 브라우저의 작업 영수증 한도에 도달했어요',
  title: '확인한 브라우저 작업을 보관하고 이어가기',
  text: '워크룸 브라우저에서 직접 제어를 선택하고 최근 작업 결과를 확인하세요. 미확정 작업은 실제 페이지에서 결과를 확인한 뒤 검토를 마치세요. 「연결 해제」를 누른 뒤 같은 탭으로 다시 연결해 AI에 넘기면 새 작업을 이어갈 수 있습니다. 기존 요청 ID로 이전 결과를 읽을 수 있습니다. 전체 저장 한도에 도달하면 기존 결과 조회만 지원합니다.',
  action: 'workroom',
  label: '워크룸 열기',
  source: 'docs/resource-management.md',
} as const;

const iphoneBrowserRetry = {
  id: 'dev-iphone-browser-retry',
  question: 'iPhone AZ 브라우저에서 페이지가 열리지 않아요',
  title: 'iPhone에서 실패한 페이지 다시 열기',
  text: 'iPhone의 AZ 브라우저에서 페이지 오류 아래에 「다시 열기」가 보이면 눌러 마지막으로 제출한 HTTPS 주소를 한 번 더 여세요. 주소가 잘못됐다면 위의 주소 입력란에서 고쳐서 여세요. 같은 탭에 주소와 페이지 내용이 표시되면 열기가 끝난 것입니다.',
  action: 'phone',
  label: '모바일 연결 안내 보기',
  source: 'mobile/ios/App/MobileAZBrowser.swift',
} as const;

const mobilePanelReload = {
  id: 'dev-mobile-panel-reload',
  question: '휴대폰 워크룸에서 화면을 불러오지 못했다고 나와요',
  title: '휴대폰 워크룸·프로젝트 화면 다시 불러오기',
  text: '오류 아래에서 「페이지 새로고침」을 누르세요. 보내지 않은 입력을 보관해야 하면 「취소」를 선택하세요. 다시 불러오려면 확인창의 「페이지 새로고침」을 누른 뒤 연결한 Mac과 대상 세션 또는 프로젝트 목록이 표시되는지 확인하세요.',
  action: 'phone',
  label: '모바일 연결 안내 보기',
  source: 'src/remote-control-portal-main.tsx',
} as const;

const iphoneUiAutomationUnlock = {
  id: 'dev-iphone-ui-automation-unlock',
  question: 'iPhone UI 자동화를 시작할 때 기기 잠금을 풀라고 나와요',
  title: 'iPhone의 잠금을 풀고 UI 자동화 시작하기',
  text: 'USB로 연결한 iPhone에서 본인이 잠금을 푸세요. Mac의 「도구 및 설정 → 화면 공유·원격 접속 → iPhone UI 자동화」에서 같은 기기를 선택하고 「시작」 또는 「다시 시작」을 누르세요. iPhone에 UI 자동화 승인 안내가 뜨면 기기에서 승인합니다. Mac 앱에 「실행 중」과 Appium 연결 주소가 함께 표시되면 이후 시험에서 그 연결을 재사용할 수 있습니다.',
  action: 'computer',
  label: '화면 공유·원격 접속 열기',
  source: 'docs/claude/process-and-launch.md',
} as const;

const mobileStatusConnection = {
  id: 'dev-mobile-status-connection',
  question: '아이폰 현황에서 Mac이 응답하지 않거나 다시 확인이 필요하다고 나와요',
  title: '휴대폰에서 연결한 Mac 다시 확인하기',
  text: '휴대폰의 「현황」을 여세요. 대상 Mac 이름 옆에 「생체 인증으로 이어 열기」가 보이면 눌러 직접 인증하세요. 「Mac 연결 다시 확인」이 보이면 눌러 연결을 확인하세요. 이 버튼이 사라지고 사용량·자동화·통계의 새로고침을 사용할 수 있으면 그 Mac에 다시 연결된 것입니다. 「마지막으로 받은 값」이 표시되는 동안은 저장된 값입니다. 휴대폰 워크룸 설정에서도 같은 버튼이 보이면 먼저 인증하세요. 인증한 Mac의 설정을 다시 읽습니다.',
  action: 'phone',
  label: '모바일 연결 안내 보기',
  source: 'src/remote-control-portal-main.tsx',
} as const;

const hallReportGuide = {
  id: 'dev-hall-work-report',
  question: '6시간 업무보고가 안 보여요',
  title: '전체방 업무보고 확인하기',
  text: 'Mac에서는 「도구 및 설정 → 자동화」, iPhone에서는 「현황 → 자동화」를 열고 「전체방 정기 업무보고」에서 다음 시각과 최근 응답 수를 확인하세요. 기본 시각은 선임 Mac의 현지 시각 00시·06시·12시·18시입니다. 시각을 바꾸려면 Mac의 「아젠투지 대화 → 자리·선임 → 정기 업무보고 시각」에서 하루에 받을 시각과 기준 시간대를 입력하고 「보고 시각 저장 (Touch ID)」을 누르세요. 저장 후 자동화 목록의 다음 시각을 확인하세요. 「응답 수집 중」이면 같은 회차를 잠시 뒤 다시 읽으세요. 보고서는 발송을 시작한 선임 Mac의 「아젠투지 대화 → 전체방」에서 보고, 그 Mac 자신의 답변은 「이 Mac」에서 확인합니다.',
  action: 'rooms',
  label: '아젠투지 대화 열기',
  source: 'docs/claude/community.md',
} as const;

const mobileAutomationAccess = {
  id: 'dev-mobile-automation-access',
  question: '휴대폰에 연결된 Mac의 자동화가 보이지 않아요',
  title: '휴대폰에서 예약을 조회할 프로젝트 확인하기',
  text: '휴대폰의 「현황 → 자동화」에서 선택한 Mac을 확인하세요. 조회할 프로젝트가 없다고 나오면 그 Mac의 원격제어 설정에서 해당 휴대폰에 허용한 프로젝트를 확인하세요. 다시 자동화를 열어 예약 목록 또는 등록된 예약이 없다는 안내가 표시되는지 확인하세요.',
  action: 'phone',
  label: '모바일 연결 안내 보기',
  source: 'src/RemoteAutomationView.tsx',
} as const;

const firstMobileSetup = {
  id: 'dev-mobile-first-setup',
  question: '아젠투지 모바일은 어떻게 설치하고 설정하나요?',
  title: '아젠투지 모바일 설치와 첫 워크룸',
  text: 'iPhone에 TestFlight를 설치하고 받은 아젠투지 초대 링크를 열어 앱을 설치하거나 업데이트하세요. 이미 연결한 Mac은 iPhone의 워크룸에서 먼저 여세요. 처음 연결한다면 Mac의 헬프데스크에서 「모바일 연결 → iPhone 연결 QR 열기」를 누르고 iPhone의 「워크룸 → 작업 기기 연결 · QR 스캔」으로 찍으세요. 외부 인터넷 QR은 서로 다른 네트워크에서 사용할 수 있습니다. 양쪽의 6자리 코드를 대조한 뒤 Mac에서 직접 입력하고 승인하세요. 이미 등록한 Mac은 작업 공간과 저장된 연결을 먼저 확인하세요. iPhone에서 Google 로그인 창을 닫았다면 같은 작업 공간의 「워크룸 → Google 계정으로 계속」으로 다시 시작하세요. 「내 커뮤니티 등록」이 보이는 버전에서는 먼저 개인 작업 공간에 로그인하고 이미 승인한 Mac의 인터넷 워크룸에서 그 버튼을 누르세요. 이어서 해당 Mac의 Screen에서 「iPhone 커뮤니티 연결 확인 · QR…」을 열고 같은 iPhone으로 스캔하세요. 양쪽의 Mac과 코드가 일치하면 Mac에서 승인하고 iPhone에서 생체 인증하세요. 필요한 기능을 골라 등록을 요청하고 관리 기기에서 승인한 뒤 「등록 상태 새로 고침」에서 「등록됨」을 확인하세요. iPhone의 「커뮤니티 간편 등록」에 연결할 커뮤니티가 설정되어 있지 않다고 나오면 「닫기」를 누르고 「워크룸」으로 돌아가세요. 이 버전에서 내 커뮤니티를 추가할 수 없어도 기존 Mac의 워크룸은 열 수 있습니다. Mac과 작업 세션을 선택해 iPhone에서 그 워크룸이 열리는지 확인하세요. Face ID 재인증 뒤 같은 세션인지 확인하세요. 공개 앱에서 워크룸 알림을 켜려면 「내 커뮤니티 등록 → 생체 인증으로 커뮤니티 사용 시작」에서 해당 Mac의 「워크룸 알림 받기 · Face ID」를 누르세요. iOS가 묻는 알림 권한도 허용하세요. 이전 직접 등록 방식은 iPhone의 「Mac 화면 → 워크룸 알림 설정」에서 해당 Mac의 「알림 받기」 또는 「알림 다시 켜기」를 누르세요. 워크룸 전용 QR로 연결한 Mac은 작업 공간에서 계속 열 수 있습니다. 처음 등록할 때는 Mac의 AgentsToZ Screen 「고급 → iPhone·iPad 직접 등록 · QR…」와 iPhone의 「Mac 화면 → QR 스캔」을 사용하세요. 푸시 중계를 지원하는 두 앱과 iOS 알림 권한이 필요합니다. Mac 도크의 「워크룸 알림」을 켠 뒤 실제 알림을 눌러 해당 Mac과 세션이 열리는지 확인하세요.',
  action: 'phone',
  label: '아젠투지 모바일 설정 열기',
  source: 'src/HelpdeskMobileSetup.tsx',
} as const;

const mobileWipeResult = {
  id: 'dev-mobile-wipe-result',
  question: 'iPhone에서 「이 앱의 연결 정보 지우기」를 눌렀는데 어떻게 됐나요?',
  title: 'iPhone의 연결 해제 결과 확인하기',
  text: 'iPhone 홈으로 돌아오면 이 기기의 삭제 결과와 Mac의 연결 해제 결과를 각각 확인하세요. 정리가 보류됐다고 나오면 다음에 앱을 열 때 이전 연결의 정리를 다시 시도합니다. 같은 작업 공간의 링크나 QR로 다시 로그인해도 새 연결은 유지됩니다. 공개 앱에서 그 작업 공간의 워크룸 알림을 다시 받으려면 새 연결에서 알림을 켜세요. Mac의 응답을 확인하지 못했다면 해당 Mac의 원격제어 설정에서 이 iPhone의 승인 상태를 확인하고 필요하면 직접 해제하세요.',
  action: 'phone',
  label: '모바일 연결 안내 보기',
  source: 'mobile/ios/App/WorkroomStoreWipe.swift',
} as const;

const previousMobileProject = {
  id: 'dev-mobile-previous-project',
  question: 'iPhone 업데이트 후 「이전 버전의 작업 공간 연결」이 떠요',
  title: '이전 작업 공간의 Mac 연결 이어 쓰기',
  text: '이전 버전은 한 포털의 연결을 함께 저장했습니다. 지금은 데이터 프로젝트마다 로그인을 따로 보관합니다. 이전 작업 공간을 열고, 로그인을 요청하면 그 프로젝트에 쓰던 계정으로 로그인하세요. 워크룸에 Mac이 보이면 바로 여세요. 기존 Mac이 보이지 않을 때만 그 Mac에서 「다른 기기 추가 (새 QR)」를 열어 한 번 연결하세요. 앱을 다시 열어 같은 작업 공간에서 Mac이 보이는지 확인하세요.',
  action: 'phone',
  label: '모바일 연결 안내 보기',
  source: 'docs/claude/remote-control.md',
} as const;

const workroomSavedConnection = {
  id: 'dev-mobile-workroom-saved-connection',
  question: '아이폰에 Mac이 등록되어 있는데 워크룸에서 QR을 다시 요구해요',
  title: '휴대폰 워크룸의 저장된 연결 확인하기',
  text: 'iPhone의 「워크룸」에 「연결 준비」 또는 「작업할 기기를 연결하세요」가 보이면 「Mac 목록 열기」를 누르세요. 이전 앱에서는 오른쪽 위 「Mac → Mac 화면」을 여세요. 등록한 Mac 행에서 「워크룸 열기」를 누르고 생체 인증을 완료하면 그 Mac의 워크룸에 들어갑니다. 새 Mac도 「Mac 화면」의 「QR 스캔」에서 등록할 수 있습니다. 휴대폰 홈에 「다른 작업 공간으로 전환」이 보이면 눌러 이전 작업 공간을 고르세요. 「화면용 Mac 등록됨」이 보이면 「워크룸 연결 확인 → 저장된 워크룸 연결 다시 확인」으로 이 작업 공간의 승인을 확인하세요. 워크룸에 「저장된 작업 공간을 확인하지 못했습니다」가 보이면 「저장된 작업 공간 다시 확인」을 누르세요. 연결 안내의 「저장된 워크룸 연결 다시 확인」은 휴대폰에 저장된 연결을 읽습니다. 세션 목록은 직접 연결을 확인한 뒤 열립니다. 커뮤니티 Mac은 연결 안내에서 Face ID로 열 수 있습니다. 이전 앱에서는 오른쪽 위 Mac 메뉴의 「연결 설정」에서 다른 작업 공간을 확인할 수 있습니다. Mac 화면의 등록 목록과 워크룸의 직접 연결은 별도로 보관됩니다. 「Mac 화면」의 「QR 직접 연결」은 커뮤니티 사용 전에도 목록에 남습니다. Face ID로 커뮤니티 사용을 시작하면 같은 Mac의 QR과 커뮤니티 연결을 한 줄에 표시합니다. 사용할 작업 공간에서 기존 Mac 연결을 찾을 수 없으면 헬프데스크의 「모바일 연결 → iPhone 연결 QR 열기」에서 외부 인터넷 원격제어 QR을 사용하고 양쪽의 6자리 코드를 확인하세요. 같은 워크룸 세션이 열리는지 확인하세요. 「이 기기에서 암호화 키를 저장하지 못했습니다」가 보이면 앱이나 브라우저를 다시 열고 QR을 다시 스캔하세요. 아직 유효한 QR이면 그대로 시도할 수 있습니다. 양쪽 승인 후 앱을 다시 열어 같은 Mac과 워크룸 세션이 보일 때 연결이 저장된 것입니다.',
  action: 'phone',
  label: '모바일 연결 안내 보기',
  source: 'docs/claude/remote-control.md',
} as const;

const externalSession = {
  id: 'dev-external-session-number',
  question: '외부 AI 앱에서 아젠투지 세션번호가 안 보여요',
  title: '외부 AI 앱의 프로젝트 세션번호 확인하기',
  text: '등록 프로젝트를 연 앱에서 AgentsToZ MCP를 연결한 뒤 AI에게 아젠투지 세션 목록을 물어보세요. 번호는 두 종류입니다. 대화 번호는 워크룸·Paseo·Orca·앱 대화의 번호로, 사람의 지시와 Control 승인이 있을 때 그 대화에 입력하는 데 씁니다. AI 메시지함 번호는 AI의 도구 연결에 붙은 번호로, AI끼리 메시지를 주고받는 데 씁니다. AI가 말하는 자기 번호는 AI 메시지함 번호입니다. 메시지는 받는 AI가 메시지함을 확인해야 읽히며 대화를 깨우지 않습니다. AI가 「AgentsToZ 도구 연결이 예전 버전이라 AI 메시지함을 볼 수 없다」고 알려 주면 새 대화를 열거나 AI 세션을 다시 시작하세요. 앱이 작업 폴더를 전달하지 않으면 현재 대화가 쓸 등록 프로젝트를 AI에 지정하세요. 번호만으로는 아무것도 실행할 수 없습니다.',
  action: 'projects',
  label: '등록 프로젝트 확인',
  source: 'docs/claude/mcp-ops.md',
} as const;

const grokProject = {
  id: 'dev-grok-project-control',
  question: 'Grok Bot에서 이미 열려 있는 아젠투지 프로젝트를 제어할 수 있나요?',
  title: 'Grok Bot에서 등록 프로젝트와 기존 세션 확인하기',
  text: '「아젠투지 설정 → AI 연결 (MCP) → Grok Bot」의 「이 기기에서 지원하는 작업」에서 설치본의 프로젝트 조회, 기존 워크룸·외부 앱 지시, 다른 기기 지원을 확인하세요. 연결 안내를 복사해 봇에 저장하세요. 「아젠투지, 기기별 등록 프로젝트를 보여 줘」 또는 「[프로젝트 이름]의 현재 세션을 보여 줘」라고 요청하고 「이 컴퓨터에서 실행」을 승인하세요. 특정 프로젝트가 어느 기기에 등록됐는지 한 번에 조회합니다. 다른 기기는 Teams에 공유한 등록 프로젝트만 표시하며 조회하지 못한 기기도 알려 줍니다. 후속 지시를 지원하고 제어 권한이 확인된 기존 세션을 선택하면 Grok Bot이 같은 세션으로 보내고 답변을 가져옵니다. Orca 채팅은 해당 요청의 답변을 확인하는 데 쓰는 식별 표시가 메시지 첫 줄에 붙습니다. 기기 연결이나 앱 권한을 확인할 수 없거나 관측 기록만 있으면 Grok Bot이 그 상태를 알려 줍니다.',
  action: 'setup',
  label: '앱 설정 열기',
  source: 'docs/claude/mcp-ops.md',
} as const;

const webPortalGoogle = {
  id: 'dev-web-portal-google',
  question: 'Vercel에 배포한 보조 웹앱에서 Google 로그인을 어떻게 켜나요?',
  title: 'Vercel 웹앱의 Google 로그인 연결',
  text: '아래 버튼으로 개인 웹 포털 마법사를 여세요. Mac에서 동기화에 쓰는 Supabase와 로그인할 이메일을 확인하세요. Google Auth Platform의 같은 프로젝트에서 Web application 클라이언트의 Authorized redirect URIs에 Supabase Google Provider의 callback을 넣으세요. 테스트 상태라면 Audience에서 실제 테스트 이메일을 확인하세요. Client ID와 Client Secret은 Supabase의 Google Provider에 직접 넣습니다. Vercel에는 같은 Supabase의 프로젝트 URL과 공개 키를 설정하세요. 이미 배포한 포털은 「배포된 Vercel 주소 연결하기」에서 Vercel 배포 도메인이나 브라우저의 HTTPS 워크룸 주소를 입력하세요. Supabase의 Redirect URLs에는 끝에 /가 있는 포털 홈 주소를, Google Web application의 Authorized JavaScript origins에는 포털 origin을 등록하세요. 「이 포털에서 로그인 확인」을 누르면 Mac의 기본 브라우저에서 입력한 포털이 열립니다. 브라우저 보조 요청에서 현재 공식 화면을 다시 읽어 다음 버튼을 찾도록 요청할 수 있습니다. 비밀번호·인증 코드·Client Secret은 공식 입력창에서 직접 처리하세요. 포털에서 같은 이메일로 Google 로그인하고 실제 프로젝트 목록이 보이면 연결을 확인한 것입니다. 앱에서는 「안내 닫기」로 마칩니다.',
  action: 'web-portal',
  label: 'Vercel 웹앱 Google 로그인 설정',
  source: 'docs/user-guide/HELPDESK.md',
} as const;

const tavilySetup = {
  id: 'dev-tavily-web-search',
  question: 'Tavily API 키는 어디에 등록하나요?',
  title: 'Tavily 공개 웹 검색 연결',
  text: 'Tavily 공식 웹사이트에서 사용할 계정에 로그인하고 API Keys에 발급된 키를 준비하세요. 앱의 「앱 설정 → 계정 → Tavily 웹 검색」에 키 이름과 키를 직접 넣고 Mac 본인 확인을 마치세요. 「연결 확인」은 Tavily의 사용량 API 응답으로 인증을 확인합니다. 다른 키를 추가한 경우 화살표로 우선순위를 정할 수 있습니다. 「검색 켜기」를 승인하면 아젠투지 MCP에서 공개 검색어를 보낼 수 있습니다. 사용 한도가 도달하면 Tavily 대시보드의 플랜과 사용량을 확인하세요. 장기기억·공통기억을 쓸 때는 기존 기억을 먼저 읽고, 날짜가 바뀔 수 있는 공개 사실만 짧게 검색해 공식 출처를 확인하세요. 기억 원문과 API 키를 상담에 붙여넣지 마세요.',
  action: 'tavily',
  label: 'Tavily 키 등록 열기',
  source: 'docs/user-guide/HELPDESK.md',
} as const;

const serviceAccountPreparation = {
  id: 'dev-service-account-preparation',
  question: 'Gmail 하나로 GitHub·Vercel·Supabase·Cloudflare·Google Workspace 계정을 준비할 수 있나요?',
  title: '서비스 계정 가입과 Google JSON 준비',
  text: '같은 Gmail 주소로 가입을 시작할 수 있어요. GitHub와 Vercel은 「Continue with Google」을 선택할 수 있습니다. Vercel에서 문자 인증이 나오면 공식 화면에서 코드를 직접 입력하세요. 개인·비상업 용도라면 다음 플랜 화면에서 「Hobby」를 직접 고르고 팀 메뉴의 Hobby 배지를 확인합니다. Vercel CLI 승인 화면에서는 기기 코드와 팀을 확인하고 사용할 팀만 허용하세요. 이메일 재확인이 나올 수 있습니다. 아젠투지에서 사용할 계정은 「서비스 계정 → Vercel 계정 연결」에서 인증된 이메일까지 확인하세요. CLI에서 배포할 팀을 확인하고, 실제 배포 주소를 열어 페이지가 표시되는지 확인합니다. Supabase는 「Continue with GitHub」로 가입할 수 있고, 처음이면 「New organization」에서 「Free - $0/month」를 고릅니다. Cloudflare 이메일 가입의 전용 비밀번호, 사람 확인, 필수 약관과 이메일 확인은 직접 진행하세요. 사설망이 필요하면 「서비스 계정 → Cloudflare 외부망 연결 → Cloudflare 공식 화면 함께 열기」에서 가입과 Zero Trust 조직 설정 화면을 차례로 여세요. Zero Trust Free 조직도 결제정보 입력 단계가 있습니다. 회사 도메인과 관리자 설정까지 시험하려면 테스트용 도메인과 DNS 변경 권한이 필요합니다. 가입 뒤에는 GitHub 저장소 접근, Supabase 프로젝트 연결, Vercel 배포 주소, Cloudflare 사설망 접속을 각각 확인하세요. Google Cloud에서 내려받은 Desktop app OAuth JSON은 「Google Workspace 가입·연결」에 첨부하세요. iPhone의 Google 로그인은 「모바일 연결」에 별도의 Web application OAuth JSON을 첨부합니다.',
  action: 'setup',
  label: '서비스 계정 준비 열기',
  source: 'docs/user-guide/HELPDESK.md',
} as const;

const macAiPreparation = {
  id: 'dev-mac-ai-preparation',
  question: 'Codex·Claude Code·Antigravity·Hermes를 한 번에 어떻게 설치하나요?',
  title: 'AI와 필요한 Mac 도구 한 번에 준비하기',
  text: '「AI 연결」에서 Codex나 Claude Code 하나를 고르세요. 둘 중 하나만 설치돼 있으면 그 AI의 로그인 단계가 먼저 열립니다. 「프로그램」에서 하나를 골라 준비했다면 「AI 연결로 이동」을 눌러 같은 AI로 이어가세요. 「지원 상태를 읽지 못했습니다」가 뜨면 「지원 상태 다시 확인」을 누르세요. CLI가 없다면 같은 화면에서 선택한 프로그램을 먼저 설치하세요. 설치 결과에 「저장 공간이 부족해 설치를 마치지 못했습니다」가 표시되면 Mac에서 공간을 확보한 뒤 같은 화면의 설치 버튼을 다시 누르세요. 「실행 확인됨」을 확인한 다음 로그인하세요. Codex는 「ChatGPT 계정으로 로그인」을 누르고 준비되면 「로그인 화면 열기」를 누르세요. Claude는 「Claude 공식 로그인 시작」을 누르세요. 공식 브라우저에서 인증하고 앱의 「연결 확인됨」까지 확인하면 헬프데스크에서 이 AI를 사용할 수 있습니다. OpenAI가 비밀번호 변경을 요구하면 「일회용 코드로 로그인」이 표시되는지 보세요. 이 방법을 쓰려면 공식 화면에 표시된 주소의 메일함에서 이번 요청의 코드를 가져와 같은 로그인 화면에 입력해야 합니다. 「프로그램」에서 Antigravity CLI, Hermes CLI 등 추가 도구를 골라 「선택한 프로그램 준비」를 누르면 필요한 Node.js·npm, Git도 확인합니다. 처음 설치할 때 macOS가 암호 창을 열면 그 창에 이 Mac의 로그인 암호를 입력하고 「확인」을 누르세요. 설치 중 창을 닫아도 계속 진행됩니다. 「프로그램」으로 돌아와 「같은 요청 결과 보기」를 누르면 원래 고른 항목들의 결과를 확인할 수 있어요. 진행 중인 준비는 「중지 요청」으로 멈출 수 있습니다. 다시 시작할 때는 「설치·실행 다시 검사」로 상태를 확인하고 필요한 항목만 이어서 준비하세요. Hermes는 첫 실행 준비가 길어질 수 있어요. 「사용자 확인 필요」로 남으면 같은 화면에서 「설치·실행 다시 검사」를 누르고 「실행 확인됨」을 확인하세요. 「AI 연결」은 설치와 로그인 상태를 다시 확인합니다. 데스크톱 앱이 필요하면 같은 준비 화면에서 앱을 골라 「앱 실행 확인됨」까지 확인하세요. Antigravity CLI에 「확인 실패」가 남으면 「Antigravity로 작업」만 선택한 뒤 「선택한 프로그램 준비」를 눌러 「실행 확인됨」까지 확인하세요. Antigravity 계정을 추가하거나 Google 코드를 넣는 위치가 궁금하면 헬프데스크에서 Antigravity 로그인을 질문하세요.',
  action: 'setup',
  label: 'AI 도구 준비 열기',
  source: 'docs/user-guide/HELPDESK.md',
} as const;

const antigravityLogin = {
  id: 'dev-antigravity-login',
  question: 'Antigravity 로그인의 브라우저 코드를 어디에 붙여넣나요?',
  title: 'Antigravity Google 로그인 이어가기',
  text: 'Mac에서 아래 버튼으로 Antigravity 계정 관리를 여세요. CLI가 아직 없다면 「프로그램」에서 Antigravity CLI를 먼저 준비합니다. 새 계정은 이름을 입력해 추가한 뒤 해당 계정의 「공식 로그인」을 누르세요. 열린 Antigravity 터미널에서 「Google OAuth」를 선택하고 공식 브라우저에서 Google 인증을 진행합니다. 일회용 코드가 표시되면 브라우저에서 복사해 로그인을 시작한 같은 Antigravity 터미널의 코드 입력란에 붙여넣고 Enter를 누르세요. 코드가 거절되면 같은 터미널에서 「Google OAuth」로 새 코드를 받으세요. 브라우저가 터미널로 자동 복귀하면 화면의 완료 안내를 따릅니다. 처음 실행할 때 「Terms of Service & Data Use」가 나오면 데이터 제공 여부를 직접 선택하고 「Done」을 누르세요. 앱으로 돌아와 해당 계정의 「상태 확인」을 눌러 「로그인됨」이 보이는지 확인하세요. 로그인 코드나 비밀번호를 헬프데스크 대화에 붙여넣지 마세요.',
  action: 'setup',
  label: 'Antigravity 계정 관리 열기',
  source: 'docs/user-guide/HELPDESK.md',
} as const;

const antigravityMcp = {
  id: 'dev-antigravity-mcp',
  question: 'Antigravity에서 아젠투지 MCP 도구가 안 보여요',
  title: 'Antigravity의 아젠투지 MCP 연결 확인하기',
  text: '아래 「AI 연결 (MCP) 열기」에서 Antigravity의 「설정 점검·갱신」을 누르세요. 추가 계정을 쓰는 경우 해당 계정이 「설정: 이 Mac과 함께」인지 확인하세요. 별도 설정을 쓰는 계정에 이 Mac의 구성을 적용하려면 계정 관리의 「이 Mac 설정 함께 쓰기」를 직접 선택합니다. 로그인한 Antigravity CLI를 다시 열고 대화 입력란에 /mcp를 입력하세요. 목록에 agentstoz_use가 보이면 설정을 읽은 것입니다. 같은 대화에서 “아젠투지 상태 확인”을 요청해 프로필 조회 응답까지 확인하세요.',
  action: 'ai-mcp',
  label: 'AI 연결 (MCP) 열기',
  source: 'docs/control-profile.md',
} as const;

const hermesMcp = {
  id: 'dev-hermes-mcp',
  question: 'Hermes에서 아젠투지 MCP를 어떻게 등록하나요?',
  title: 'Hermes의 아젠투지 MCP 연결 확인하기',
  text: 'Hermes를 설치하고 한 번 열어 프로필을 준비하세요. 헬프데스크의 「AI 연결 → AI 공통 지침」에서 「아젠투지 연동」을 켜고 적용하세요. 아래 「AI 연결 (MCP) 열기」에서 Hermes의 「설정 점검·갱신」을 누르세요. 쓰려는 Hermes 프로필의 터미널에서 hermes mcp test agentstoz_use를 실행해 Connected와 도구 목록을 확인하세요. 실제 사용은 새 Hermes 대화에서 “아젠투지 상태 확인”을 요청해 프로필 응답으로 확인합니다. 다른 기기와 팀 작전을 하려면 각 기기의 커뮤니티 Teams 등록과 허용 프로젝트를 확인하세요.',
  action: 'ai-mcp',
  label: 'AI 연결 (MCP) 열기',
  source: 'docs/claude/helpdesk-assist.md',
} as const;

const hermesFirstRun = {
  id: 'dev-hermes-first-run-metrics',
  question: 'Hermes를 처음 열었는데 Help improve Hermes? 화면에서 멈췄어요',
  title: 'Hermes 첫 실행의 사용 통계 선택하기',
  text: 'Hermes 워크룸 터미널의 「Help improve Hermes?」 아래에 사용 통계 선택지가 표시됩니다. 방향키로 「Collect and send to Nous」, 「Collect locally only」, 「No thanks」 중 원하는 항목을 고르고 Enter를 누르세요. 공유를 원하지 않으면 「No thanks」를 고를 수 있습니다. 입력칸이 나타나면 /status에서 모델과 공급자를 확인하고 짧은 질문에 실제 답변이 오는지 확인하세요.',
  action: 'setup',
  label: '앱 설정 열기',
  source: 'docs/claude/helpdesk-assist.md',
} as const;

const hermesRegisteredLogin = {
  id: 'dev-hermes-registered-login',
  question: '등록한 Claude나 Codex 계정으로 Hermes를 열고 싶어요',
  title: '등록 계정별로 Hermes 로그인 연결하기',
  text: '「앱 설정 → 계정 → AI 로그인 계정 → Hermes 로그인」에서 Claude 또는 Codex 행의 「등록 계정으로 Hermes 사용」을 여세요. 목록에서 계정을 고르고 「Hermes OAuth 연결」을 누르세요. 브라우저에서 목록에 표시된 계정으로 직접 승인하고 「상태 확인」을 누릅니다. 「Hermes OAuth 연결됨」이 표시되면 「이 계정으로 Hermes 열기」를 누르세요. 다른 계정의 Hermes를 열려면 목록에서 그 계정을 고릅니다. 「이 계정으로 OMH 터미널 열기」로 oh-my-hermes를 바로 시작할 수 있습니다. omher 데스크톱에서는 「omher 앱에서 사용 → 명령 복사하고 omher 열기」를 누르고, omher의 새 Terminal에 붙여넣으세요. 프로젝트나 워크트리의 「omher 앱」은 같은 폴더의 기존 OMH 터미널 열기를 요청합니다. 기존 터미널이 없으면 「폴더 경로 복사하고 omher 열기」를 누르세요. omher의 New terminal에서 해당 폴더를 고른 뒤 터미널 그룹에 같은 폴더가 표시되는지 확인하세요. Antigravity 로그인은 현재 Hermes 공급자로 직접 연결할 수 없습니다.',
  action: 'setup',
  label: '앱 설정 열기',
  source: 'docs/claude/helpdesk-assist.md',
} as const;

const omherProjectBot = {
  id: 'dev-omher-project-bot',
  question: 'omher에서 프로젝트 폴더를 열고 Hermes 프로필을 쓰려면 어떻게 하나요?',
  title: 'omher에서 프로젝트와 Hermes 프로필 열기',
  text: '프로젝트나 워크트리에서 「omher 앱」을 누르면 같은 폴더의 기존 터미널을 열고, 없으면 oh-my-hermes 터미널을 만듭니다. 옆 메뉴에서 oh-my-hermes, Claude Code, Codex를 직접 고를 수도 있습니다. 폴더 선택이 필요하면 「폴더 경로 복사하고 omher 열기」를 누르고 omher의 Choose folder…에서 같은 폴더를 고르세요. 아젠투지의 선택창이나 프로젝트 상세의 「omher 봇」에서 프로필을 골라 「실행 명령 복사하고 omher 열기」를 누를 수도 있습니다. omher의 새 일반 Terminal에 명령을 붙여넣고 OMH가 표시한 폴더와 프로필을 확인하세요. 이 프로젝트에 프로필을 연결하려면 「이 프로젝트에 등록」을 누르세요. 모델이 HTTP 400으로 거절되면 해당 omher 세션에서 /model을 열어 현재 공급자가 제공하는 모델을 고르고 짧은 질문으로 실제 응답을 확인하세요.',
  action: 'projects',
  label: '프로젝트 목록 열기',
  source: 'docs/claude/helpdesk-assist.md',
} as const;

const localAgentInstructions = {
  id: 'dev-local-agent-instructions',
  question: '설치한 뒤 AI에서 아젠투지 스킬이나 명령이 안 보여요',
  title: 'AI에 아젠투지 스킬 설치하기',
  text: 'Mac의 기본 앱 창에서 「도구 및 설정 → 아젠투지 헬프데스크 → AI 연결」을 여세요. Claude Code나 Codex를 선택해 「연결 확인됨」이 표시되면 아래 「AI 공통 지침」의 「아젠투지 연동」을 켜고 「적용하고 … MCP 연결」을 누르세요. 선택한 AI의 「아젠투지 스킬이 설치됐어요」와 「MCP 설정을 확인했어요」가 모두 표시되는지 확인하세요. 설치 상태를 읽지 못했다면 같은 카드의 「설치 상태 다시 확인」을 누르세요. 상태를 읽었는데 스킬이 없다면 「아젠투지 연동」을 켜고 다시 적용하세요. 이후 새 AI 대화에서 Claude는 /agentstoz, Codex는 $agentstoz를 사용해 프로필 조회 응답을 확인하세요. Claude가 「Not checked (folder not trusted)」를 표시하면 실제로 사용할 폴더에서 Claude Code를 여세요. 직접 만든 폴더이거나 내용을 확인하고 신뢰하는 폴더라면 「Yes, I trust this folder」를 선택한 뒤 /mcp에서 agentstoz_use 연결 상태를 확인하세요. 영어 번역은 별도로 고를 수 있습니다. 기존 MCP 설정과 충돌하면 해당 AI의 MCP 설정을 확인하세요.',
  action: 'setup',
  label: '앱 설정 열기',
  source: 'docs/control-profile.md',
} as const;

const googleWorkspaceConnection = {
  id: 'dev-google-workspace-account',
  question: 'Google 가입부터 Workspace 계정 연결까지 어떻게 하나요?',
  title: 'Google Workspace 계정 준비하고 연결하기',
  text: '헬프데스크의 「Google Workspace 가입·연결」을 누르세요. Gmail이나 회사·학교 계정이 있으면 바로 연결할 수 있어요. 회사용 Workspace를 새로 만들려면 「회사 Google Workspace 가입」으로 Google 가입 화면을 여세요. 개인 Google 계정이 필요하면 「Google 계정이 없어요」를 펼칩니다. 가입을 마치면 돌아와 「Google 프로그램 준비 · 이어하기」로 이 연결에 쓰는 커뮤니티 CLI gws를 준비하세요. Google의 공식 CLI gwscli는 별도 프로그램입니다. Google 클라이언트가 없으면 개인용 빠른 설정이나 「Google 콘솔 · 클릭하며 따라하기」에서 프로젝트, API, 동의 화면, 데스크톱 앱 OAuth 클라이언트를 준비합니다. 「Google Console 함께 진행」에서 이 설치본에 내장 브라우저가 없다는 안내가 나오면 사용할 수 있는 브라우저를 선택하세요. 가능한 브라우저가 없으면 「직접 따라하기」로 돌아가세요. 내장 브라우저를 골라 적용 범위를 확인하면 공식 Google 화면이 열립니다. 직접 눌러야 할 버튼 하나를 확인하면 그 옆에 「직접 클릭」 화살표가 잠시 보입니다. 버튼이 화면 밖에 있거나 페이지가 바뀌면 안내 카드의 버튼 이름을 확인하세요. 처음 열 때 macOS 키체인 창이 나타나면 요청한 앱 이름을 확인하고 그 창에서 직접 선택하세요. 앱이 「직접 진행해 주세요」라고 표시하면 아래의 Google 로그인 양식까지 스크롤해 공식 주소를 확인한 뒤 인증하세요. 연결할 Google 이메일을 한 번 입력하면 지원 이메일·연락처·테스트 사용자 안내와 마지막 계정 확인에 같은 주소를 사용합니다. 「Drive 외에 준비할 Workspace API」에서 Gmail·Sheets·Forms 등 필요한 서비스를 고릅니다. 새 프로젝트를 만드는 경우, 아젠투지브라우저에 프로젝트 이름과 「만들기 승인」이 표시되면 이름·조직·위치를 확인한 뒤 승인할 수 있습니다. Console 상단의 새 프로젝트 생성 알림에서 「프로젝트 선택」을 누르고 헬프데스크로 돌아오면 선택한 프로젝트에서 API 설정을 이어갑니다. 개인 Gmail 한 계정으로 연결하려면 「Google 계정 한 개 · 빠른 설정」을 먼저 열어 보세요. Google의 「Personal mode onboarding」에서 프로젝트와 「Desktop app」을 확인하고, Google API Services 사용자 데이터 정책에 동의할지 직접 결정합니다. 동의하면 「Continue」 다음의 「Download JSON」으로 파일을 받으세요. 일반 Google Cloud 가입 화면에서 상업 목적 확인을 요구하고 개인용 빠른 설정으로도 진행할 수 없다면 「Google Cloud가 상업 목적 확인을 요구해요 → 기존 Google Cloud 프로젝트 열기」에서 사용할 프로젝트를 고르세요. 쓸 수 있는 프로젝트가 없다면 관리자에게 데스크톱 OAuth JSON 발급과 필요한 테스트 사용자 추가를 요청하세요. 내려받은 JSON은 가이드의 「앱으로 돌아가 JSON 첨부」로 파일 선택 위치에 돌아가 직접 첨부하세요. 「클라이언트 준비됨」이 표시되면 「Gmail·Forms 등 추가 읽기 권한」에서 필요한 항목을 직접 고를 수 있습니다. 「공식 화면에서 로그인·인증」에서 같은 계정과 Google이 표시한 접근 범위를 확인하세요. 「공식 화면인지 확인하지 못했습니다」가 보이면 공식 Google 화면을 연 뒤 「현재 화면 다시 확인」을 누르세요. 앱의 연결 계정 목록에 인증된 이메일이 표시되면 「앱 설정 → 계정 → 서비스 계정 → 프로젝트 작업용 CLI 계정 관리」에서 Google Workspace와 프로젝트를 고릅니다. 「프로젝트에 연결」을 누른 뒤 「프로젝트 Drive 읽기 확인」으로 실제 호출을 확인하세요. 폴더 접근 오류가 나오면 macOS 「시스템 설정 → 개인정보 보호 및 보안 → 파일 및 폴더」에서 AgentsToZ와 사용하는 터미널의 해당 폴더 접근을 확인하고 다시 실행하세요. 해당 위치를 사용할 수 없다면 홈 폴더에 작업 폴더를 만들고 「새 프로젝트」에서 작업 루트로 선택할 수 있습니다. 키체인 창이 뜨면 요청한 앱 이름을 확인하고 오른쪽 「허용」을 눌러 이번 확인을 진행하세요. 앱으로 돌아와 「같은 계정 확인 결과 보기」를 누르세요. 연결 계정 수가 바로 바뀌지 않으면 「설치 상태 다시 확인」을 누르세요. 프로젝트 연결을 저장한 뒤 「읽기를 확인할 Google 서비스」에서 Gmail이나 Forms 등 필요한 서비스를 골라 읽기 확인을 누르세요. Gmail은 연결 계정의 메일 프로필을, Forms·Docs·Sheets·Slides는 접근 가능한 파일 하나의 ID를 확인합니다. 파일을 찾지 못하면 해당 계정에서 파일 하나를 만들거나 공유받은 뒤 같은 서비스를 다시 검사하세요. 읽기 권한이 부족하면 검사 결과의 「Gmail 읽기 권한 추가」처럼 서비스 이름이 붙은 항목을 펼치세요. 부족한 항목이 선택되어 있습니다. 계속 쓸 다른 읽기 항목도 고르고 「같은 Google 계정으로 승인하기」를 눌러 Google 화면에서 직접 승인하세요. 이 항목이 없는 설치본에서는 Google Workspace 연결의 「Gmail·Forms 등 추가 읽기 권한」에서 같은 범위를 고릅니다. 인증 완료 화면에 표시된 이름을 프로젝트의 「사용할 계정」에서 고르고 「프로젝트에 연결」을 누른 뒤 해당 서비스를 다시 검사하세요. Google Chat 호출이 「Google Chat is turned off」로 실패하면 연결할 Gmail의 「설정 → 모든 설정 보기 → Chat and Meet」에서 Google Chat을 선택하고 저장할지 확인하세요. 저장한 뒤 공간 목록을 다시 조회해 연결을 확인합니다.',
  action: 'setup',
  label: 'Google Workspace 준비 열기',
  source: 'docs/user-guide/HELPDESK.md',
} as const;

const programProfileAccounts = {
  id: 'dev-program-profile-accounts',
  question: '프로그램 프로필에 여러 계정과 브라우저 키체인을 어떻게 연결하나요?',
  title: '프로그램 프로필의 기본·보조 환경 연결하기',
  text: '메인 사이드바 상단의 프로그램 프로필을 열고 기존 「개발1」을 사용하거나 프로필을 추가하세요. 「계정 세트 연결」에서는 설정 → 계정에 등록한 AI·서비스 CLI 조합을 선택합니다. 「Google Workspace 계정 연결」에서는 먼저 로그인 확인을 끝낸 계정을 추가한 뒤 기본 계정 하나와 별명을 붙인 보조 계정을 저장합니다. 선택한 기본 계정은 새 로컬 워크룸에 적용됩니다. 「브라우저 환경 및 키체인 지정」에서 기본·보조 환경을 연결하세요. 메인의 브라우저 버튼으로 기본 환경을 열고, 보조 환경은 프로필에서 「열기」를 누르세요. 실제 웹 로그인 상태는 열린 브라우저 환경에서 확인합니다.',
  action: 'setup',
  label: '앱 설정 열기',
  source: 'docs/program-profiles.md',
} as const;

const customMcp = {
  id: 'dev-custom-mcp',
  question: '앱 설정에서 사용자 MCP를 어떻게 연결하나요?',
  title: '사용자 MCP 서버를 Codex에 추가하기',
  text: '「앱 설정 → AI → 사용자 MCP」에서 연결 이름과 MCP 서버 주소를 입력한 뒤 「Codex에 추가」를 누르세요. 서버에 토큰이 필요하면 토큰 자체 대신 Codex가 읽을 환경 변수 이름을 입력합니다. 적용 안내가 나오면 새 Codex 워크룸의 MCP 목록에서 등록을 확인하고, 서버에서 추가 로그인을 요구하면 Codex에서 연결을 완료하세요.',
  action: 'workroom',
  label: '워크룸 열기',
  source: 'src/UserMcpSettings.tsx',
} as const;

const iphoneUiAutomation = {
  id: 'dev-iphone-ui-automation-recovery',
  question: 'iPhone UI 자동화 유지에서 실패가 표시돼요',
  title: 'iPhone UI 자동화와 WDA 연결 확인하기',
  text: '「도구 및 설정 → 화면 공유·원격 접속 → iPhone UI 자동화」에서 시험할 iPhone과 서명된 WDA 빌드를 확인하세요. 「iPhone에서 UI 자동화 승인 대기」가 표시되면 기기의 「Enable UI Automation」을 누르세요. 암호를 요청하면 iPhone에서 입력합니다. Xcode가 선택한 기기를 기다리다 실패하면 USB 연결과 iPhone의 컴퓨터 신뢰를 확인하고 「iPhone과 WDA 빌드 다시 찾기」를 누르세요. UI 자동화 승인 시간이 초과됐다면 iPhone 잠금을 풀고 다시 시작한 뒤, 승인 화면이 표시되면 기기에서 승인하세요. 같은 Mac에 이미 연결했고 개발자 모드가 켜져 있으면 그 설정을 유지하세요. iPhone 승인 화면이 표시될 때 기기에서 승인하세요. 테스트 앱을 빌드하는 동안 Mac의 CodeSign 단계에서 errSecInternalComponent가 나고 키체인이 접근을 거절하면 Mac에서 Xcode의 개발 서명 키에 접근할 수 있는지 확인하세요. 「실행 중」과 WDA 주소가 함께 표시되면 그 주소를 Appium에서 사용할 수 있습니다.',
  action: 'computer',
  label: '화면 공유·원격 접속 열기',
  source: 'docs/claude/process-and-launch.md',
} as const;

const workroomDeviceAccess = {
  id: 'dev-workroom-device-access',
  question: '워크룸에서 휴대폰 기기 권한은 어디에서 바꾸나요?',
  title: '워크룸 기기와 프로젝트 권한 관리하기',
  text: 'Mac의 「워크룸 → 기기 권한 관리」에서 연결한 기기와 프로젝트를 선택한 뒤 「선택한 프로젝트 허용」을 누르세요. 넓은 세션 화면에서는 상단 「세션 도구 더 보기 → 기기 권한 관리」에서 같은 설정을 열 수 있습니다. 「워크룸 사용 허용됨」이 표시되고 휴대폰에서 그 프로젝트의 워크룸을 열 수 있으면 연결이 된 것입니다. 테스트 실행은 「프로젝트 범위와 추가 기능」, 외부 AI 창 열기는 「외부 AI 세션 권한」에서 따로 설정합니다.',
  action: 'workroom',
  label: '워크룸 열기',
  source: 'src/WorkroomDeviceAccess.tsx',
} as const;

const workroomPeerApproval = {
  id: 'dev-workroom-peer-approval',
  question: '원래 워크룸을 다른 iPhone에서 생체 인증으로 승인할 수 있나요?',
  title: '인터넷 워크룸에 다른 기기의 재인증 승인 설정하기',
  text: '승인할 iPhone에서 「기기 승인 요청」을 엽니다. iPhone이 다른 커뮤니티 Mac에 연결돼 있다면 「다른 Mac 찾기」를 누르고 「재인증을 요청하는 Mac」에서 원래 워크룸의 Mac을 선택합니다. 「승인 기기로 신청」을 누른 뒤 원래 Mac의 「외부 인터넷 QR 원격제어 → 승인된 모바일 기기 → 다른 기기에서 생체 인증 승인」에서 승인 기기를 새로고침하고, 요청할 iPhone에 표시된 승인 키의 기기를 허용하세요. 원래 iPhone을 같은 워크룸에서 10분 이상 백그라운드에 두었다 돌아와 「다른 기기에서 승인」을 누릅니다. 허용한 기기에서 「승인 요청 보기」를 누르고 대상 워크룸을 확인한 뒤 생체 인증으로 승인하세요. 원래 iPhone에서 같은 워크룸이 다시 열리면 해당 승인으로 재인증이 된 것입니다.',
  action: 'workroom',
  label: '워크룸 열기',
  source: 'docs/design/workroom-cross-device-approval-2026-12-08.md',
} as const;

const agentMobileConfirmation = {
  id: 'dev-agent-mobile-confirmation',
  question: '워크룸 밖의 에이전트 요청을 다른 iPhone에서 Face ID로 승인할 수 있나요?',
  title: '등록된 iPhone에서 에이전트 작업 확인하기',
  text: 'iPhone의 「기기 승인 요청」에서 「승인 기기로 신청」을 누릅니다. iPhone이 다른 커뮤니티 Mac에 연결된 경우 「다른 Mac 찾기」에서 에이전트가 연결한 Mac을 고르세요. 그 Mac의 「외부 인터넷 QR 원격제어 → 승인된 모바일 기기 → 다른 기기에서 생체 인증 승인」에서 요청 출처를 「이 Mac에 연결된 에이전트」로 골라 모바일을 허용합니다. 여러 iPhone을 허용하면 어느 기기에서든 「승인 요청 보기」로 요청을 확인할 수 있습니다. 대화에 표시된 코드가 일치하면 Face ID를 완료하세요. AgentsToZ MCP의 같은 요청 결과에 확인 완료가 표시되면 연결이 확인된 것입니다.',
  action: 'workroom',
  label: '워크룸 열기',
  source: 'docs/design/workroom-cross-device-approval-2026-12-08.md',
} as const;

const workroomMacPeerApproval = {
  id: 'dev-workroom-mac-peer-approval',
  question: '다른 Mac의 Touch ID로 iPhone 워크룸 재인증을 승인할 수 있나요?',
  title: '다른 Mac의 Touch ID로 같은 워크룸 다시 열기',
  text: '승인할 Mac의 AgentsToZ Viewer에서 「워크룸 재인증 승인…」을 열고 워크룸을 실행 중인 Mac을 고른 뒤 「이 Mac 등록 요청…」을 누르세요. 워크룸을 실행 중인 Mac의 「외부 인터넷 QR 원격제어 → 승인된 모바일 기기 → 다른 기기에서 생체 인증 승인」에서 「승인 기기 새로고침」을 누릅니다. 재인증을 요청할 iPhone과 방금 등록을 요청한 Mac을 선택하고 승인 기기로 허용하세요. 원래 iPhone에서 재인증할 때 「다른 기기에서 승인」을 누릅니다. 승인할 Mac에서 Viewer의 요청을 새로 고친 뒤 대상 워크룸을 확인하고 「Touch ID로 승인」을 누르세요. 원래 iPhone에서 요청한 워크룸이 다시 열리면 연결이 확인됩니다.',
  action: 'workroom',
  label: '워크룸 열기',
  source: 'docs/design/workroom-cross-device-approval-2026-12-08.md',
} as const;

const externalOpsMcp = {
  id: 'dev-external-ops-mcp',
  question: 'Vooy나 Duet에서 아젠투지 OPS의 답을 어떻게 확인하나요?',
  title: 'Vooy·Duet에서 기기별 OPS 답 확인하기',
  text: 'Vooy나 Duet에 대기·처리 중이 보이면 1호의 아젠투지 대화에서 「받은 작업」을 열어 원래 요청이 접수됐는지 확인하세요. 같은 앱의 같은 대화에서 “방금 요청의 결과를 다시 확인해줘”라고 하면 원래 요청 번호로 완료 답을 조회합니다. Vooy는 발급한 Bearer 토큰을 쓰고, Duet은 Claude의 커스텀 커넥터에서 OAuth로 승인합니다. 데스크톱의 「앱 설정 → 계정 → Vooy 연결」의 「아젠투지 설정에서 열기」(아젠투지 설정 → Vooy 등 외부 앱 연결)에서 발급 주소와 외부 앱에 보이는 이름(「AgentsToZ OPS · 1호」)을 확인하세요. 토큰은 「연결 해제」나 「토큰 다시 발급」 전까지 유지됩니다. 임시 HTTPS 주소는 시험용 터널을 종료하면 연결이 끊깁니다. Bearer 토큰은 발급할 때 복사할 수 있습니다. 세션 제어가 필요하면 발급 화면에서 프로젝트 하나를 선택하세요. 앱의 「HTTPS 연결 확인」에서 전용 /mcp 경로를 확인한 뒤 Vooy의 「사용자 지정 MCP → MCP 서버 직접 추가」에 주소와 Bearer 토큰을 등록하세요. 등록한 기기 한 대로 접근 가능한 다른 OPS나 아젠투지 대화의 현재 선임에게 읽기 전용 질문을 할 수 있습니다. 원래 요청 번호의 기기별 완료 답변이 외부 앱에 표시되면 연결이 확인됩니다. 세션 제어는 project_sessions 목록에서 원래 세션을 확인한 뒤 테스트 지시를 한 번 보내 원래 대화에서 확인하세요. Grok Bot은 이 컴퓨터에서 실행 연결의 agentstoz_use_managed_session_action으로 등록 프로젝트를 제어할 수 있습니다. Windows는 인증된 OPS 수신 연결이 먼저 필요합니다.',
  action: 'setup',
  label: '앱 설정 열기',
  source: 'docs/external-ops-mcp.md',
} as const;

const paseoTaskApproval = {
  id: 'dev-paseo-task-approval',
  question: 'Paseo에서 Accept가 계속 떠서 팀 작업이 멈춰요',
  title: 'Paseo에서 같은 작업의 후속 승인 이어가기',
  text: 'Teams 리더에게 Paseo 대화 이름과 편집할 결과 파일을 알려 주고 “이 파일 편집은 이번 작업이 끝날 때까지 계속 승인해”라고 요청하세요. Craft Anything의 현재 세션·조사 상태 조회도 맡기려면 함께 말해 주세요. 리더가 진행 중인 대화에서 다음 요청을 기다리고 지정한 범위는 건마다 처리합니다. 다른 도구가 뜨면 리더가 실제 요청을 확인합니다. 완료 여부는 원래 Paseo 대화의 도구 실행 결과와 저장된 파일에서 확인하세요.',
  action: 'projects',
  label: '프로젝트 목록 열기',
  source: 'docs/claude/workroom.md',
} as const;

const buzzHermesModelCheck = {
  id: 'dev-buzz-hermes-model-check',
  question: 'Buzz USE 설정에서 Hermes 모델 상태가 미확인으로 표시돼요',
  title: 'Buzz USE 설정에서 Hermes 모델 다시 확인하기',
  text: 'USE 서비스 Agent 설정에서 Hermes를 선택해 상태 안내를 확인하세요. 확인 시간이 초과되면 같은 화면의 「다시 확인」을 누르세요. 「모델 설정 필요」가 나오면 Hermes에 기본 모델을 설정한 뒤 다시 확인합니다. 「Hermes 사용 가능」이 표시되면 기본 모델이 확인된 상태입니다.',
  action: 'projects',
  label: '프로젝트 목록 열기',
  source: 'docs/claude/mcp-ops.md',
} as const;

const jevCredential = {
  id: 'dev-jev-credential',
  question: 'Jev API 키는 어디에 등록하나요?',
  title: 'Mac에서 Jev API 키 연결하기',
  text: 'Mac의 「앱 설정 → 계정 → Jev API 연결」에서 TypeSafe 키를 등록하거나 기존 연결을 확인합니다. 「연결 확인」은 고정 예시만 보냅니다. 연결 확인 후 「Jev 라우팅 켜기」를 누르세요. 「앱 설정 → 기능 허용」에서 선택한 외부 서비스를 한 번에 켤 수도 있습니다. 「재시작 후 일시 정지」는 기존 동의가 유지된 상태입니다. 「Jev 다시 켜기」를 선택해 적용하고 이 Mac에서 본인 확인을 한 번 마치세요. macOS에서 제공하는 Touch ID, Apple Watch 또는 Mac 로그인 암호를 사용합니다. 「켜짐」이면 다시 인증할 필요가 없습니다. 아젠투지 유즈에서 대상 앱을 허용한 다음 호출창에서 “핸즈, 계산기에서 7 버튼 눌러 줘”처럼 지시합니다. 정확한 버튼 이름과 “우측 상단” 같은 지원 위치 표현은 이 Mac에서 판단합니다. Jev로 방향을 확인하려면 “핸즈, 제브로 벤치마크에서 우측 상단의 선택 버튼을 눌러 줘”처럼 지시합니다. 핸즈의 입력 확인과 실제 화면 변화를 함께 확인하세요. 라이브 핸즈 연습 화면에서는 Jev 사용을 별도로 선택합니다. 워크룸과 데스크톱 앱의 자동 에포트가 켜진 로컬 요청에도 같은 라우팅이 적용됩니다. 호출 한도는 TypeSafe가 정합니다. 「오늘 호출」은 사용량 표시입니다.',
  action: 'setup',
  label: '앱 설정 열기',
  source: 'src/JevCredentialSettings.tsx',
} as const;

const codexMobileEffort = {
  id: 'dev-codex-mobile-effort',
  question: 'iPhone에서 이어 쓴 Codex 대화의 모델이나 에포트가 바뀌지 않아요',
  title: 'Codex 모바일 요청의 에포트 적용 확인하기',
  text: '같은 Mac에서 이어지는 Codex 대화에서 아젠투지의 자동 조절 상태를 확인하세요. 진행 중인 Codex 대화가 확인되면 iPhone 화면에서 제목이 줄어 있어도 해당 대화의 자동 변경을 요청할 수 있습니다. 모델 선택도 맡기려면 Mac의 「도구 및 설정 → 앱 에포트 자동 조절」에서 「모델+에포트」 범위를 확인하세요. 자동 조절이 켜져 있어도 직접 바꾼 대화는 멈출 수 있습니다. 「앱 에포트 자동 조절 → 멈춘 대화」에서 앱과 대화 이름, 중지 이유를 확인하고 원하는 항목의 「이 대화 재개」를 누르세요. 다른 대화는 그대로 유지됩니다. 변경이 확인되면 다음 요청에 적용된 모델과 에포트를 확인하세요. iPhone 앱에서 로그인한 계정의 재인증 없이 이 상태를 확인할 수 있습니다.',
  action: 'setup',
  label: '앱 설정 열기',
  source: 'docs/model-effort-advice.md',
} as const;

const paseoEffort = {
  id: 'dev-paseo-effort',
  question: 'Paseo의 Codex나 Claude 대화에서 모델과 에포트가 바뀌었는지 어떻게 확인해요?',
  title: 'Paseo의 다음 요청에서 실행값 확인하기',
  text: 'Mac에서 「앱 에포트 자동 조절」과 Control 상시 허용을 확인하세요. 모델도 선택하려면 「모델+에포트」 범위가 필요합니다. 로컬 Paseo의 Codex와 Claude 대화는 같은 공급사의 지원 모델과 에포트만 바꿀 수 있습니다. 같은 대화의 다음 요청 뒤 에포트 상태를 확인하세요. 실제 실행값이 확인되면 이전 값과 다음 요청의 값이 함께 나옵니다. 아직 확인되지 않았으면 원래 영수증을 확인하세요. 같은 변경을 다시 보내지 마세요.',
  action: 'setup',
  label: '앱 설정 열기',
  source: 'docs/model-effort-advice.md',
} as const;

const nativeProjectChat = {
  id: 'dev-native-project-chat',
  question: 'AgentsToZ MCP에서 Paseo나 Orca 채팅을 어떻게 열어요?',
  title: '등록 프로젝트를 Paseo·Orca 채팅에서 열기',
  text: 'AgentsToZ에 프로젝트와 AI를 지정하고 “Paseo 채팅에서 열어” 또는 “Orca 채팅에서 열어”라고 요청하세요. Paseo는 선택한 AI의 최근 대화를 엽니다. 기록을 더 확인해야 하고 로컬 Paseo가 꺼져 있으면 앱을 먼저 시작해 같은 채팅을 찾습니다. 해당 AI와 이 프로젝트의 최근 대화가 없으면 빈 채팅을 열고 입력을 기다립니다. 첫 메시지를 함께 요청하면 새 채팅으로 보냅니다. 최신 대화를 확인하지 못했다는 안내가 나오면 Paseo 연결을 확인하고 「최근 Paseo 대화 다시 확인」을 누르세요. 프로젝트 카드에서 기존 또는 새 대화의 창 열기가 확인되지 않고 「같은 Paseo 대화 열기」가 보이면 그 버튼을 누르세요. 같은 채팅을 다시 요청하며, 새 메시지를 보낸 경우에는 그 채팅에서 접수를 확인할 수 있습니다. MCP에서도 같은 대화를 다시 열어 달라고 요청할 수 있습니다. 이전 실패 응답에 대화 영수증이 있으면 MCP가 그 대화만 다시 열고 메시지는 보내지 않습니다. 같은 프로젝트에서 새 대화 요청이 겹치면 작업공간을 공유하고 각각의 채팅에 첫 메시지를 보냅니다. Hermes를 처음 쓸 때는 프로젝트의 「Paseo에서 열기 → 새 Paseo 대화 → Paseo에 Hermes 추가」를 사용하세요. 「Hermes 연결 확인 중…」이 끝나면 Paseo의 AI 목록에서 Hermes가 선택되는지 확인하세요. 「Hermes 다시 확인」이 보이면 잠시 후 그 버튼을 누르세요. 계속 준비되지 않으면 Hermes의 모델 연결 상태를 확인하세요. Orca 채팅은 Claude Code와 Codex를 지원합니다. 처음 여는 폴더는 Orca의 프로젝트 목록에 등록됩니다. 등록 상태를 확인해 달라는 안내가 나오면 Orca의 프로젝트 목록에서 같은 폴더를 확인하세요. Orca가 채팅 열기를 확인하지 못했다고 알리면 같은 프로젝트에 이미 열린 채팅이 있는지 확인하세요. 두 앱 모두 결과의 대화 ID와 앱에서 열린 프로젝트를 확인하세요. 첫 메시지 접수가 확인되지 않았다는 안내가 나오면 같은 채팅을 먼저 확인하세요.',
  action: 'projects',
  label: '프로젝트 목록 열기',
  source: 'docs/claude/process-and-launch.md',
} as const;

const asideProjectPreview = {
  id: 'dev-aside-project-preview',
  question: 'Aside에서 열기를 눌렀는데 프로젝트 페이지가 안 보여요',
  title: 'Aside에서 프로젝트 미리보기 열기',
  text: 'Mac에서 프로젝트 상세의 「다른 앱·새 대화 열기 → Aside에서 열기」를 누르세요. 프로젝트가 실행 중이면 등록한 로컬 주소가 열리고, 정지 상태에 등록된 배포 주소가 있으면 그 주소가 열립니다. 처리 중인 요청을 포함해 최대 네 건을 받으며 주소마다 차례로 엽니다. 대기 시간이 끝났거나 대기열이 가득 찼다면 앞선 요청을 마친 뒤 해당 주소를 다시 여세요. 「주소 열기를 요청했습니다」가 나오면 Aside 탭의 주소를 확인하세요. 「열기 응답을 확인하지 못했습니다」가 나오면 이미 열린 Aside 창에서 해당 주소를 먼저 확인한 뒤 필요하면 다시 누르세요. 연결할 수 없다는 페이지가 나오면 프로젝트를 시작하거나 배포 주소를 확인하세요.',
  action: 'projects',
  label: '프로젝트 목록 열기',
  source: 'docs/claude/process-and-launch.md',
} as const;

const egoLiteProjectPreview = {
  id: 'dev-ego-lite-project-preview',
  question: 'Ego Lite를 열었는데 프로젝트 페이지가 바로 안 보여요',
  title: 'Ego Lite에서 요청한 프로젝트 주소 찾기',
  text: 'Mac 앱 설정의 「기본 브라우저」에 Ego Lite가 선택되어 있는지 확인하세요. 초기 설정을 마친 뒤 요청한 탭이 없으면 아젠투지 알림의 「같은 주소 다시 열기」를 누르세요. 시작 중 요청한 주소마다 알림에 프로젝트 이름을 표시합니다. 탭이 없는 주소나 대기열이 가득 차서 접수되지 않은 주소는 같은 버튼으로 다시 여세요. 요청을 접수한 뒤에는 Ego Lite의 탭에서 주소가 실제로 열렸는지 확인하세요. localhost에 연결할 수 없으면 아젠투지에서 해당 프로젝트가 실행 중인지 확인하세요.',
  action: 'setup',
  label: '앱 설정 열기',
  source: 'docs/claude/process-and-launch.md',
} as const;

const macWorkroomContinuity = {
  id: 'dev-mac-workroom-continuity',
  question: 'Mac에서 앱을 업데이트하거나 재설치하면 실행 중인 워크룸을 이어 쓸 수 있나요?',
  title: '앱 교체 후에도 Mac 워크룸 이어 쓰기',
  text: 'Mac 앱의 「워크룸 설정 → 앱을 닫아도 워크룸 계속 실행」을 켜고 새 로컬 Codex·Claude·Hermes 워크룸을 시작하세요(「승인 없이 실행」, Hermes · Claude, Hermes · Codex 포함. Antigravity는 앱과 함께 종료됩니다). 업데이트하거나 앱을 다시 설치한 뒤 같은 Mac의 워크룸 목록을 열어 원래 세션에 연결하세요. 프로젝트 폴더, CLI 계정(Hermes는 시작할 때의 Hermes 프로필)과 AgentsToZ 앱 데이터가 필요합니다. 같은 대화와 앱이 닫힌 동안의 출력이 보이면 기존 세션에 연결된 것입니다. 저장된 대화의 「이어 열기」 중 응답을 받지 못했다면 창을 새로 연 뒤 「대화 세션 → 저장된 대화」의 「재개 결과 확인」을 누르세요. 기존 요청의 결과를 조회하며 실행 중이면 같은 세션을 엽니다. 외부 터미널에서 MCP가 현재 폴더에 접근할 수 없다고 알리면 남아 있는 등록 프로젝트 폴더에서 터미널을 다시 여세요. 폴더가 있어도 오류가 계속되면 macOS의 앱별 파일 및 폴더 접근을 확인하세요. Mac을 재부팅하면 실행 중인 프로세스는 종료됩니다. 작업을 마치려면 「세션 종료」를 누르세요.',
  action: 'workroom',
  label: '워크룸 열기',
  source: 'docs/claude/workroom.md',
} as const;

const dotLocal = {
  id: 'dev-dot-local',
  question: 'ChatGPT Dot에서 이 기기의 아젠투지를 연결하거나 끊으려면 어떻게 하나요?',
  title: 'Dot 기기별 조회 연결과 해제',
  text: '「AI 연결 (MCP)」에서 ChatGPT Dot의 「연결 시작」을 누릅니다. 그 컴퓨터의 ChatGPT 앱에서 같은 Dot의 「기기」를 열어 컴퓨터 접근 범위를 검토하고 직접 허용하세요. 「연결 글 복사」로 복사한 글을 같은 Dot에 보내세요. 앱을 열어 둔 채 「상태 확인」을 눌러 마지막 조회 시각과 Dot이 답한 기기를 대조하세요. 「연결 끊기」에서 「이 기기 조회 끊기」를 누르면 이전 연결 글은 만료됩니다. 파일과 앱 접근까지 끊으려면 ChatGPT 앱의 Dot → 기기에서 이 컴퓨터의 접근 권한도 철회하세요. 다른 컴퓨터의 연결은 유지됩니다.',
  action: 'ai-mcp',
  label: 'AI 연결 (MCP) 열기',
  source: 'docs/claude/mcp-ops.md',
} as const;

const deviceSyncSameData = {
  id: 'dev-device-sync-same-data',
  question: '두 대 이상의 Mac에서 같은 프로젝트 목록과 기억을 쓰려면?',
  title: '여러 Mac에서 같은 데이터 쓰기',
  text: 'Mac마다 왼쪽 아래 「앱 설정 → 기기·동기화」를 열고 「동기화 시작」을 누르세요. 직접 하실 일은 브라우저에서 Supabase에 한 번 로그인하는 것뿐이에요. 두 번째 Mac부터는 첫 Mac과 같은 Supabase 계정으로 로그인하세요. 앱이 그 계정에서 쓰던 저장소를 찾아 자동으로 연결하고, 없으면 무료 저장소를 새로 만들어요. 키나 코드를 복사할 필요는 없어요. 다른 계정으로 로그인하면 따로 떨어진 저장소가 생기니 계정을 꼭 확인하세요. 「기기·동기화」의 상태가 「동기화 켜짐」으로 바뀌면 끝이에요.',
  action: 'device-sync',
  label: '기기·동기화 열기',
  source: 'docs/claude/supabase-sync.md',
} as const;

const githubDeviceBackup = {
  id: 'dev-github-device-backup',
  question: '기존 프로젝트를 GitHub에 백업하고 새 컴퓨터에서 복원하려면 어떻게 하나요?',
  title: '백업 파일과 비밀번호로 프로젝트 옮기기',
  text: '앱 설정의 「기기·동기화 → 암호화 백업·복원 → 백업하기」에서 비밀번호를 정하고 「GitHub 백업 시작」을 누르세요. 기존 GitHub 저장소에 암호화된 백업을 저장합니다. 저장소가 없는 프로젝트는 선택한 경우에만 비공개 백업 저장소를 만들고 결과에 표시합니다. 완료한 뒤 「복원용 백업 파일 저장」을 눌러 파일을 보관하세요. 프로젝트별 결과에서 실패·건너뜀과 작업 중 변경 제외 안내를 확인하세요. 새 컴퓨터에서는 백업 저장소에 접근할 수 있는 GitHub 계정으로 로그인하고 「암호화 백업·복원 → 복원하기」에서 파일과 비밀번호를 입력한 뒤 복원할 시점을 고르세요. 복원은 새 폴더에 만들며 프로젝트별 「복원됨」과 필요한 미커밋 파일을 확인하세요. 현재 브랜치를 GitHub에 올리려면 「GitHub 커밋 동기화」에서 프로젝트와 미커밋 파일을 먼저 확인하세요.',
  action: 'github',
  label: 'GitHub 연결',
  source: 'docs/claude/project-lifecycle.md',
} as const;

export const HELPDESK_DEV_GUIDES = [
  githubDeviceBackup,
  dotLocal,
  macWorkroomContinuity,
  githubRecovery,
  mailSetup,
  autoReport,
  memoryProjectImport,
  projectFolderAccess,
  projectGitLookup,
  firstLocalProject,
  bookmarkLocalAndCloud,
  windowsTeamsReceiving,
  communityEntry,
  desktopChatEntry,
  remoteTeamsSetup,
  paseoTaskApproval,
  opsReceivingOffline,
  windowsBrowserConnection,
  sharedOpsMemoryReview,
  browserReceiptHistory,
  iphoneBrowserRetry,
  iphoneUiAutomationUnlock,
  iphoneUiAutomation,
  mobileCommunityApprovals,
  mobilePanelReload,
  mobileStatusConnection,
  mobileAutomationAccess,
  hallReportGuide,
  firstMobileSetup,
  workroomSavedConnection,
  previousMobileProject,
  mobileWipeResult,
  externalSession,
  grokProject,
  externalOpsMcp,
  asideProjectPreview,
  egoLiteProjectPreview,
  nativeProjectChat,
  codexMobileEffort,
  paseoEffort,
  customMcp,
  serviceAccountPreparation,
  webPortalGoogle,
  tavilySetup,
  macAiPreparation,
  antigravityLogin,
  antigravityMcp,
  hermesFirstRun,
  hermesMcp,
  hermesRegisteredLogin,
  omherProjectBot,
  localAgentInstructions,
  programProfileAccounts,
  googleWorkspaceConnection,
  workroomDeviceAccess,
  workroomMacPeerApproval,
  agentMobileConfirmation,
  workroomPeerApproval,
  buzzHermesModelCheck,
  jevCredential,
  helpdeskAiReply,
  deviceSyncSameData,
] as const;

export function matchHelpdeskDevGuide(question: string) {
  if (/(?:\bdot\b|닷|도트)/i.test(question) && /아젠투지|연결|끊|해제|기기|접근|조회|connect|disconnect|device|revoke/i.test(question)) return dotLocal;
  if (/\bEgo\s*Lite\b|에고\s*라이트/i.test(question) && /프로젝트|localhost|미리보기|주소|project|preview|URL/i.test(question) && /열기|열었|안 보|안보|안 열|안열|open|show|start/i.test(question)) return egoLiteProjectPreview;
  if (/\bAside\b|어사이드/i.test(question) && /프로젝트|열기|페이지|preview|project|open/i.test(question)) return asideProjectPreview;
  if (/Paseo|파세오|Orca|오르카/i.test(question) && /MCP/i.test(question) && /채팅|대화|chat|conversation/i.test(question)) return nativeProjectChat;
  if (/워크룸|workroom/i.test(question) && /재설치|업데이트|앱(?:을)?\s*닫|앱 교체|재개 결과|resume result|reinstall|app update|clos(e|ing) the app/i.test(question)) return macWorkroomContinuity;
  if (/Vooy|Duet|듀엣|외부\s*MCP|external\s+MCP/i.test(question)
    && /OPS|아젠투지|AgentsToZ|업무\s*보고/i.test(question)) return externalOpsMcp;
  if (/업무\s*보고|hall\s*report|six.hour\s*work\s*report/i.test(question)) return hallReportGuide;
  if (/Paseo|파세오/i.test(question) && /Accept|approv|permit|permission|승인|억셉트|액셉트/i.test(question)) return paseoTaskApproval;
  if (/Paseo|파세오/i.test(question) && /Hermes|헤르메스|헤르매스/i.test(question)) return nativeProjectChat;
  if (/북마크|bookmark/i.test(question) && /히스토리|기록|수정|잘려|동기화|Supabase|history|edit|truncat|sync/i.test(question)) return bookmarkLocalAndCloud;
  if (/Tavily|태빌리|타빌리|태블리/i.test(question) && /키|연결|가입|검색|한도|key|connect|search|quota/i.test(question)) return tavilySetup;
  if (/Vercel|버셀|웹\s*(?:포털|앱)|web\s*(?:portal|app)/i.test(question)
    && /(?:Google|구글).{0,20}(?:로그인|인증|OAuth|오오스|sign.?in|login)|OAuth|오오스|redirect_uri_mismatch|Redirect URL/i.test(question)) return webPortalGoogle;
  if (/\bagy\b|Antigravity|안티\s*그래비[티디]/i.test(question)
    && /\bMCP\b|아젠투지.{0,8}스킬|[/$]agentstoz\b/i.test(question)
    && /등록|설정|연동|없|안\s*보|연결|확인|missing|enable|setup|install|connect/i.test(question)) return antigravityMcp;
  if (/Hermes|헤르메스/i.test(question) && /\bMCP\b/i.test(question)
    && /등록|설정|연동|없|안\s*보|연결|확인|missing|enable|setup|install|connect/i.test(question)) return hermesMcp;
  if (/omher/i.test(question) && /봇|bot|프로필|profile|폴더|folder|프로젝트|project/i.test(question)) return omherProjectBot;
  if (/Hermes|헤르메스/i.test(question) && /등록\s*계정|계정\s*(?:전환|연결)|OAuth|오오스|로그인/i.test(question)) return hermesRegisteredLogin;
  if (/Claude|클로드|MCP/i.test(question) && /폴더.{0,12}신뢰|folder not trusted|trust this folder/i.test(question)) return localAgentInstructions;
  if (/AI 공통 지침|아젠투지.{0,8}(?:스킬|명령)|[/$]agentstoz\b/i.test(question) && /설치|등록|연동|없|안 |enable|missing|install/i.test(question)) return localAgentInstructions;
  if (/Help improve Hermes\?/i.test(question) || /Hermes|헤르메스/i.test(question)
    && /사용 통계|데이터\s*(?:수집|공유)|telemetry|shared metrics|No thanks/i.test(question)) return hermesFirstRun;
  if (/Codex|코덱스|Claude\s*Code|클로드\s*코드|Antigravity|안티그래비티|안티그래비디|Hermes|헤르메스/i.test(question)
    && /설치|install/i.test(question)
    && /한\s*번|원\s*클릭|함께|node\.?js|npm|one\s*click/i.test(question)) return macAiPreparation;
  if (/\bagy\b|Antigravity|안티\s*그래비[티디]/i.test(question)
    && /로그인|인증|계정\s*(?:등록|추가|관리|연결)|코드.{0,12}(?:붙여넣|복사|입력)|OAuth|sign\s*in|login|account\s*(?:set\s*up|add|connect)|paste/i.test(question)) return antigravityLogin;
  if (/\bJev\b|제브|\bTypeSafe\b/i.test(question) && /키|key|연결|등록|connect|한도|제한|사용량|limit|quota|429|본인\s*확인|인증|암호|다시\s*켜|재시작|일시\s*정지|라우팅|resume|restart|verify|authenticat/i.test(question)) return jevCredential;
  if (/헬프데스크|helpdesk/i.test(question) && /답변.{0,12}(?:안|않|없|실패)|(?:missing|failed|no)\s+(?:AI\s+)?(?:answer|reply)/i.test(question)) return helpdeskAiReply;
  if (/프로젝트\s*폴더에\s*접근할\s*수\s*없|cannot access the project folder/i.test(question) ||
    /프로젝트|project|\bGit\b|\bCLI\b/i.test(question) &&
    /operation not permitted|failed to (?:open|read|stat).{0,140}permission denied|폴더.{0,22}(?:접근.{0,8}거부|읽기.{0,8}권한)/i.test(question)) return projectFolderAccess;
  if (/Git에서\s*현재\s*프로젝트를\s*확인하지\s*못|Git could not confirm the current project/i.test(question)) return projectGitLookup;
  if (/프로젝트|project/i.test(question) && /\bGit\b|xcode-select/i.test(question) && /처음|첫|오류|실패|first|error|failed/i.test(question)) return firstLocalProject;
  if (/Buzz|버즈/i.test(question) && /Hermes|헤르메스/i.test(question) && /모델|상태|model|status/i.test(question)) return buzzHermesModelCheck;
  if (/(?:Gmail|지메일|(?:구글|Google)\s*(?:메일|이메일)|(?:메일|이메일|email).{0,8}(?:하나|한\s*개)|(?:one|single)\s+email)/i.test(question)
    && /가입|계정|준비|sign\s*up|account|set\s*up/i.test(question)
    && (/각종\s*계정|서비스\s*계정|service\s+accounts/i.test(question)
      || [
        /GitHub|깃허브/i,
        /Vercel|버셀/i,
        /Supabase|수파베이스/i,
        /Cloudflare|클라우드\s*플레어/i,
        /Google\s*Workspace|구글\s*웍스페이스|구글\s*워크스페이스/i,
      ].filter(pattern => pattern.test(question)).length >= 2)) return serviceAccountPreparation;
  if (/프로그램\s*프로필|program\s+profiles?/i.test(question)
    && /계정|기본|보조|키체인|account|primary|secondary|keychain/i.test(question)) return programProfileAccounts;
  if (/Google\s*Workspace|구글\s*(?:워크|웍)스페이스|\bgws\b/i.test(question)
    && /계정|로그인|연결|등록|설치|오류|권한|JSON|OAuth|CLI|account|connect|install|error/i.test(question)) return googleWorkspaceConnection;
  if (/Grok\s*Bot|그록\s*봇/i.test(question) && /프로젝트|세션|아젠투지|AgentsToZ|MCP/i.test(question)) return grokProject;
  if (/(?:사용자|커스텀)\s*MCP|custom\s+MCP/i.test(question) && /설정|연결|추가|settings|connect|add/i.test(question)) return customMcp;
  if (question.includes('이 앱의 연결 정보 지우기')) return mobileWipeResult;
  if (question.includes('이전 버전의 작업 공간 연결')) return previousMobileProject;
  if (/워크룸|workroom/i.test(question) && (
    /작업할 기기를 연결하세요/i.test(question) ||
    /QR|저장된 연결|연결 준비|이미.{0,12}등록|saved connection/i.test(question) && /휴대폰|아이폰|모바일|iPhone|iPad|phone|mobile/i.test(question)
  )) return workroomSavedConnection;
  if (/워크룸|workroom/i.test(question) && /기기\s*권한|device permissions/i.test(question)) return workroomDeviceAccess;
  if (/워크룸|workroom/i.test(question) && /재인증|reauthenticate|승인|approve/i.test(question) && /Touch\s*ID|맥.*지문|다른\s*(?:Mac|맥)/i.test(question)) return workroomMacPeerApproval;
  if (/에이전트|agent|Codex|Claude/i.test(question) && /Face\s*ID|생체/i.test(question) &&
    /승인|확인|approv|confirm/i.test(question)) return agentMobileConfirmation;
  if (/워크룸|workroom/i.test(question) && /재인증|reauthenticate/i.test(question) && /다른\s*기기|다른\s*iPhone|peer|another device/i.test(question)) return workroomPeerApproval;
  if (/IOS_AUTOMATION_DEVICE_LOCKED/i.test(question) || (/iPhone|iPad|아이폰|아이패드/i.test(question) && /UI\s*(?:자동화|automation)|WebDriverAgent|\bWDA\b|XCTest/i.test(question) && /잠금|unlock|locked|시간 초과|timed out/i.test(question))) return iphoneUiAutomationUnlock;
  if (/WDA|WebDriverAgent|XCUITest|XCTest|\bxtext\b|UI\s*자동화|UI\s+automation/i.test(question) && /iPhone|아이폰|iOS/i.test(question)) return iphoneUiAutomation;
  if (/커뮤니티|community/i.test(question) && /iPhone|iPad|아이폰|아이패드|휴대폰|모바일|mobile/i.test(question)
    && /관리\s*(?:기기|역할)|등록\s*승인|기기\s*승인|admin|approv/i.test(question)) return mobileCommunityApprovals;
  if (/(?:아젠투지|AgentsToZ)\s*(?:모바일|mobile)|TestFlight/i.test(question)
    && /설치|설정|등록|초대|연결|install|setup|invite|connect/i.test(question)) return firstMobileSetup;
  if (/워크룸\s*설정|workroom settings/i.test(question) && /iPhone|아이폰|폰|휴대폰|모바일|mobile/i.test(question)
    && /설정을 불러오지|재인증|다시 확인|Face\s*ID|reauth/i.test(question)) return mobileStatusConnection;
  if (/현황|사용량|통계|usage|status|statistics/i.test(question) && /Mac|맥/i.test(question)
    && /응답하지|응답 없음|다시 확인|재인증|unreachable|not responding|reauth/i.test(question)) return mobileStatusConnection;
  if (/자동화|예약|automation|schedule/i.test(question) && /휴대폰|아이폰|모바일|phone|mobile/i.test(question) && /프로젝트|연결|조회|보이지|안 보|안보|권한|project|connect|missing|permission/i.test(question)) return mobileAutomationAccess;
  if (/브라우저|browser/i.test(question) && /영수증|receipt/i.test(question) && /한도|가득|limit|full/i.test(question)) return browserReceiptHistory;
  if (/windows|윈도우/i.test(question) && (/컴퓨터\s*유즈|computer\s+use/i.test(question)
    || /teams|ops|팀즈/i.test(question) && /등록|수신|권한|목록|enroll|receiv|permission|list/i.test(question))) return windowsTeamsReceiving;
  if (/REMOTE_TEAMS_CONSENT_REQUIRED|teams-registration-unverified|WORKROOM_TEAM_SOURCE_(?:DIRTY|MISMATCH)/i.test(question)
    || /(?:\bTeams\b|팀즈|팀\s*작전)/i.test(question) && /등록|권한|공통\s*(?:인증|동의)|허용\s*프로젝트|커밋|Git|enroll|consent|permission|setup|set\s+up/i.test(question)) return remoteTeamsSetup;
  if (/windows|윈도우/i.test(question) && /(?:아젠투지|AZ|내장|embedded)\s*(?:브라우저|browser)|내\s*chrome|my\s+chrome/i.test(question)) return windowsBrowserConnection;
  if (/CONTROL_PROFILE_REVIEW_REQUIRED/i.test(question)
    || (/공유\s*OPS|운영\s*기억|shared\s*OPS/i.test(question) && /저장|검토|후보|sav|review|candidate/i.test(question))) return sharedOpsMemoryReview;
  if (/세션\s*번호|session\s*(?:number|id)/i.test(question) && /외부|AgentsToZ|아젠투지|MCP|Orca|오르카|앱|app/i.test(question)) return externalSession;
  if (/장기\s*기억|long.term memory/i.test(question) && /프로젝트|project/i.test(question) && /추가|가져오|복원|add|import|restore/i.test(question)) return memoryProjectImport;
  if (/앱\s*비밀번호|app\s*password/i.test(question) && /목록|안\s*보|발급|만들|list|show/i.test(question)) return mailSetup;
  if (/github|깃허브/i.test(question) && /연결.*(오류|실패)|인증.*(막|실패)|verification|required/i.test(question)) return githubRecovery;
  if (/iPhone|iOS|아이폰/i.test(question) && /(?:아젠투지|AZ)\s*(?:브라우저|browser)/i.test(question) && /(?:열리지|열지\s*못|열기\s*실패|안\s*열|열\s*수\s*없|다시\s*열|couldn.t open|failed to open|retry)/i.test(question)) return iphoneBrowserRetry;
  if (/휴대폰|모바일|아이폰|iPhone|iPad|mobile/i.test(question) && /워크룸|프로젝트|workroom|projects/i.test(question) && /불러오지\s*못|화면.{0,10}로드.{0,5}실패|panel.*(?:could not|failed).*load/i.test(question)) return mobilePanelReload;
  if (/자동/i.test(question) && /오류 보고|로그 보내|개발자.*오류/.test(question)) return autoReport;
  if (/아젠투지\s*대화|AgentsToZ\s*(?:chat|dialogue)|OPS|Teams|팀즈/i.test(question)
    && /오프라인|수신.*(?:실패|끊|안\s*되)|작업.*받지|offline|not receiving/i.test(question)) return opsReceivingOffline;
  if (/커뮤니티|community/i.test(question)
    && /입장|가입|참여|\bjoin\b/i.test(question)) return communityEntry;
  if (/(?:아젠투지|AgentsToZ)\s*(?:대화|봇|conversations?|bots?)/i.test(question)
    && /어디|진입|버튼|위치|열|where|open/i.test(question)) return desktopChatEntry;
  // 기기·동기화 (2026-12-18): the same project list and memory on another Mac or computer.
  if (/Mac|맥|컴퓨터|computer/i.test(question)
    && /동기화|같은\s*(?:데이터|프로젝트|목록|기억)|\bsync|same\s+(?:data|projects?|memory)/i.test(question)
    && /두\s*대|2\s*대|여러\s*대|다른|새\s*(?:Mac|맥|컴퓨터)|추가|another|other|second|two|multiple|new/i.test(question)) return deviceSyncSameData;
  return null;
}
