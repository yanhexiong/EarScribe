import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ComponentId, ComponentView, ServiceSettings } from '@listening/contracts';
import { useApi } from '../api/context';
import { useCopy } from '../i18n/context';

export function useOptionalFeatures(revision = 0) {
  const api = useApi();
  const [features, setFeatures] = useState<ServiceSettings['runtime']>();
  useEffect(() => {
    let current = true;
    void api
      .getSettings()
      .then((settings) => {
        if (current) setFeatures(settings.runtime);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [api, revision]);
  return features;
}

export function useMediaTools() {
  return useOptionalFeatures()?.ffmpegAvailable;
}

export function useComponentStatus(id: ComponentId) {
  const api = useApi();
  const [component, setComponent] = useState<ComponentView>();
  useEffect(() => {
    let current = true;
    void api
      .getComponents(true)
      .then((components) => {
        if (current) setComponent(components.find((item) => item.id === id));
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [api, id]);
  return component;
}

export function ComponentDependency({ children }: { children: React.ReactNode }) {
  const t = useCopy();
  return (
    <p className="muted component-dependency">
      {children}{' '}
      <Link className="text-link" to="/settings#components">
        {t('前往扩展组件与本地依赖', 'Open extensions and dependencies')}
      </Link>
    </p>
  );
}
