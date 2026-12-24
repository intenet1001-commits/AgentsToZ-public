import assert from 'node:assert/strict';
import {webkit} from 'playwright';

const build = await Bun.build({
  entrypoints: ['tests/fixtures/workroom-browser-sign-in-choice.tsx'],
  target: 'browser', format: 'esm', define: {'process.env.NODE_ENV': '"production"'},
});
assert.equal(build.success, true, build.logs.join('\n'));
const script = await build.outputs.find(file => file.path.endsWith('.js')).text();
const browser = await webkit.launch({headless: true});
try {
  const page = await browser.newPage();
  await page.setContent('<main></main>');
  await page.addScriptTag({type: 'module', content: script});
  await page.waitForFunction(() => typeof window.offer === 'function');
  const checkbox = page.getByTestId('workroom-browser-sign-in-give-back');
  const fill = page.getByTestId('workroom-browser-sign-in-fill');
  const consentSent = () => page.evaluate(() =>
    window.requests.filter(request => request.operation === 'sign-in-take').map(request => request.giveBack));

  // Choose the option at the earliest observable insertion of a new login wait.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const tick = document.querySelector('[data-testid=workroom-browser-sign-in-give-back]');
      if (!tick) return;
      observer.disconnect();
      tick.click();
      window.firstChoiceClicked = true;
    });
    observer.observe(document.querySelector('main'), {childList: true, subtree: true});
    window.offer(1);
  });
  await page.waitForFunction(() => window.firstChoiceClicked);
  await fill.click();
  assert.deepEqual(await consentSent(), [true], 'the first click belongs to this wait');

  // A distinct wait reuses the visible controls. Its default must be human ownership.
  await page.evaluate(() => window.offer(2));
  await page.waitForFunction(() => !document.querySelector('[data-testid=workroom-browser-sign-in-give-back]').checked);
  assert.equal(await checkbox.isChecked(), false);
  await fill.click();
  assert.deepEqual(await consentSent(), [true, false], 'the new wait needs a fresh choice');
  console.log('PASS: first observable click is preserved and the next wait starts unchecked');
} finally {
  await browser.close();
}
