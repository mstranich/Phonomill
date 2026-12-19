import { EnvironmentProviders, makeEnvironmentProviders } from '@angular/core';
import { DesktopStandinAdapter } from '../app/platform/desktop-standin.adapter';
import { PLATFORM_ADAPTER } from '../app/platform/platform.tokens';

export function providePlatformAdapter(): EnvironmentProviders {
  return makeEnvironmentProviders([{ provide: PLATFORM_ADAPTER, useClass: DesktopStandinAdapter }]);
}
