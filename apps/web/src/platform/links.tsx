import { useState, type ComponentPropsWithoutRef } from 'react';
import { useCopy } from '../i18n/context';
import { settingsUrl } from './bridge';
import { usePlatform } from './context';

type LinkProps = Omit<ComponentPropsWithoutRef<'a'>, 'target'>;

export function PlatformSettingsLink({
  hash = 'models',
  ...props
}: Omit<LinkProps, 'href'> & { hash?: string }) {
  const platform = usePlatform();
  return (
    <a
      {...props}
      href={settingsUrl(hash)}
      target={platform.settingsInNewTab ? '_blank' : undefined}
      rel="noopener noreferrer"
      onClick={(event) => {
        props.onClick?.(event);
        if (
          event.defaultPrevented ||
          platform.settingsInNewTab ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey
        )
          return;
        event.preventDefault();
        platform.openSettings(hash);
      }}
    />
  );
}

export function ExternalLink(props: LinkProps) {
  const platform = usePlatform();
  return (
    <a
      {...props}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        props.onClick?.(event);
        if (event.defaultPrevented || !props.href || platform.kind !== 'android') return;
        event.preventDefault();
        platform.openExternalUrl(props.href);
      }}
    />
  );
}

export function PlatformDownloadLink({ filename, ...props }: LinkProps & { filename?: string }) {
  const t = useCopy();
  const platform = usePlatform();
  const [error, setError] = useState('');
  return (
    <>
      <a
        {...props}
        download={filename}
        referrerPolicy="no-referrer"
        onClick={(event) => {
          props.onClick?.(event);
          if (
            event.defaultPrevented ||
            !props.href ||
            (!platform.serverConnection.current && platform.kind !== 'android')
          )
            return;
          event.preventDefault();
          setError('');
          void platform.downloadFile(props.href, filename).catch((reason) => {
            setError(reason instanceof Error ? reason.message : '暂时无法下载文件。');
          });
        }}
      />
      {error ? (
        <small role="alert" className="inline-error">
          {t(error)}
        </small>
      ) : null}
    </>
  );
}
