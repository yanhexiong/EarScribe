export type NetworkProxyProtocol = 'http' | 'https' | 'socks5' | 'socks5h';

export type NetworkProxyTestStatus = 'disabled' | 'not_tested' | 'success' | 'failed';

export interface PublicNetworkProxyConfig {
  version: number;
  enabled: boolean;
  bypassDomestic?: boolean;
  /** Proxy endpoint without credentials. */
  url: string;
  username: string;
  /** Always empty in responses. */
  password: '';
  authConfigured: boolean;
  status: NetworkProxyTestStatus;
  testedAt: string | null;
  diagnostic: string | null;
}

export interface UpdateNetworkProxyConfig {
  expectedVersion: number;
  enabled: boolean;
  bypassDomestic?: boolean;
  url: string;
  username?: string;
  password?: string;
  /** Explicitly clears both stored credentials. */
  clearCredentials?: boolean;
}

export interface NetworkProxyTestResult {
  status: 'disabled' | 'success' | 'failed';
  testedAt: string;
  diagnostic: string;
}
