/**
 * 기기 이식 화면 문구 — no Node imports, so both the engine (src/deviceTransplant.ts) and the panel
 * (src/DeviceTransplantSection.tsx) read the same plain Korean for every code. A code missing here is shown as it is.
 */

/** Short, plain Korean for each item code a transplant receipt can carry. */
export const DEVICE_TRANSPLANT_CODE_TEXT:Record<string,string>={
  TARGET_NOT_EMPTY:'폴더에 다른 내용이 있어 건너뛰었습니다. 다른 폴더를 고르세요.',
  TARGET_NOT_FOLDER:'그 경로는 폴더가 아니라 건너뛰었습니다.',
  TARGET_UNSAFE_CONFIG:'저장소 설정이 주소를 바꾸거나 인증 프로그램을 불러서 건너뛰었습니다.',
  TARGET_INCOMPLETE_CLONE:'지난번 받기가 중간에 끊긴 폴더입니다. 폴더를 확인한 뒤 다른 폴더를 고르세요.',
  TARGET_UNREADABLE:'폴더를 읽지 못했습니다.',
  TARGET_PATH_INVALID:'폴더 경로를 확인하세요.',
  TARGET_DUPLICATE:'한 폴더에 두 프로젝트를 옮길 수 없습니다.',
  LOCK_BUSY:'다른 작업이 이 폴더를 쓰고 있어 건너뛰었습니다.',
  ITEM_NOT_IN_BACKUP:'이 백업에 없는 프로젝트입니다.',
  BACKUP_ITEM_NOT_PUSHED:'백업에 올라가지 않은 프로젝트입니다.',
  NOTHING_TO_TRANSPLANT:'옮길 브랜치가 없습니다.',
  SOURCE_UNRESOLVED:'원격 저장소 주소를 찾지 못했습니다.',
  SOURCE_URL_CREDENTIALS:'주소에 로그인 정보가 들어 있어 쓰지 않았습니다.',
  SOURCE_URL_UNSUPPORTED:'지원하지 않는 저장소 주소입니다.',
  SOURCE_REPO_MISMATCH:'백업한 저장소와 주소가 다릅니다.',
  CLONE_FAILED:'저장소를 받지 못했습니다. 비공개 저장소면 이 기기의 GitHub 로그인을 확인하세요.',
  CLONE_OUTCOME_UNKNOWN:'받기 결과를 모릅니다. 다시 실행하면 폴더부터 확인합니다.',
  TRANSPLANT_INTERRUPTED:'앱이 꺼지는 중이라 멈췄습니다. 다시 실행하면 폴더부터 확인합니다.',
  TRANSPLANT_FAILED:'옮기는 중 문제가 생겼습니다.',
  GIT_UNAVAILABLE:'git을 실행하지 못했습니다.',
  BACKUP_REF_MISSING:'백업의 커밋을 받지 못했습니다.',
  BRANCH_NOT_CREATED:'브랜치를 만들지 못했습니다.',
  RESTORE_BRANCH_CONFLICT:'복원 브랜치 이름에 이미 다른 커밋이 있습니다.',
  WIP_BRANCH_CONFLICT:'커밋 안 한 작업 브랜치 이름에 이미 다른 커밋이 있습니다.',
  WIP_BRANCH_NOT_CREATED:'커밋 안 한 작업 브랜치를 만들지 못했습니다.',
  MANIFEST_REF_INVALID:'백업 기록의 브랜치 이름이 올바르지 않아 옮기지 않았습니다.',
  CURRENT_BRANCH_NOT_IN_BACKUP:'쓰던 브랜치가 백업에 없어 기본 브랜치를 열었습니다.',
  CHECKOUT_FAILED:'쓰던 브랜치를 열지 못했습니다.',
  HEAD_MISMATCH:'열린 브랜치가 백업과 다릅니다.',
  CHECKOUT_MISSING:'저장소는 받았지만 작업 파일을 열지 못했습니다. 이어서 실행하세요.',
  BRANCH_CASE_CONFLICT:'대소문자만 다른 브랜치가 이미 있어 만들지 않았습니다.',
  TARGET_INSIDE_GIT_DIR:'그 폴더는 다른 저장소의 .git 안이라 받지 않았습니다. 다른 폴더를 고르세요.',
  // Plan-time skips (src/deviceTransplantRoutes.ts).
  NOT_SELECTED:'고르지 않았습니다.',
  MAPPING_BLOCKED:'옮길 폴더를 정하지 못했습니다.',
  TRANSPLANT_RELPATH_GIT_DIR:'폴더 경로가 .git 폴더 안을 가리킵니다. 다른 폴더를 고르세요.',
  TRANSPLANT_TARGET_OUTSIDE_ROOT:'폴더가 링크를 따라 루트 폴더 밖을 가리킵니다. 다른 폴더를 고르세요.',
};

/** Step 4 (프로젝트 등록) per item. */
export const DEVICE_TRANSPLANT_PORT_TEXT:Record<string,string>={
  created:'프로젝트로 등록했습니다. 「Push」 버튼을 눌러야 다른 기기에도 보입니다.',
  existing:'이 폴더는 이미 등록된 프로젝트라 그대로 두었습니다.',
  failed:'프로젝트로 등록하지 못했습니다. 프로젝트 목록에서 직접 추가하세요.',
  pending:'아직 프로젝트로 등록하지 않았습니다. 이어서 실행하세요.',
  notOpened:'작업 파일을 열지 못해 프로젝트로 등록하지 않았습니다. 이어서 실행하세요.',
};

/** Step 5 (장기기억 연결) per item. */
export const DEVICE_TRANSPLANT_MEMORY_TEXT:Record<string,string>={
  linked:'장기기억을 옛 기기의 기억에 연결했습니다. 장기기억 패널에서 Pull을 실행하세요. 처음에 「원격 백업 없음」이 보이는 것은 정상입니다.',
  tracked:'저장소에 장기기억 설정이 들어 있습니다. 장기기억 패널에서 Pull을 실행하세요.',
  other:'이 폴더에는 다른 장기기억이 연결돼 있어 바꾸지 않았습니다.',
  none:'옛 기기에서 장기기억을 쓰지 않던 프로젝트입니다.',
  'existing-repository':'이미 있던 저장소라 장기기억 설정을 건드리지 않았습니다. 필요하면 장기기억 패널에서 직접 연결하세요.',
  failed:'장기기억을 연결하지 못했습니다. 장기기억 패널에서 직접 연결하세요.',
};

/** What the folder holds now (preview), in the screen's words. */
export const DEVICE_TRANSPLANT_FOLDER_TEXT:Record<string,string>={
  absent:'새 폴더에 받습니다.',
  empty:'빈 폴더에 받습니다.',
  'same-repo':'이미 있는 같은 저장소입니다. 현재 브랜치와 작업 파일은 그대로 두고 브랜치만 더합니다.',
  other:'다른 내용이 있는 폴더라 덮어쓰지 않습니다. 다른 폴더를 고르세요.',
  'not-folder':'그 경로는 폴더가 아닙니다. 다른 폴더를 고르세요.',
  unreadable:'폴더를 읽지 못했습니다.',
  unknown:'옮길 폴더를 아직 정하지 못했습니다.',
};

/** What became of each project in a transplant receipt. */
export const DEVICE_TRANSPLANT_ITEM_STATUS_TEXT:Record<string,string>={
  done:'옮김',partial:'일부만 옮김',skipped:'건너뜀',failed:'실패',unknown:'결과 확인 필요',
};
/** The whole transplant. */
export const DEVICE_TRANSPLANT_STATUS_TEXT:Record<string,string>={
  running:'진행 중',complete:'모두 옮김',partial:'일부만 옮김',failed:'옮기지 못함',
};
/** How a project arrived. */
export const DEVICE_TRANSPLANT_MODE_TEXT:Record<string,string>={
  clone:'새 폴더에 받음',fetch:'이미 있던 저장소에 브랜치만 더함',
};
/** 「다시 확인」 per item. */
export const DEVICE_TRANSPLANT_VERIFY_TEXT={
  notTransplanted:'옮기지 않은 프로젝트입니다.',
  folderUnknown:'폴더를 찾지 못했습니다. 프로젝트 목록에서 폴더를 확인하세요.',
  refsOk:(total:number)=>`브랜치 ${total}개가 백업과 같습니다.`,
  refsFailed:(failed:number)=>`백업과 다른 브랜치가 ${failed}개 있습니다.`,
  registered:'프로젝트로 등록돼 있습니다.',
  notRegistered:'프로젝트로 등록돼 있지 않습니다.',
  memory:{match:'옛 기기의 장기기억에 연결돼 있습니다.',other:'다른 장기기억이 연결돼 있습니다.',absent:'장기기억이 연결돼 있지 않습니다. 장기기억 패널에서 연결하세요.',
    left:'이미 있던 저장소라 장기기억을 연결하지 않았습니다. 필요하면 장기기억 패널에서 연결하세요.',none:''} as Record<string,string>,
} as const;

/** The largest backup file the import accepts (src/deviceTransplantManifestImport.ts), checked before reading it. */
export const DEVICE_TRANSPLANT_FILE_MAX_BYTES=256*64*1024+256*1024;
