import { createContext, useContext, useSyncExternalStore } from 'react';
import { getMediaTicketRevision, subscribeToMediaTickets } from './connection';
import { httpApi, type ListeningApi } from './http-api';

const ApiContext = createContext<ListeningApi>(httpApi);

export function ApiProvider({
  children,
  api = httpApi,
}: {
  children: React.ReactNode;
  api?: ListeningApi;
}) {
  return <ApiContext.Provider value={api}>{children}</ApiContext.Provider>;
}

export function useApi() {
  useSyncExternalStore(subscribeToMediaTickets, getMediaTicketRevision, getMediaTicketRevision);
  return useContext(ApiContext);
}
