import { translate } from '../i18n/messages';

let nextConfirmation = 0;

export async function confirmAction(message: string): Promise<boolean> {
  const locale = document.documentElement.lang === 'en' ? 'en' : 'zh-CN';
  const t = (value: string, en?: string) => translate(locale, value, en);
  const previousFocus = document.activeElement;
  const id = `action-confirmation-${++nextConfirmation}`;
  const dialog = document.createElement('dialog');
  dialog.className = 'action-confirmation';
  dialog.setAttribute('aria-labelledby', id + '-title');
  dialog.setAttribute('aria-describedby', id + '-message');
  const heading = document.createElement('h2');
  heading.id = id + '-title';
  heading.textContent = t('确认操作', 'Confirm action');
  const text = document.createElement('p');
  text.id = id + '-message';
  text.textContent = t(message);
  const form = document.createElement('form');
  form.method = 'dialog';
  const cancel = document.createElement('button');
  cancel.className = 'button button--outline';
  cancel.textContent = t('取消', 'Cancel');
  cancel.value = 'cancel';
  cancel.autofocus = true;
  const accept = document.createElement('button');
  accept.className = 'button button--primary';
  accept.textContent = t('确认', 'Confirm');
  accept.value = 'confirm';
  form.append(cancel, accept);
  dialog.append(heading, text, form);
  document.body.append(dialog);
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected)
          previousFocus.focus({ preventScroll: true });
        resolve(dialog.returnValue === 'confirm');
      },
      { once: true },
    );
    dialog.showModal();
  });
}
