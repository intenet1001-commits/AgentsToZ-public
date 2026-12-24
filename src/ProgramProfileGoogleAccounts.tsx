import {useState} from 'react';
import {PROGRAM_PROFILE_GOOGLE_ACCOUNT_LIMIT, type ProfileGoogleAccount, type ProgramProfileGoogleAccounts} from './programProfileProtocol';

export type RegisteredProfileGoogleAccount = {id: string; label: string};

export function ProgramProfileGoogleAccountsEditor({value, available, busy, button, input, save, close}: {
  value?: ProgramProfileGoogleAccounts;
  available: RegisteredProfileGoogleAccount[];
  busy: boolean;
  button: string;
  input: string;
  save: (value: ProgramProfileGoogleAccounts | null) => void;
  close: () => void;
}) {
  const [accounts, setAccounts] = useState<ProfileGoogleAccount[]>(value?.accounts ?? []);
  const [primary, setPrimary] = useState(value?.primary ?? '');
  const unused = available.filter(account => !accounts.some(row => row.id === account.id));
  const ready = new Set(available.map(account => account.id));

  function add(id: string) {
    const account = unused.find(row => row.id === id);
    if (!account) return;
    setAccounts([...accounts, {id, alias: Array.from(account.label).slice(0, 40).join('')}]);
    if (!primary) setPrimary(id);
  }

  function remove(id: string) {
    setAccounts(accounts.filter(account => account.id !== id));
    if (primary === id) setPrimary('');
  }

  const renderAccount = (account: ProfileGoogleAccount) => <div key={account.id} className="flex flex-wrap items-end gap-2">
    <label className="min-w-40 flex-1">
      {available.find(row => row.id === account.id)?.label ?? '계정 연결을 다시 확인하세요'} · 별명
      <input required maxLength={40} className={input} value={account.alias} onChange={event=>{
        const alias = event.target.value;
        setAccounts(previous=>previous.map(row=>row.id===account.id?{...row,alias}:row));
      }}/>
    </label>
    {account.id!==primary&&<button type="button" className={button} onClick={()=>setPrimary(account.id)}>기본으로 지정</button>}
    <button type="button" className={button} onClick={()=>remove(account.id)}>연결 해제</button>
  </div>;
  const primaryAccount = accounts.find(account=>account.id===primary);
  const secondaryAccounts = accounts.filter(account=>account.id!==primary);

  return <form onSubmit={event=>{
    event.preventDefault();
    save(accounts.length ? {primary, accounts} : null);
  }}>
    <fieldset disabled={busy} className="space-y-2">
      <legend className="font-medium">Google Workspace CLI</legend>
      <p className="mt-1 font-medium">기본 계정</p>
      {primaryAccount ? renderAccount(primaryAccount) : <p>계정을 추가하거나 기본으로 지정하세요.</p>}
      {secondaryAccounts.length>0&&<div className="space-y-2">
        <p className="font-medium">보조 계정</p>
        {secondaryAccounts.map(renderAccount)}
      </div>}
      {unused.length>0&&accounts.length<PROGRAM_PROFILE_GOOGLE_ACCOUNT_LIMIT&&<label className="block">등록한 계정 추가
        <select className={input} value="" onChange={event=>add(event.target.value)}>
          <option value="">계정 선택</option>
          {unused.map(account=><option key={account.id} value={account.id}>{account.label}</option>)}
        </select>
      </label>}
      {available.length===0&&<p>설정 → 계정 → CLI 계정에서 Google Workspace 계정을 먼저 연결하세요.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={button} disabled={accounts.length>0&&(!primaryAccount||accounts.some(account=>!ready.has(account.id)||!account.alias.trim()))}>Google Workspace 계정 저장</button>
        <button type="button" className={button} onClick={close}>취소</button>
      </div>
    </fieldset>
  </form>;
}
