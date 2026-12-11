import { defineRgcConfig } from '@rgc/game-kit/config';

export default defineRgcConfig({
  gameId: 'azure-horizon',
  displayName: 'Azure Horizon Supercar',
  defaultTarget: 'web',
  orientation: 'landscape',
  targets: {
    web: {
      shell: 'web',
      platform: 'web',
      cloud: 'local',
      orientation: 'landscape',
      defaultRemoteConfig: { adsEnabled: false },
      gate: { maxBundleMB: 50, requireRelativeBase: true },
    },
    taptap: {
      shell: 'web',
      platform: 'taptap',
      cloud: 'taptap-cloud',
      appId: 'REPLACE_WITH_TAPTAP_APP_ID',
      orientation: 'landscape',
      defaultRemoteConfig: { adsEnabled: false },
      gate: { maxBundleMB: 50, requireRelativeBase: true, excludeDirs: ['official'] },
    },
    android: {
      shell: 'web',
      platform: 'capacitor',
      cloud: 'local',
      appId: 'com.rgc.azurehorizon',
      orientation: 'landscape',
      defaultRemoteConfig: { adsEnabled: false },
      gate: { maxBundleMB: 50, requireRelativeBase: true },
    },
  },
});
