// How a fake-Mac portal page answers window.confirm/alert: 'accept' (what the e2e files always did), 'dismiss', 'none'
// (the caller handles them, as the journey actor does with acceptDialog), or a handler of its own.
export function handleDialogs(page, dialogs = 'accept') {
  if (dialogs === 'accept') page.on('dialog', dialog => void dialog.accept());
  else if (dialogs === 'dismiss') page.on('dialog', dialog => void dialog.dismiss());
  else if (typeof dialogs === 'function') page.on('dialog', dialogs);
  else if (dialogs !== 'none') throw new Error(`unknown dialog handling: ${dialogs}`);
}
