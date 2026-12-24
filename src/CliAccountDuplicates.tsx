import {useState} from 'react';
import {cliAccountPlainName, duplicateAccountGroupNotice, duplicateAccountGroups, type CliAccountIdentities, type CliAccountSummary} from './cliAccountProtocol';

/**
 * Local management only (2026-12-01): profiles that hold one login, said once per group with the masked login, the one to
 * keep, and the existing 「목록에서 제외」 for the others. Removing still takes a second press, and the Mac still refuses
 * while the profile is signing in or running a task.
 */
export function CliAccountDuplicates({items,aliases,identities,preferred=null,busy,onArchive,className='',buttonClassName=''}:{
  items: CliAccountSummary[]; aliases: Record<string,string>; identities: CliAccountIdentities;
  /** The profile in use here (this Mac's default or the project's choice): suggested to keep when it is in the group. */
  preferred?: string | null;
  busy: boolean; onArchive: (id: string) => void; className?: string; buttonClassName?: string;
}) {
  const [confirming,setConfirming] = useState('');
  const groups = duplicateAccountGroups(items,aliases,identities,preferred);
  if (!groups.length) return null;
  const name = (id: string) => cliAccountPlainName(id, items);
  return <>{groups.map(group => <div key={group.ids.join(',')} role="status" className={className} data-testid="cli-account-duplicate-group">
    <p className="break-words">{duplicateAccountGroupNotice(group,items)}</p>
    {group.removable.map(id => {const s = items.find(i => i.id === id);
      return <button key={id} type="button" className={buttonClassName} data-testid={`cli-account-duplicate-archive-${id}`}
        disabled={busy || !s || s.loginState === 'authenticating'}
        onClick={() => {if (confirming !== id) {setConfirming(id); return;} setConfirming(''); onArchive(id);}}>
        {confirming === id ? `한 번 더 눌러 ‘${name(id)}’ 제외` : `‘${name(id)}’ 목록에서 제외`}
      </button>;})}
  </div>)}</>;
}
