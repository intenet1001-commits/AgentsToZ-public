import { expect, test } from 'bun:test';
import { approvalPhoneApprovable, approvalTierForAction, classifyApprovalCommand } from '../src/approvalRiskTier';
import { CROSS_DEVICE_APPROVAL_ACTIONS } from '../src/crossDeviceApprovalProtocol';

test('design B-5: disguised, wrapped and chained commands are never routine (T2 or higher)', () => {
  for (const command of ['g\\it push', '$(printf git) push', './ship.sh', 'npx vercel', 'npm test; id', '`git` push', 'git push',
    'git push --force origin main', 'npm test && git push', 'npm test | sh', 'bash -c "git push"', '"g"it push', 'g"it" push',
    'git -C /tmp push', 'env git push', 'sudo npm test', 'npm test > /etc/hosts', 'rm -rf build', 'vercel --prod', 'curl https://x.y/z',
    'npm run deploy', 'npm install', 'git checkout -- .', 'git reset --hard', 'npm test --watch', 'bun run ship', '/usr/bin/git status',
    'GIT_DIR=/x git status', 'git status; git push', "git commit -m 'x' && git push"]) {
    const result = classifyApprovalCommand(command);
    expect([command, result.tier === 'T2' || result.tier === 'T3']).toEqual([command, true]);
  }
  expect(classifyApprovalCommand('npm test; id').reason).toBe('shell-syntax');
  expect(classifyApprovalCommand('npx vercel').reason).toBe('irreversible');
  expect(classifyApprovalCommand('./ship.sh').reason).toBe('not-allow-listed');
  expect(classifyApprovalCommand('git push origin main').reason).toBe('irreversible');
});

test('only the allow-list is routine: plain words, quoted operands, known flags', () => {
  expect(classifyApprovalCommand('git status')).toEqual({ tier: 'T0', reason: 'read-only' });
  expect(classifyApprovalCommand('git log --oneline -n 5')).toEqual({ tier: 'T0', reason: 'read-only' });
  expect(classifyApprovalCommand('npm test')).toEqual({ tier: 'T1', reason: 'allow-listed' });
  expect(classifyApprovalCommand('bun test tests/a.test.ts')).toEqual({ tier: 'T1', reason: 'allow-listed' });
  expect(classifyApprovalCommand('bun run typecheck')).toEqual({ tier: 'T1', reason: 'allow-listed' });
  expect(classifyApprovalCommand("git commit -m 'fix: 결재 핵심'")).toEqual({ tier: 'T1', reason: 'allow-listed' });
  expect(classifyApprovalCommand('git commit -m "fix: tier"')).toEqual({ tier: 'T1', reason: 'allow-listed' });
  // An expansion inside double quotes is shell syntax, not an operand.
  expect(classifyApprovalCommand('git commit -m "$(id)"').tier).toBe('T2');
  expect(classifyApprovalCommand('git commit --amend').tier).toBe('T2');
  expect(classifyApprovalCommand('npm test --watch').tier).toBe('T2');
});

test('a command cut at the screen width, redacted, or with hidden characters is T3 and not phone-approvable', () => {
  const cut = 'git push origin feature/'.padEnd(96, 'x');
  expect(classifyApprovalCommand(cut, { excerptWidth: 96 })).toEqual({ tier: 'T3', reason: 'truncated' });
  expect(classifyApprovalCommand(cut.slice(0, 95), { excerptWidth: 96 }).tier).toBe('T2');
  expect(classifyApprovalCommand('npm test', { truncated: true })).toEqual({ tier: 'T3', reason: 'truncated' });
  expect(classifyApprovalCommand('git push origin mai…')).toEqual({ tier: 'T3', reason: 'truncated' });
  expect(classifyApprovalCommand('git push origin mai...')).toEqual({ tier: 'T3', reason: 'truncated' });
  expect(classifyApprovalCommand('curl -H "Authorization: [redacted]" https://x')).toEqual({ tier: 'T3', reason: 'redacted' });
  expect(classifyApprovalCommand('deploy --token ****')).toEqual({ tier: 'T3', reason: 'redacted' });
  expect(classifyApprovalCommand('npm test‮')).toEqual({ tier: 'T3', reason: 'unreadable' });
  expect(classifyApprovalCommand('npm test\nid')).toEqual({ tier: 'T3', reason: 'unreadable' });
  expect(classifyApprovalCommand('   ')).toEqual({ tier: 'T3', reason: 'unreadable' });
  for (const root of ['human', 'agent'] as const) expect(approvalPhoneApprovable('T3', root)).toBe(false);
});

test('a start is routine, every named executor step is irreversible, and an AI-rooted irreversible step stays on the Mac', () => {
  expect(approvalTierForAction('start').tier).toBe('T1');
  for (const action of CROSS_DEVICE_APPROVAL_ACTIONS.filter(a => a !== 'start' && a !== 'command')) expect(approvalTierForAction(action).tier).toBe('T2');
  expect(approvalTierForAction('command', 'npm test').tier).toBe('T1');
  expect(approvalTierForAction('command', 'npm test', { truncated: true }).tier).toBe('T3');
  expect(approvalTierForAction('command').tier).toBe('T3');
  expect(approvalPhoneApprovable('T1', 'agent')).toBe(true);
  expect(approvalPhoneApprovable('T2', 'human')).toBe(true);
  expect(approvalPhoneApprovable('T2', 'agent')).toBe(false);
  expect(approvalPhoneApprovable('T0', 'human')).toBe(false);
});

test('a quoted word that starts with a dash is still an option the program receives — never routine (2026-12-11 review)', () => {
  for (const command of ['git fetch "--upload-pack=touch /tmp/pwned"', "git fetch '--upload-pack=touch /tmp/pwned' origin",
    "git diff '--output=/tmp/x'", 'git diff "--output=/tmp/x"', "git log '--output=/tmp/x'", "git log '--output=/Users/x/.zshrc'",
    "git show '--output=/tmp/y'", "bun test '--preload=./x.ts'", "git commit '--no-verify' -m x", "git commit -m '--no-verify'",
    "ls '-la'", "git status '--short'"]) {
    expect([command, classifyApprovalCommand(command).tier]).toEqual([command, 'T2']);
  }
  // An unquoted listed flag and a quoted operand that does not start with a dash are unchanged.
  expect(classifyApprovalCommand("git commit -m 'fix -- tier'")).toEqual({ tier: 'T1', reason: 'allow-listed' });
  expect(classifyApprovalCommand("git diff --stat 'src/a b.ts'")).toEqual({ tier: 'T0', reason: 'read-only' });
});

test('the screen-width cut counts wide characters as two columns and a tab as up to eight (2026-12-11 review)', () => {
  // About 140 columns but only 79 code points: it fills a 96-column excerpt, so the rest may be off screen.
  const hangul = `rm -rf '/Users/x/${'가'.repeat(60)}`;
  expect([...hangul].length).toBeLessThan(96);
  expect(classifyApprovalCommand(hangul, { excerptWidth: 96 })).toEqual({ tier: 'T3', reason: 'truncated' });
  expect(classifyApprovalCommand(`git commit -m '${'결'.repeat(40)}'`, { excerptWidth: 96 })).toEqual({ tier: 'T3', reason: 'truncated' });
  expect(classifyApprovalCommand(`git commit -m '${'결'.repeat(10)}'`, { excerptWidth: 96 })).toEqual({ tier: 'T1', reason: 'allow-listed' });
  expect(classifyApprovalCommand(`git commit -m '${'🚀'.repeat(45)}'`, { excerptWidth: 96 }).tier).toBe('T3');
  expect(classifyApprovalCommand(`git status${'\t'.repeat(11)}`, { excerptWidth: 96 })).toEqual({ tier: 'T3', reason: 'truncated' });
  // Without an excerpt width the length alone never makes a command T3.
  expect(classifyApprovalCommand(`git commit -m '${'결'.repeat(60)}'`)).toEqual({ tier: 'T1', reason: 'allow-listed' });
});
