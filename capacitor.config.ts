import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'art.stillup.app',
  appName: 'Still Up',
  webDir: 'dist',
  backgroundColor: '#FAF9F6',
  ios: {
    // Keep the map controls clear of the notch and home indicator.
    contentInset: 'always',
  },
};

export default config;
