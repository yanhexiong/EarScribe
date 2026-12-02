import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.yhx.listening',
  appName: '听写间',
  webDir: '../web/dist',
  server: {
    androidScheme: 'https',
    hostname: 'localhost',
    allowNavigation: [],
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'native',
      initialViewportFitValueHint: 'cover',
    },
  },
};

export default config;
