import {createRoot} from 'react-dom/client';
import {AccountSetsSettings,ProjectAccounts} from '../../src/AccountSets';
/** 계정 세트 over the real request handlers (tests/fixtures/platform-account-switcher-server.ts ?view=sets). */
function App(){
  return <main className="fixture">
    <section data-testid="fixture-sets"><AccountSetsSettings language="ko"/></section>
    <section data-testid="fixture-project-accounts" className="detail-fold-group"><ProjectAccounts targetId="project-one" language="ko"/></section>
  </main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
