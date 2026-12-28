import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'nz.routeglobe.app',
  appName: 'RouteGlobe',
  webDir: 'dist',
  android: {
    backgroundColor: '#04060f',
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
