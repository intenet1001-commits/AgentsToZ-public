import {legacyBrowserSpace,profileForBrowserHubSpace,readBrowserHubActiveSession,readBrowserHubLayout,type BrowserHubProfile} from './browserHubSpaces';
import {groupKeychainLogins,keychainListCache,keychainSaveScope,keychainUnlinkOutcome,parseKeychainLoginList,SHARED_PROFILE_SCOPE,type KeychainGroup,type KeychainLogin,type KeychainUnlinkOutcome} from './browserKeychainProfiles';
import {BROWSER_KEYCHAIN_BROWSE, browserKeychainRefusal, browserKeychainViewRequest} from './browserKeychainRefusal';
import {invoke, isTauri} from '@tauri-apps/api/core';
import {Globe, KeyRound, Mail} from 'lucide-react';
import {useEffect, useId, useRef, useState, useSyncExternalStore} from 'react';
import {browserProfileOptionLabel, linkedChromeProfileKey, type BrowserProfile} from './browserProfile';
import type {Lang} from './i18n';
import {MailAccountsPanel} from './MailAccountsPanel';
import {BROWSER_LOGIN_PATHS} from './browserLoginPaths';
import {WorkroomSignInSetting} from './WorkroomBrowserSignInBar';

const copy = {
  ko: {
    chrome:'Chrome 프로필', chromeHelp:'선택한 Chrome 프로필에 대응하는 아젠투지 브라우저가 열립니다. 아젠투지에서 처음 로그인한 뒤에는 같은 프로필을 열어 로그인 상태를 이어서 사용할 수 있습니다.',
    profile:'Chrome 프로필 선택', chromeDefault:'프로필을 선택하세요', loading:'프로필을 확인하는 중…',
    chromeOpen:'아젠투지 브라우저에서 열기', chromeOpenSite:'이 사이트를 선택한 프로필에서 열기', chromeError:'Chrome 프로필을 불러오지 못했습니다.', profileError:'프로필을 열지 못했습니다. 아젠투지 브라우저가 직접 사용 중인지 확인한 뒤 다시 시도하세요.',
    chromeImport:'Chrome 북마크 가져오기', chromeReimport:'Chrome 북마크 다시 가져오기',
    chromeImportHelp:'선택한 Chrome 프로필에서 새 웹 주소를 아젠투지 북마크에 추가합니다. 기존 북마크의 제목과 분류, 로그인 상태는 그대로 유지됩니다.',
    chromeImportFailed:'Chrome 북마크를 가져오지 못했습니다. 선택한 프로필을 확인한 뒤 다시 시도하세요.',
    keychain:'아젠투지 브라우저 키체인', keychainHelp:'저장 창에서 아이디·비밀번호를 한 번 입력하면 Apple 암호 앱과 Google 비밀번호 관리자에도 함께 추가할 수 있습니다(각 앱의 가져오기로 마무리).',
    choose:'무엇을 등록할까요?',
    mailChoice:BROWSER_LOGIN_PATHS.ko.mailChoice, mailChoiceHelp:BROWSER_LOGIN_PATHS.ko.mailChoiceHelp,
    siteChoice:'웹사이트 로그인', siteChoiceHelp:'자주 쓰는 사이트의 아이디·비밀번호',
    siteTitle:'웹사이트 로그인 보관', siteLead:'사이트마다 아이디·비밀번호 한 쌍을 이 Mac의 키체인에 보관합니다. 꺼내 보거나 바꿀 때 Mac에서 본인 인증을 합니다.',
    savedApple:'이 Mac 키체인에 저장했습니다. 열린 「암호」 앱에서 파일 > 암호 가져오기를 누르고 Finder에 표시된 「Apple-암호-가져오기.csv」를 고르세요.',
    savedGoogle:'이 Mac 키체인에 저장했습니다. Chrome에 열린 Google 비밀번호 관리자 설정에서 「비밀번호 가져오기 → 파일 선택」으로 Finder에 표시된 「Google-비밀번호-가져오기.csv」를 고르세요.',
    savedBoth:'이 Mac 키체인에 저장했습니다. ① 열린 「암호」 앱: 파일 > 암호 가져오기 → 「Apple-암호-가져오기.csv」 ② Chrome의 Google 비밀번호 관리자 설정: 비밀번호 가져오기 → 「Google-비밀번호-가져오기.csv」. 두 파일은 Finder에 표시됩니다.',
    importLife:'가져오기 파일에는 비밀번호가 암호화되지 않은 채 들어 있습니다. 가져오기를 마치면 바로 지우세요. 늦어도 10분 뒤 자동으로 지워집니다.',
    savedExportFailed:'이 Mac 키체인에는 저장했지만 가져오기 파일을 만들지 못했습니다. 다시 저장해 보세요.',
    purge:'가져오기 파일 지금 지우기', purged:'가져오기 파일을 지웠습니다.', googleOpenFailed:'Google 가져오기 페이지를 Chrome에서 열지 못했습니다. passwords.google.com의 설정에서 가져오기를 진행하세요.',
    address:'사이트 주소', useCurrent:'현재 사이트 사용', save:'로그인 저장·수정', view:'저장한 로그인 보기', remove:'삭제',
    invalid:'관리할 사이트의 HTTPS 주소를 입력하세요.', busy:'Mac의 확인 창에서 진행해 주세요.',
    saved:'이 사이트의 로그인을 저장했습니다.', viewed:'로그인 확인 창을 닫았습니다.', removed:'이 사이트의 로그인을 삭제했습니다.',
    cancelled:'작업이 취소되어 저장 여부를 확인하지 못했습니다. 저장한 로그인 보기로 확인하거나 다시 시도하세요.', focusLost:'Mac 인증 중 앱이 비활성화되어 작업을 중단했습니다. 앱을 앞으로 가져와 다시 시도하세요.', expired:'확인 시간이 지나 작업을 완료하지 못했습니다. 저장한 로그인을 확인하거나 다시 시도하세요.', missing:'이 사이트의 저장된 로그인이 없습니다.', unavailable:'Mac 키체인에 접근할 수 없습니다. 앱이 앞에 있는지와 로그인 키체인 상태를 확인하세요.',
    badLogin:'아이디와 비밀번호를 확인하세요.',
    saveTo:'저장할 키체인', saveShared:'모든 프로필 공용',
    saveToHelp:'저장하는 로그인은 고른 프로필에서만 자동 입력에 씁니다. 모든 프로필에서 쓰려면 「모든 프로필 공용」을 고르세요.',
    byProfile:'프로필별 로그인', listOpen:'프로필별로 보기', listAgain:'다시 보기', listHelp:'Mac 인증 뒤 저장한 사이트 주소와 연결된 프로필만 보여 줍니다. 아이디·비밀번호는 보이지 않습니다.',
    listFailed:'목록을 불러오지 못했습니다. 다시 시도하세요.', listCancelled:'Mac 인증이 취소되어 목록을 보여 주지 못했습니다.',
    filtered:(name:string)=>`「${name}」 프로필의 키체인`, showAll:'모든 프로필 보기',
    groupProfile:(name:string,current:boolean)=>current?`「${name}」 프로필 · 지금 프로필`:`「${name}」 프로필`,
    groupShared:'모든 프로필 공용', groupUnlinked:'연결된 프로필 없음', groupUnreadable:'확인하지 못한 로그인',
    unlinkedHelp:'어느 프로필도 자동 입력에 쓰지 않는 로그인입니다. 「선택」 뒤 삭제하거나 프로필에 다시 연결하세요.',
    emptyProfile:'이 프로필에 저장한 로그인이 없습니다.', more:'처음 200개까지만 보입니다.', pick:'선택',
  },
  en: {
    chrome:'Chrome profile', chromeHelp:'Open the AgentsToZ Browser profile paired with your Chrome profile. Sign in once in AgentsToZ to reuse that session the next time you open the same profile.',
    profile:'Select Chrome profile', chromeDefault:'Choose a profile', loading:'Checking profiles…',
    chromeOpen:'Open in AgentsToZ Browser', chromeOpenSite:'Open this site in the selected profile', chromeError:'Could not load Chrome profiles.', profileError:'Could not open this profile. Check that you control AgentsToZ Browser and try again.',
    chromeImport:'Import Chrome bookmarks', chromeReimport:'Import Chrome bookmarks again',
    chromeImportHelp:'Add new web addresses from the selected Chrome profile to AgentsToZ bookmarks. Existing titles, categories, and sign-ins are preserved.',
    chromeImportFailed:'Could not import Chrome bookmarks. Check the selected profile and try again.',
    keychain:'AgentsToZ browser keychain', keychainHelp:'Enter the username and password once in the save dialog to add them to Apple Passwords and Google Password Manager too (finished with each app’s import).',
    choose:'What do you want to register?',
    mailChoice:BROWSER_LOGIN_PATHS.en.mailChoice, mailChoiceHelp:BROWSER_LOGIN_PATHS.en.mailChoiceHelp,
    siteChoice:'Website login', siteChoiceHelp:'A username and password for a site you use',
    siteTitle:'Website logins', siteLead:'Keep one username and password per site in this Mac’s keychain. Your Mac authenticates you before you view or change it.',
    savedApple:'Saved in this Mac’s keychain. In the Passwords app, choose File > Import Passwords and pick “Apple-암호-가져오기.csv” shown in Finder.',
    savedGoogle:'Saved in this Mac’s keychain. In the Google Password Manager settings opened in Chrome, choose Import passwords → Select file and pick “Google-비밀번호-가져오기.csv” shown in Finder.',
    savedBoth:'Saved in this Mac’s keychain. ① Passwords app: File > Import Passwords → “Apple-암호-가져오기.csv” ② Google Password Manager settings in Chrome: Import passwords → “Google-비밀번호-가져오기.csv”. Both files are shown in Finder.',
    importLife:'The import files hold the password unencrypted. Delete them as soon as the import is done; they are removed after 10 minutes at the latest.',
    savedExportFailed:'Saved in this Mac’s keychain, but the import files couldn’t be written. Try saving again.',
    purge:'Delete import files now', purged:'The import files were deleted.', googleOpenFailed:'Couldn’t open Google’s import page in Chrome. Import from Settings on passwords.google.com.',
    address:'Site address', useCurrent:'Use current site', save:'Save or edit login', view:'View saved login', remove:'Delete',
    invalid:'Enter the site’s HTTPS address.', busy:'Continue in the Mac dialog.',
    saved:'The login was saved.', viewed:'The login dialog closed.', removed:'The login was deleted.',
    cancelled:'The action was cancelled and saving was not confirmed. View the saved login or try again.', focusLost:'The app lost focus during Mac authentication. Bring it forward and try again.', expired:'The request expired before it completed. Check the saved login or try again.', missing:'There’s no saved login for this site.', unavailable:'Couldn’t access the Mac keychain. Check that the app is active and the login keychain is available.',
    badLogin:'Check the username and password.',
    saveTo:'Save to keychain', saveShared:'Shared by all profiles',
    saveToHelp:'A saved login fills in only for the chosen profile. Choose “Shared by all profiles” to use it everywhere.',
    byProfile:'Logins by profile', listOpen:'Show by profile', listAgain:'Show again', listHelp:'After Mac authentication, shows saved site addresses and their profiles only. Usernames and passwords stay hidden.',
    listFailed:'Couldn’t load the list. Try again.', listCancelled:'Mac authentication was cancelled, so the list isn’t shown.',
    filtered:(name:string)=>`Keychain of “${name}”`, showAll:'Show all profiles',
    groupProfile:(name:string,current:boolean)=>current?`“${name}” · current profile`:`“${name}”`,
    groupShared:'Shared by all profiles', groupUnlinked:'No linked profile', groupUnreadable:'Logins that couldn’t be read',
    unlinkedHelp:'No profile fills in these logins. Select one to delete it or link it to a profile again.',
    emptyProfile:'No logins saved for this profile.', more:'Only the first 200 are shown.', pick:'Select',
  },
};
type KeychainAction = 'scope' | 'save' | 'view' | 'browse' | 'remove' | 'purge';
type KeychainResult = 'saved' | 'saved-apple' | 'saved-google' | 'saved-apple-google' | 'saved-export-failed' | 'viewed' | 'removed' | 'cancelled' | 'focus-lost' | 'expired' | 'missing' | 'purged';
type ChromeBookmarkRefresh = { added: number; duplicates: number; checkedAt: string };
const chromeBookmarkReceiptKey = 'agentstoz.browser.chrome-bookmark-refresh.';

function readChromeBookmarkRefresh(profileId: string): Date | null {
  if (!linkedChromeProfileKey(profileId)) return null;
  try {
    const value = localStorage.getItem(chromeBookmarkReceiptKey + profileId);
    if (!value) return null;
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  } catch { return null; }
}
/** The profile the person is in when the screen has no browser of its own (App Settings): the browser's active Space. */
function activeBrowserProfileKey(): string {
  try {
    const id=readBrowserHubActiveSession(localStorage);
    return id===legacyBrowserSpace.id?id:profileForBrowserHubSpace(id)??legacyBrowserSpace.profileKey;
  } catch { return legacyBrowserSpace.profileKey; }
}
function savedBrowserProfiles(): BrowserHubProfile[] {
  try { return readBrowserHubLayout(localStorage).profiles; } catch { return [{profileKey:legacyBrowserSpace.profileKey,profileName:legacyBrowserSpace.profileName}]; }
}

/** 「list」 (Mac authentication, then addresses and profile keys only). Null with the reason word when nothing was listed. */
export async function listKeychainLogins(): Promise<{list: ReturnType<typeof parseKeychainLoginList>; reason?: string}> {
  const answer=await invoke<string>('browser_keychain',{operation:'list',address:''});
  const list=parseKeychainLoginList(answer);
  if(list)return {list};
  try { const value=JSON.parse(answer) as {state?:unknown;reason?:unknown}; if(value?.state==='failed'&&typeof value.reason==='string')return {list:null,reason:value.reason}; } catch { /* below */ }
  return {list:null};
}

/** 「unlink」: the deleted profile's key leaves every saved login's list (one Mac authentication). Three states, never retried. */
export async function unlinkKeychainProfile(profileKey: string): Promise<KeychainUnlinkOutcome> {
  try { return keychainUnlinkOutcome({value: await invoke<string>('browser_keychain',{operation:'unlink',address:'',profileKey})}); }
  catch (thrown) { return keychainUnlinkOutcome({thrown}); }
  finally { keychainListCache.clear(); }
}

/** Google Password Manager's settings, where 「Import passwords」 takes the CSV (no app may write to it directly). */
export const GOOGLE_PASSWORD_IMPORT_URL = 'https://passwords.google.com/options?ep=1';
/** The notice for a keychain result, and whether Google's import page and the import files follow it. */
export function browserKeychainOutcome(result: KeychainResult): {notice: 'saved' | 'savedApple' | 'savedGoogle' | 'savedBoth' | 'savedExportFailed' | 'viewed' | 'removed' | 'cancelled' | 'focusLost' | 'expired' | 'missing' | 'purged'; google: boolean; imports: boolean} {
  switch (result) {
    case 'focus-lost': return {notice: 'focusLost', google: false, imports: false};
    case 'saved-apple': return {notice: 'savedApple', google: false, imports: true};
    case 'saved-google': return {notice: 'savedGoogle', google: true, imports: true};
    case 'saved-apple-google': return {notice: 'savedBoth', google: true, imports: true};
    case 'saved-export-failed': return {notice: 'savedExportFailed', google: false, imports: false};
    default: return {notice: result, google: false, imports: false};
  }
}

function siteOrigin(address: string): string | null {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' && !url.username && !url.password ? url.origin : null;
  } catch { return null; }
}

export function browserKeychainAddress(address: string): string | null {
  if (address.length > 2048 || /[\x00-\x1f\x7f\\]/.test(address)) return null;
  const value = address.trim();
  if (!value || value.startsWith('/')) return null;
  return siteOrigin(value.includes('://') ? value : `https://${value}`);
}

export function BrowserHubAccess({lang, currentUrl, siteOnly=false,onOpenMailSetup,onOpenProfile,profilesForScope,sessionId,currentProfileKey,openKeychain}: {lang: Lang; currentUrl: string | null; siteOnly?:boolean;onOpenMailSetup?:(url:string)=>void|Promise<void>;onOpenProfile?:(profileKey:string,url:string|undefined,profileName:string)=>Promise<boolean>;profilesForScope?:readonly BrowserHubProfile[];sessionId?:string;
  /** The profile this browser is in; logins saved here go to its keychain. Without it, the browser's active profile. */
  currentProfileKey?:string;
  /** Opened from a profile's own page in 프로필 관리: the keychain, filtered to that profile. */
  openKeychain?:{profileKey:string;nonce:number}|null}) {
  const [panel, setPanel] = useState<'chrome' | 'keychain' | null>(siteOnly?'keychain':null);
  // Mail accounts and website logins both live in the Mac keychain, but they are different jobs: the person picks one
  // first, and only that one's fields show (2026-11-18 — the two forms ran together and read as one).
  const [kind, setKind] = useState<'site' | 'mail'>('site');
  const [profiles, setProfiles] = useState<BrowserProfile[] | null>(null);
  const [profileId, setProfileId] = useState('');
  const [bookmarkReceipt, setBookmarkReceipt] = useState<{ profileId: string; checkedAt: Date } | null>(null);
  const currentSite = currentUrl ? siteOrigin(currentUrl) : null;
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const keychainBusy = useRef(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [imports, setImports] = useState(false);
  const [globalScope,setGlobalScope]=useState(false),[scopedProfiles,setScopedProfiles]=useState<string[]>([]);
  // Each AgentsToZ Browser profile has its keychain (2026-12-12). The list is memory-only and read after Mac authentication.
  const hubProfiles=profilesForScope??savedBrowserProfiles();
  const hereProfile=currentProfileKey??activeBrowserProfileKey();
  const [saveTarget,setSaveTarget]=useState<string>(hereProfile);
  useEffect(()=>{setSaveTarget(hereProfile);},[hereProfile]);
  const [filter,setFilter]=useState<string|null>(null),[scopeOpen,setScopeOpen]=useState(false);
  const loginList=useSyncExternalStore(keychainListCache.subscribe,()=>keychainListCache.get());
  useEffect(()=>{
    if(!openKeychain)return;
    setPanel('keychain');setKind('site');setFilter(openKeychain.profileKey);setNotice('');setError('');
  },[openKeychain?.nonce]);
  const ko=lang==='ko';
  const panelId = useId(), native = isTauri(), mac = native && /Macintosh/.test(navigator.userAgent);
  const t = lang === 'ko' ? copy.ko : copy.en, paths = BROWSER_LOGIN_PATHS[lang === 'ko' ? 'ko' : 'en'];
  const chromeAvailable = !siteOnly && !!onOpenProfile;
  useEffect(() => {
    if (!native || (panel !== 'keychain' && (panel !== 'chrome' || !chromeAvailable))) return;
    let alive = true;
    void invoke<BrowserProfile[]>('list_browser_profiles').then(all => {
      const rows=all.filter(row=>linkedChromeProfileKey(row.id));
      if (!alive) return;
      setProfiles(rows); setProfileId(prior => rows.some(row => row.id === prior) ? prior : rows[0]?.id ?? '');
    }).catch(() => {if (alive) {setProfiles([]);setError(t.chromeError);}});
    return () => {alive = false;};
  }, [native, panel, chromeAvailable, t.chromeError]);
  if (!native || (!mac && !chromeAvailable)) return null;
  const toggle = (next: 'chrome' | 'keychain') => {
    setNotice('');setError('');
    if (next === 'chrome') setProfiles(null);
    if (next === 'keychain') setAddress(currentSite ?? '');
    setPanel(panel === next ? null : next);
  };
  const profileKey = linkedChromeProfileKey(profileId);
  const bookmarkCheckedAt = bookmarkReceipt?.profileId === profileId ? bookmarkReceipt.checkedAt : readChromeBookmarkRefresh(profileId);
  async function refreshChromeBookmarks() {
    if (busy || !profileKey) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await invoke<ChromeBookmarkRefresh>('portal_refresh_chrome_bookmarks', { profileId });
      const checkedAt = new Date(result.checkedAt);
      if (!Number.isSafeInteger(result.added) || !Number.isSafeInteger(result.duplicates) || !Number.isFinite(checkedAt.getTime())) {
        throw Error(t.chromeImportFailed);
      }
      setBookmarkReceipt({ profileId, checkedAt });
      try { localStorage.setItem(chromeBookmarkReceiptKey + profileId, checkedAt.toISOString()); } catch { /* Optional history. */ }
      setNotice(ko ? '새 북마크 ' + result.added + '개 추가 · 이미 있는 주소 ' + result.duplicates + '개'
        : result.added + ' new bookmarks added · ' + result.duplicates + ' addresses already present');
    } catch (reason) {
      setError(ko && typeof reason === 'string' && reason.length <= 180 && /[가-힣]/.test(reason) ? reason : t.chromeImportFailed);
    } finally {
      setBusy(false);
    }
  }
  const openProfile = async (url?: string) => {
    if (!profileKey || !onOpenProfile) return;
    setBusy(true);setError('');
    try { if (!await onOpenProfile(profileKey,url,profiles?.find(profile=>profile.id===profileId)?.profileName.slice(0,60)||profileKey)) setError(t.profileError); }
    catch {setError(t.profileError);}
    finally {setBusy(false);}
  };
  const scopeChoices=new Map(hubProfiles.map(profile=>[profile.profileKey,profile.profileName]));
  for(const linked of profiles??[]){
    const key=linkedChromeProfileKey(linked.id);
    if(key&&!scopeChoices.has(key))scopeChoices.set(key,linked.profileName);
  }
  const origin = browserKeychainAddress(address);
  const manage = async (operation: KeychainAction) => {
    // 「browse」 names no site: after Mac authentication the person picks one of the saved sites in a native window.
    if (operation !== 'browse' && !origin) {setError(t.invalid);return;}
    if (keychainBusy.current) return;
    keychainBusy.current = true;
    setBusy(true);setError('');setNotice('');
    try {
      const saveScope=operation==='save'?keychainSaveScope(saveTarget===SHARED_PROFILE_SCOPE?null:saveTarget,saveTarget===SHARED_PROFILE_SCOPE):null;
      const result = await invoke<KeychainResult>('browser_keychain', {operation, address: operation === 'browse' ? '' : origin, ...(operation==='scope'?{profileScope:globalScope?['*']:scopedProfiles}:{}),...(saveScope?{profileScope:saveScope}:{})});
      // The list read before this change may no longer be true.
      if(operation==='save'||operation==='remove'||operation==='scope')keychainListCache.clear();
      const outcome = browserKeychainOutcome(result);
      setNotice(operation==='scope'&&result==='saved'?(ko?'저장한 로그인의 프로필 범위를 변경했습니다.':'The saved login’s profile access was updated.'):operation === 'browse' && result === 'missing' ? BROWSER_KEYCHAIN_BROWSE[lang === 'ko' ? 'ko' : 'en'].none : t[outcome.notice]);
      if (operation === 'save' || operation === 'purge') setImports(outcome.imports);
      if (outcome.google) {
        const profile = profiles?.find(row => row.id === profileId);
        try { await invoke('open_in_chrome', {url: GOOGLE_PASSWORD_IMPORT_URL, profileDirectory: profile?.profileDirectory ?? null}); }
        catch {setError(t.googleOpenFailed);}
      }
    }
    // Each refusal says its own reason; one sentence for all of them hid which step had stopped.
    catch (reason) {setError(reason === 'invalid' ? t.badLogin : browserKeychainRefusal(reason, lang === 'ko' ? 'ko' : 'en') ?? t.unavailable);}
    finally {keychainBusy.current = false;setBusy(false);}
  };
  const loadList = async ()=>{
    if(keychainBusy.current)return;
    keychainBusy.current=true;setBusy(true);setError('');setNotice('');
    try{
      const {list,reason}=await listKeychainLogins();
      if(list)keychainListCache.set(list);
      else setError(reason==='cancelled'?t.listCancelled:reason==='focus-lost'?t.focusLost:reason==='expired'?t.expired:t.listFailed);
    }catch(reason){setError(browserKeychainRefusal(reason, lang === 'ko' ? 'ko' : 'en') ?? t.listFailed);}
    finally{keychainBusy.current=false;setBusy(false);}
  };
  const pickLogin=(login:KeychainLogin)=>{
    setAddress(login.origin);setNotice('');setError('');
    const linked=(login.profiles??[]).filter(key=>scopeChoices.has(key));
    setGlobalScope(!!login.profiles?.includes(SHARED_PROFILE_SCOPE));setScopedProfiles(linked);setScopeOpen(true);
  };
  const groupTitle=(group:KeychainGroup)=>group.kind==='profile'?t.groupProfile(group.profileName,group.current):group.kind==='shared'?t.groupShared:group.kind==='unlinked'?t.groupUnlinked:t.groupUnreadable;
  // Chrome-linked profiles are profiles even when no Space has them open (2026-12-12 review): grouped under Chrome's name.
  const linkedProfiles=Array.from(scopeChoices,([profileKey,profileName])=>({profileKey,profileName})).filter(profile=>!hubProfiles.some(hub=>hub.profileKey===profile.profileKey));
  const chromeName=(key:string)=>{const suffix=key.slice('chrome-linked-'.length);return ko?`Chrome 프로필 ${suffix==='default'?'기본':suffix}`:`Chrome profile ${suffix==='default'?'Default':suffix}`;};
  const groups=loginList?groupKeychainLogins(loginList.logins,hubProfiles,hereProfile,filter,{linked:linkedProfiles,chromeName}):[];
  const filterName=filter?hubProfiles.find(profile=>profile.profileKey===filter)?.profileName??linkedProfiles.find(profile=>profile.profileKey===filter)?.profileName??null:null;
  const fill = async (field:'username'|'password')=>{
    if(!sessionId||!currentSite||keychainBusy.current)return;
    keychainBusy.current=true;setError('');
    setNotice(ko?'Mac 확인이 끝나면 웹페이지의 해당 입력란을 클릭하세요.':'After Mac authentication, click the corresponding field on the page.');
    try{
      await invoke('fill_personal_browser_login',{sessionId,field});
      setNotice(ko?'선택한 입력란을 채웠습니다.':'Filled the selected field.');
    }catch(error){
      setNotice('');
      setError(String(error)==='profile-not-approved'
        ? (ko?'먼저 이 프로필에 로그인 사용을 허용하세요.':'Allow this profile to use the saved login first.')
        : (ko?'로그인을 채우지 못했습니다. 페이지와 입력란을 확인하세요.':'Could not fill the login. Check the page and field.'));
    }finally{keychainBusy.current=false;}
  };
  return <div className="browser-hub-access">
    {!siteOnly&&<div className="browser-hub-row">
      {chromeAvailable&&<button className="wb-control-btn" type="button" aria-expanded={panel==='chrome'} data-testid="browser-hub-picker-toggle" aria-controls={panelId} disabled={busy} onClick={()=>toggle('chrome')}>
        <Globe size={16} aria-hidden="true"/>{t.chrome}
      </button>}
      {mac&&<button className="wb-control-btn" type="button" aria-expanded={panel==='keychain'} aria-controls={panelId} disabled={busy} onClick={()=>toggle('keychain')}>
        <KeyRound size={16} aria-hidden="true"/>{t.keychain}
      </button>}
    </div>}
    {panel&&(panel!=='chrome'||chromeAvailable)&&<div id={panelId} className="browser-hub-access-panel" data-testid={`browser-hub-${panel}`}>
      {panel==='chrome'?<>
        <p>{t.chromeHelp}</p>
        <label className="browser-hub-field">{t.profile}<select disabled={busy||profiles===null} value={profileId} onChange={event=>{setProfileId(event.target.value);setNotice('');setError('');}}>
          <option value="">{profiles===null?t.loading:t.chromeDefault}</option>
          {profiles?.map(profile=><option key={profile.id} value={profile.id}>{browserProfileOptionLabel(profile)}</option>)}
        </select></label>
        <div className="browser-hub-row">
          <button type="button" className="wb-control-btn" disabled={busy||!profileId} data-testid="browser-hub-picker-open" onClick={()=>void openProfile()}>{t.chromeOpen}</button>
          {currentSite&&<button type="button" className="wb-control-btn" disabled={busy||!profileId} onClick={()=>void openProfile(currentSite)}>{t.chromeOpenSite}</button>}
        </div>
        <div className="browser-hub-chrome-import">
          <p className="browser-hub-section-lead">{t.chromeImportHelp}</p>
          <button type="button" className="wb-control-btn" disabled={busy||!profileKey} data-testid="browser-hub-chrome-refresh"
            onClick={()=>void refreshChromeBookmarks()}>{bookmarkCheckedAt?t.chromeReimport:t.chromeImport}</button>
          {bookmarkCheckedAt&&<p className="browser-hub-section-lead">{ko?'최근 가져오기 ':'Last imported '}
            <time dateTime={bookmarkCheckedAt.toISOString()}>{bookmarkCheckedAt.toLocaleString(ko?'ko-KR':'en-US')}</time>
          </p>}
          {notice&&<p role="status">{notice}</p>}
        </div>
      </>:<>
        {/* Signing in by hand needs none of this: each profile keeps its own login (2026-12-20). Said before any choice. */}
        <div className="browser-hub-login-paths" data-testid="browser-hub-login-person-path"><p className="browser-hub-section-lead">{paths.personPath}</p><p className="browser-hub-section-lead">{paths.keychainPurpose}</p></div>
        {!siteOnly&&<div className="browser-hub-kind" role="group" aria-label={t.choose} data-testid="browser-hub-keychain-kind">
          <p className="browser-hub-kind-title">{t.choose}</p>
          <div className="browser-hub-kind-options">
            {([['site',Globe,t.siteChoice,t.siteChoiceHelp],['mail',Mail,t.mailChoice,t.mailChoiceHelp]] as const).map(([value,Icon,label,help])=>
              <button key={value} type="button" className="browser-hub-kind-option" aria-pressed={kind===value} disabled={busy}
                data-testid={`browser-hub-kind-${value}`} onClick={()=>{setKind(value);setNotice('');setError('');}}>
                <Icon size={20} aria-hidden="true"/><span><strong>{label}</strong><small>{help}</small></span>
              </button>)}
          </div>
        </div>}
        {!siteOnly&&kind==='mail'?<MailAccountsPanel lang={lang==='ko'?'ko':'en'} guided onOpenSetup={onOpenMailSetup}/>:<section className="browser-hub-site" aria-label={t.siteTitle} data-testid="browser-hub-site-logins">
        <div><h4 className="browser-hub-section-title"><Globe size={16} aria-hidden="true"/>{t.siteTitle}</h4><p className="browser-hub-section-lead">{t.siteLead}</p></div>
        <section className="browser-hub-keychain-groups" data-testid="browser-hub-keychain-groups" aria-label={filterName?t.filtered(filterName):t.byProfile}>
          <div className="browser-hub-row">
            <h5 className="browser-hub-section-title">{filterName?t.filtered(filterName):t.byProfile}</h5>
            {filter&&<button type="button" className="wb-control-btn" data-variant="ghost" data-testid="browser-hub-keychain-filter-clear" onClick={()=>setFilter(null)}>{t.showAll}</button>}
            <button type="button" className="wb-control-btn" disabled={busy} data-testid="browser-hub-keychain-list" onClick={()=>void loadList()}>
              <KeyRound size={16} aria-hidden="true"/>{loginList?t.listAgain:t.listOpen}
            </button>
          </div>
          {!loginList&&<p className="browser-hub-section-lead">{t.listHelp}</p>}
          {groups.map(group=><div key={group.kind==='profile'?group.profileKey:group.kind} className="browser-hub-keychain-group" data-testid="browser-hub-keychain-group" data-kind={group.kind} data-profile-key={group.kind==='profile'?group.profileKey:undefined}>
            <h6>{groupTitle(group)} <span className="browser-hub-keychain-count">{group.logins.length}</span></h6>
            {group.kind==='unlinked'&&<p className="browser-hub-section-lead">{t.unlinkedHelp}</p>}
            {group.logins.length===0?<p className="browser-hub-section-lead">{t.emptyProfile}</p>:<ul>
              {group.logins.map(login=><li key={login.origin}><span>{login.origin}</span>
                {group.kind!=='unreadable'&&<button type="button" className="wb-control-btn" data-variant="ghost" disabled={busy} data-testid="browser-hub-keychain-pick" aria-label={`${t.pick} · ${login.origin}`} onClick={()=>pickLogin(login)}>{t.pick}</button>}
              </li>)}
            </ul>}
          </div>)}
          {loginList?.more&&<p className="browser-hub-section-lead">{t.more}</p>}
        </section>
        <button type="button" className="wb-control-btn" disabled={busy} data-testid="browser-hub-keychain-library" onClick={()=>void manage('browse')}>
          <KeyRound size={16} aria-hidden="true"/>{ko?'저장한 로그인 검색':'Search saved logins'}
        </button>
        <label className="browser-hub-field">{t.address}<input value={address} disabled={busy} onChange={event=>{setAddress(event.target.value);setNotice('');setError('');}}
          inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={2048} placeholder="https://example.com"/></label>
        <label className="browser-hub-field">{t.saveTo}<select data-testid="browser-hub-keychain-save-to" value={saveTarget} disabled={busy} onChange={event=>setSaveTarget(event.target.value)}>
          {hubProfiles.map(profile=><option key={profile.profileKey} value={profile.profileKey}>{profile.profileName}</option>)}
          {!hubProfiles.some(profile=>profile.profileKey===saveTarget)&&saveTarget!==SHARED_PROFILE_SCOPE&&<option value={saveTarget}>{saveTarget}</option>}
          <option value={SHARED_PROFILE_SCOPE}>{t.saveShared}</option>
        </select></label>
        <p className="browser-hub-section-lead">{t.saveToHelp}</p>
        <div className="browser-hub-row">
          <button type="button" className="wb-control-btn" disabled={busy||!currentSite} onClick={()=>{setAddress(currentSite!);setNotice('');setError('');}}>{t.useCurrent}</button>
          <button type="button" className="wb-control-btn" disabled={busy||!origin} onClick={()=>void manage('save')}>{t.save}</button>
          {/* Never off for an empty address: that was a button that did nothing. An empty field opens the saved-site list. */}
          <button type="button" className="wb-control-btn" disabled={busy} data-testid="browser-hub-keychain-view" onClick={()=>{const request=browserKeychainViewRequest(address,origin);if(request==='invalid'){setNotice('');setError(t.invalid);}else void manage(request);}}>{t.view}</button>
          <button type="button" className="wb-control-btn" disabled={busy||!origin} onClick={()=>void manage('remove')}>{t.remove}</button>
        </div>
        {scopeChoices.size>0&&<details className="browser-hub-keychain-scope" open={scopeOpen} onToggle={event=>setScopeOpen((event.currentTarget as HTMLDetailsElement).open)}>
          <summary>{ko?'자동 입력 권한 관리':'Manage autofill access'}</summary>
          <fieldset>
          <legend>{ko?'이 로그인에 접근할 수 있는 프로필':'Profiles that can use this login'}</legend>
          <label><input type="checkbox" checked={globalScope} disabled={busy} onChange={event=>setGlobalScope(event.target.checked)}/><span>{ko?'모든 프로필':'All profiles'}</span></label>
          {!globalScope&&Array.from(scopeChoices,([key,name])=><label key={key}>
            <input type="checkbox" checked={scopedProfiles.includes(key)} disabled={busy} onChange={event=>{
              const checked=event.target.checked;
              setScopedProfiles(previous=>checked?[...previous,key]:previous.filter(value=>value!==key));
            }}/><span>{name}</span>
          </label>)}
          <button type="button" className="wb-control-btn" disabled={busy||!origin||(!globalScope&&!scopedProfiles.length)}
            onClick={()=>void manage('scope')}>{ko?'선택 범위 적용':'Apply scope'}</button>
          </fieldset>
        </details>}
        {sessionId&&currentSite&&<div className="browser-hub-row">
          <button type="button" className="wb-control-btn" onClick={()=>void fill('username')}>{ko?'현재 페이지에 아이디 입력':'Fill username on this page'}</button>
          <button type="button" className="wb-control-btn" onClick={()=>void fill('password')}>{ko?'현재 페이지에 비밀번호 입력':'Fill password on this page'}</button>
        </div>}
        {origin&&<output className="browser-hub-origin">{origin}</output>}
        {!address.trim()&&!busy&&<p className="browser-hub-section-lead" data-testid="browser-hub-keychain-browse-hint">{BROWSER_KEYCHAIN_BROWSE[lang === 'ko' ? 'ko' : 'en'].hint}</p>}
        {(notice||busy)&&<p role="status">{busy?t.busy:notice}</p>}
        {imports&&!busy&&<div className="browser-hub-row" data-testid="browser-hub-keychain-imports">
          <p>{t.importLife}</p>
          <button type="button" className="wb-control-btn" disabled={!origin} onClick={()=>void manage('purge')}>{t.purge}</button>
        </div>}
        <p className="browser-hub-section-lead">{t.keychainHelp}</p>
        {!siteOnly&&<WorkroomSignInSetting lang={lang}/>}
        </section>}
      </>}
      {error&&<p role="alert">{error}</p>}
    </div>}
  </div>;
}
