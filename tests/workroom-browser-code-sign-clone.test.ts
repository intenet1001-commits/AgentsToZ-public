import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// 2026-11-18: 8addc178 turned off Chromium's MacAppCodeSignClone inside the fixtures-only command-line handler, so release
// builds (v2882, v2883) still ran Main from /var/folders/.../code_sign_clone and every phone feature stayed refused with
// NATIVE_MAIN_REQUIRED. The switch must be in the handler every build compiles.
const source=readFileSync(join(import.meta.dir,'..','native/workroom-browser/src/lib.rs'),'utf8');

test('the command-line handler that turns off MacAppCodeSignClone is compiled in every build',()=>{
 const handler=source.indexOf('fn on_before_command_line_processing');
 expect(handler).toBeGreaterThan(0);
 const before=source.slice(Math.max(0,handler-200),handler);
 // Only the attribute directly above the fn would gate it; mock keychain may stay fixtures-only inside the body.
 expect(before.trimEnd().endsWith('#[cfg(feature="fixtures")]')).toBe(false);
 const body=source.slice(handler,source.indexOf('}}\n}}',handler));
 expect(body).toContain('features_with_code_sign_clone_off');
 expect(body).toContain('"disable-features"');
});

test('the feature list keeps the features already disabled and adds the clone once',()=>{
 const fn=source.slice(source.indexOf('fn features_with_code_sign_clone_off'));
 expect(fn).toContain('"MacAppCodeSignClone"');
 expect(fn).toContain('split(\',\')');
 expect(fn).toContain('contains(&"MacAppCodeSignClone")');
});
