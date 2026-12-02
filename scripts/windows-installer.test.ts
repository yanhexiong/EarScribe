import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const tauri = new URL('../apps/desktop/src-tauri/', import.meta.url);

describe('Windows NSIS installer', () => {
  it('creates EarScribe shortcuts to the rebranded binary', () => {
    const config = JSON.parse(readFileSync(new URL('tauri.conf.json', tauri), 'utf8'));
    const installer = readFileSync(new URL('installer/installer.nsi', tauri), 'utf8');
    expect(config).toMatchObject({
      identifier: 'com.earscribe.desktop',
      productName: 'EarScribe',
      mainBinaryName: 'EarScribe',
    });
    expect(installer).toContain('!pragma warning error all');
    expect(installer).toContain(
      'CreateShortcut "$SMPROGRAMS\\${PRODUCTNAME}.lnk" "$INSTDIR\\${MAINBINARYNAME}.exe"',
    );
    expect(installer).toContain(
      'CreateShortcut "$DESKTOP\\${PRODUCTNAME}.lnk" "$INSTDIR\\${MAINBINARYNAME}.exe"',
    );
  });

  it('bundles English first and Simplified Chinese with automatic language selection', () => {
    const config = JSON.parse(readFileSync(new URL('tauri.conf.json', tauri), 'utf8'));
    expect(config.bundle.windows.nsis).toMatchObject({
      languages: ['English', 'SimpChinese'],
      displayLanguageSelector: false,
    });
  });

  it('uses the localized directory guard in the installer and uninstaller', () => {
    const installer = readFileSync(new URL('installer/installer.nsi', tauri), 'utf8').replaceAll(
      '\r\n',
      '\n',
    );
    const paths = readFileSync(new URL('installer/paths.nsh', tauri), 'utf8');
    expect(installer).toContain(
      'LangString ListeningInvalidInstallDirectory ${LANG_SIMPCHINESE} "请选择使用 ASCII 字符的本地安装目录。安装目录须与听写间学习数据分开，不可使用链接目录。"',
    );
    expect(installer).toContain(
      'LangString ListeningInvalidInstallDirectory ${LANG_ENGLISH} "Choose a local install folder with ASCII characters only. Keep it separate from EarScribe study data and avoid symbolic links or junctions."',
    );

    const message = 'MessageBox MB_ICONSTOP "$(ListeningInvalidInstallDirectory)"';
    for (const callback of ['.onInit', 'un.onInit']) {
      const body = installer.split(`\nFunction ${callback}\n`)[1]?.split('\nFunctionEnd')[0];
      expect(body).toContain('!insertmacro ListeningUseWindowsLanguage');
      expect(body).toContain(message);
    }
    expect(paths).toContain(message);
  });
});
