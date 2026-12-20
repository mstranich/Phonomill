import { EnvironmentProviders, makeEnvironmentProviders } from '@angular/core';
import { DesktopPlatformAdapter } from '../app/platform/desktop-platform.adapter';
import { PLATFORM_ADAPTER } from '../app/platform/platform.tokens';

export function providePlatformAdapter(): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: PLATFORM_ADAPTER, useClass: DesktopPlatformAdapter },
  ]);
}
