import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'it.ferbssignal.mobile',
  appName: "Ferb's Signal",
  webDir: '../ui/dist',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    LocalNotifications: {
      smallIcon: 'ic_stat_ferb',
      iconColor: '#2563EB',
      sound: 'default',
    },
  },
};

export default config;
