import { EnvironmentProviders, makeEnvironmentProviders } from '@angular/core';
import { BrowserPlatformAdapter } from '../app/platform/browser-platform.adapter';
import { PLATFORM_ADAPTER } from '../app/platform/platform.tokens';

export function providePlatformAdapter(): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: PLATFORM_ADAPTER, useClass: BrowserPlatformAdapter },
  ]);
}
