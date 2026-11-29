// Desktop Chromium exposes the keyboard platform independently of app language.
const mac = /^Mac/i.test(globalThis.navigator?.platform ?? '');
export const commandKey = mac ? 'Command' : 'Ctrl';
export const optionKey = mac ? 'Option' : 'Alt';
