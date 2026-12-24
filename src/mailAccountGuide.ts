import {mailVaultSlot} from './accountVault';

export type MailProvider='google'|'naver'|'daum'|'icloud';
export type MailGuide={provider:MailProvider;name:string;origin:string;steps:readonly string[];helpUrl:string;setupUrl:string};

const GOOGLE_APP_PASSWORD_SETUP='https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fmyaccount.google.com%2Fapppasswords';

/** Only providers supported by the native IMAP reader. Links lead to the provider's own pages. */
export function mailAccountGuide(input:string,lang:'ko'|'en'='ko'):MailGuide|null {
 const address=mailVaultSlot(input)?.slice(5);if(!address)return null;
 const domain=address.split('@')[1];
 const ko=lang==='ko';
 if(domain==='gmail.com'||domain==='googlemail.com')return {provider:'google',name:'Gmail',origin:'https://mail.google.com',steps:ko?['Google 계정 선택 화면에서 등록할 주소를 선택합니다. 목록에 없으면 다른 계정 사용을 누릅니다.','선택한 계정에서 2단계 인증을 켜고 이 앱용 비밀번호를 만듭니다.','생성된 앱 비밀번호를 다음 보안 창에만 입력합니다.']:['Choose the address you are adding on the Google account screen. If it is missing, select Use another account.','Turn on 2-Step Verification and create an app password for the selected account.','Enter the app password only in the secure dialog.'],helpUrl:`https://support.google.com/accounts/answer/185833?hl=${lang}`,setupUrl:GOOGLE_APP_PASSWORD_SETUP};
 if(domain==='naver.com')return {provider:'naver',name:ko?'네이버 메일':'Naver Mail',origin:'https://mail.naver.com',steps:ko?['네이버 메일 환경설정 → POP3/IMAP 설정에서 IMAP/SMTP를 사용함으로 켭니다.','네이버 2단계 인증을 켜고 애플리케이션 비밀번호를 만듭니다.','생성된 비밀번호를 다음 보안 창에만 입력합니다.']:['Enable IMAP/SMTP in Naver Mail settings.','Turn on two-step verification and create an application password.','Enter the application password only in the secure dialog.'],helpUrl:'https://help.naver.com/service/30029/contents/21344',setupUrl:'https://nid.naver.com/user2/help/myInfoV2?lang=ko_KR'};
 if(domain==='daum.net'||domain==='hanmail.net')return {provider:'daum',name:ko?'다음 메일':'Daum Mail',origin:'https://mail.daum.net',steps:ko?['다음 메일 설정에서 IMAP을 사용함으로 켭니다.','다음 회원정보의 계정 보안에서 2단계 인증과 앱 비밀번호를 설정합니다.','생성된 비밀번호를 다음 보안 창에만 입력합니다.']:['Enable IMAP in Daum Mail settings.','Set up two-step verification and an app password in Daum account security.','Enter the app password only in the secure dialog.'],helpUrl:'https://cs.daum.net/faq/service/43/category/9234/detail/35948',setupUrl:'https://cs.daum.net/faq/service/43/category/9234/detail/35948'};
 if(domain==='icloud.com'||domain==='me.com'||domain==='mac.com')return {provider:'icloud',name:ko?'iCloud 메일':'iCloud Mail',origin:'https://www.icloud.com',steps:ko?['Apple 계정에서 이중 인증을 켭니다.','로그인 및 보안 → 앱 암호에서 전용 암호를 생성합니다.','생성된 암호를 다음 보안 창에만 입력합니다.']:['Turn on two-factor authentication for your Apple Account.','Generate an app-specific password under Sign-In and Security.','Enter the password only in the secure dialog.'],helpUrl:`https://support.apple.com/${ko?'ko-kr':'en-us'}/102654`,setupUrl:'https://account.apple.com/'};
 return null;
}
