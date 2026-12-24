import type {Lang} from './i18n';

/** 「세션 카드 복사」 menu copy (src/WorkroomSessionCardMenu.tsx). The card itself stays Korean: the host formats it for AIs. */
export const workroomSessionCardCopy: Record<Lang, {card: string; cardTitle: string; number: string; numberTitle: string; conversation: string; conversationTitle: string;
  loading: string; copiedCard: string; copied: string; failed: string; unavailable: string}> = {
 ko: {card: '세션 카드 복사', cardTitle: '이 세션의 AI·대화 ID·세션 번호·폴더·브랜치·기기를 다른 AI에 붙여넣을 카드로 복사합니다', number: '세션 번호 복사',
  numberTitle: '다른 AI가 이 세션에 메시지를 보낼 때 쓰는 아젠투지 세션 번호(atzs_…)를 복사합니다. 번호는 권한이 아닙니다', conversation: 'AI 대화 ID 복사',
  conversationTitle: '이 세션 AI의 대화 ID(이어 하기·포크에 쓰는 ID)를 복사합니다', loading: '세션 카드를 불러오는 중…', copiedCard: '세션 카드를 복사했습니다. 다른 AI에 붙여넣으세요.', copied: '{what}을(를) 복사했습니다.',
  failed: '클립보드에 복사하지 못했습니다.', unavailable: '이 세션의 카드를 만들지 못했습니다.'},
 en: {card: 'Copy session card', cardTitle: 'Copy this session’s AI, conversation ID, session number, folder, branch and Mac as a card to paste into another AI', number: 'Copy session number',
  numberTitle: 'Copy the AgentsToZ session number (atzs_…) other AIs use to message this session. A number grants nothing', conversation: 'Copy AI conversation ID',
  conversationTitle: 'Copy this session AI’s own conversation ID (used to resume or fork)', loading: 'Loading the session card…', copiedCard: 'Session card copied. Paste it into another AI.', copied: 'Copied: {what}.',
  failed: 'Could not copy to the clipboard.', unavailable: 'Could not make this session’s card.'},
 ja: {card: 'セッションカードをコピー', cardTitle: 'このセッションのAI・会話ID・セッション番号・フォルダ・ブランチ・Macを、ほかのAIに貼り付けるカードとしてコピーします', number: 'セッション番号をコピー',
  numberTitle: 'ほかのAIがこのセッションにメッセージを送るときのAgentsToZセッション番号(atzs_…)をコピーします。番号は権限ではありません', conversation: 'AI会話IDをコピー',
  conversationTitle: 'このセッションのAIの会話ID(再開・フォークに使うID)をコピーします', loading: 'セッションカードを読み込み中…', copiedCard: 'セッションカードをコピーしました。ほかのAIに貼り付けてください。', copied: '{what}をコピーしました。',
  failed: 'クリップボードにコピーできませんでした。', unavailable: 'このセッションのカードを作れませんでした。'},
 'zh-CN': {card: '复制会话卡片', cardTitle: '将此会话的 AI、对话 ID、会话编号、文件夹、分支和 Mac 复制为可粘贴给其他 AI 的卡片', number: '复制会话编号',
  numberTitle: '复制其他 AI 向此会话发送消息时使用的 AgentsToZ 会话编号（atzs_…）。编号不代表权限', conversation: '复制 AI 对话 ID',
  conversationTitle: '复制此会话 AI 自己的对话 ID（用于继续或分叉）', loading: '正在加载会话卡片…', copiedCard: '已复制会话卡片，可粘贴给其他 AI。', copied: '已复制{what}。',
  failed: '无法复制到剪贴板。', unavailable: '无法生成此会话的卡片。'},
 es: {card: 'Copiar tarjeta de sesión', cardTitle: 'Copia la IA, el ID de conversación, el número de sesión, la carpeta, la rama y el Mac de esta sesión como una tarjeta para pegar en otra IA', number: 'Copiar número de sesión',
  numberTitle: 'Copia el número de sesión de AgentsToZ (atzs_…) que otras IA usan para escribir a esta sesión. Un número no concede permisos', conversation: 'Copiar ID de conversación de la IA',
  conversationTitle: 'Copia el ID de conversación propio de la IA de esta sesión (para reanudar o bifurcar)', loading: 'Cargando la tarjeta de sesión…', copiedCard: 'Tarjeta de sesión copiada. Pégala en otra IA.', copied: 'Copiado: {what}.',
  failed: 'No se pudo copiar al portapapeles.', unavailable: 'No se pudo crear la tarjeta de esta sesión.'},
 fr: {card: 'Copier la carte de session', cardTitle: 'Copie l’IA, l’ID de conversation, le numéro de session, le dossier, la branche et le Mac de cette session sous forme de carte à coller dans une autre IA', number: 'Copier le numéro de session',
  numberTitle: 'Copie le numéro de session AgentsToZ (atzs_…) que d’autres IA utilisent pour écrire à cette session. Un numéro n’accorde aucun droit', conversation: 'Copier l’ID de conversation de l’IA',
  conversationTitle: 'Copie l’ID de conversation propre à l’IA de cette session (pour reprendre ou bifurquer)', loading: 'Chargement de la carte de session…', copiedCard: 'Carte de session copiée. Collez-la dans une autre IA.', copied: 'Copié : {what}.',
  failed: 'Impossible de copier dans le presse-papiers.', unavailable: 'Impossible de créer la carte de cette session.'},
 de: {card: 'Sitzungskarte kopieren', cardTitle: 'Kopiert KI, Gesprächs-ID, Sitzungsnummer, Ordner, Branch und Mac dieser Sitzung als Karte zum Einfügen in eine andere KI', number: 'Sitzungsnummer kopieren',
  numberTitle: 'Kopiert die AgentsToZ-Sitzungsnummer (atzs_…), mit der andere KIs dieser Sitzung schreiben. Eine Nummer gewährt keine Rechte', conversation: 'KI-Gesprächs-ID kopieren',
  conversationTitle: 'Kopiert die eigene Gesprächs-ID der KI dieser Sitzung (zum Fortsetzen oder Abzweigen)', loading: 'Sitzungskarte wird geladen…', copiedCard: 'Sitzungskarte kopiert. In eine andere KI einfügen.', copied: 'Kopiert: {what}.',
  failed: 'Konnte nicht in die Zwischenablage kopieren.', unavailable: 'Die Karte dieser Sitzung konnte nicht erstellt werden.'},
};
